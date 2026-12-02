import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
