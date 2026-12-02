import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { STAGE_DEFINITIONS } from '../domain/stages';
import { newId, nowIso } from '../lib/validation';
import { SCHEMA_SQL } from './schema';

export class Database {
  readonly raw: DatabaseSync;

  constructor(readonly filePath: string) {
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.raw = new DatabaseSync(filePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (filePath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
    }
    this.raw.exec(SCHEMA_SQL);
    this.migrate();
  }

  /**
   * 幂等迁移：SQLite 的 ALTER TABLE 不支持 IF NOT EXISTS，
   * 先读 PRAGMA table_info 判断列是否存在，再决定是否加列。
   */
  private migrate(): void {
    this.ensureColumns('change_requests', [
      ['thread_id', 'TEXT'],
      ['source', "TEXT NOT NULL DEFAULT 'manual'"],
      ['origin_stage', 'TEXT'],
      ['response_json', 'TEXT'],
    ]);
    this.ensureColumns('dialogue_threads', [['target_stage', 'TEXT']]);
    this.ensureColumns('projects', [
      ['entry_mode', "TEXT NOT NULL DEFAULT 'scratch'"],
      ['anchor_stage', 'TEXT'],
    ]);
    this.ensureColumns('artifacts', [
      ['inferred', 'INTEGER NOT NULL DEFAULT 0'],
      ['inferred_confirmed_at', 'TEXT'],
    ]);
    this.ensureColumns('autopilot_jobs', [
      ['auto_approve', 'INTEGER NOT NULL DEFAULT 1'],
      ['review_mode', "TEXT NOT NULL DEFAULT 'full'"],
      ['blocked_reason', 'TEXT'],
    ]);
    this.ensureStages();
  }

  /**
   * 阶段自愈：阶段定义是可演进的（例如新增 implementation），
   * 老库里的项目只会留下建库时那一批阶段行。
   * 这里按当前定义补齐缺失阶段，并把 title / order_index 校正回定义值
   * （order_index 由定义派生、不是用户数据，校正安全；不校正会出现新旧阶段同序号导致排序错乱）。
   */
  private ensureStages(): void {
    const projects = this.raw.prepare('SELECT id FROM projects').all() as unknown as Array<{
      id: string;
    }>;
    if (projects.length === 0) return;

    const selectStages = this.raw.prepare(
      'SELECT key, title, order_index FROM stages WHERE project_id = ?',
    );
    const insertStage = this.raw.prepare(
      `INSERT INTO stages (id, project_id, key, title, status, order_index, approved_at, updated_at)
       VALUES (?, ?, ?, ?, 'not_started', ?, NULL, ?)`,
    );
    const updateStage = this.raw.prepare(
      'UPDATE stages SET title = ?, order_index = ? WHERE project_id = ? AND key = ?',
    );

    this.raw.exec('BEGIN');
    try {
      for (const project of projects) {
        const rows = selectStages.all(project.id) as unknown as Array<{
          key: string;
          title: string;
          order_index: number;
        }>;
        const existing = new Map(rows.map((row) => [row.key, row]));
        for (const definition of STAGE_DEFINITIONS) {
          const current = existing.get(definition.key);
          if (!current) {
            insertStage.run(
              newId(),
              project.id,
              definition.key,
              definition.title,
              definition.order,
              nowIso(),
            );
            continue;
          }
          if (current.title === definition.title && current.order_index === definition.order) {
            continue;
          }
          updateStage.run(definition.title, definition.order, project.id, definition.key);
        }
      }
      this.raw.exec('COMMIT');
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }

  /** 逐列检查后补列，可重复执行；表不存在时直接跳过（由 SCHEMA_SQL 负责建表） */
  private ensureColumns(table: string, columns: Array<[string, string]>): void {
    const existing = this.raw
      .prepare(`PRAGMA table_info(${table})`)
      .all() as unknown as Array<{ name: string }>;
    if (existing.length === 0) return;
    for (const [name, definition] of columns) {
      if (existing.some((column) => column.name === name)) continue;
      this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition};`);
    }
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /**
   * 进程被强杀（或崩溃）时，正在执行的 run 与阶段会永远停在 running：
   * 前端一直显示"运行中"、运行按钮永远禁用、门禁也过不去。
   * 启动时把它们收敛到可继续的状态 —— 有已批准产物就退回已批准，有产物就退回待批准，
   * 什么都没有才置为失败。
   */
  recoverInterrupted(): void {
    const timestamp = nowIso();
    this.raw
      .prepare(
        `UPDATE runs SET status = 'failed', finished_at = ?,
           error = COALESCE(error, '进程中断，该次运行未完成')
         WHERE status = 'running'`,
      )
      .run(timestamp);
    this.raw
      .prepare(
        `UPDATE stages SET status = 'approved', updated_at = ?
         WHERE status = 'running' AND EXISTS (
           SELECT 1 FROM artifacts a
           WHERE a.project_id = stages.project_id AND a.stage_key = stages.key AND a.status = 'approved'
         )`,
      )
      .run(timestamp);
    this.raw
      .prepare(
        `UPDATE stages SET status = 'awaiting_approval', updated_at = ?
         WHERE status = 'running' AND EXISTS (
           SELECT 1 FROM artifacts a
           WHERE a.project_id = stages.project_id AND a.stage_key = stages.key
         )`,
      )
      .run(timestamp);
    this.raw
      .prepare(`UPDATE stages SET status = 'failed', updated_at = ? WHERE status = 'running'`)
      .run(timestamp);
  }

  transaction<T>(fn: () => T): T {
    this.raw.exec('BEGIN');
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.raw.close();
  }
}
