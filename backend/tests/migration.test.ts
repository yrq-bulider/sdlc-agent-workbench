import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Database } from '../src/db/database';

/**
 * 老库升级（F10）：`ensureColumns` 是唯一让老数据库跑起来的路径。
 *
 * SQLite 的 ALTER TABLE 不支持 IF NOT EXISTS，所以这段逻辑的价值全在"列已存在时不报错"
 * —— 一旦出问题，表现是升级过的库第二次启动直接崩，属于只有回归测试能守住的那类坑。
 */
function legacyDatabase(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      one_liner TEXT NOT NULL,
      goals_json TEXT NOT NULL DEFAULT '[]',
      constraints_json TEXT NOT NULL DEFAULT '{}',
      glossary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE artifacts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      stage_key TEXT NOT NULL,
      key TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      current_version_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE change_requests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'proposed',
      impact_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE dialogue_threads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      stage_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE autopilot_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entry_mode TEXT NOT NULL,
      anchor_stage TEXT,
      target_stage TEXT NOT NULL DEFAULT 'implementation',
      status TEXT NOT NULL DEFAULT 'queued',
      on_blocking TEXT NOT NULL DEFAULT 'pause',
      plan_json TEXT NOT NULL DEFAULT '[]',
      cursor INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE TABLE stages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_started',
      order_index INTEGER NOT NULL,
      approved_at TEXT,
      updated_at TEXT NOT NULL
    );

    INSERT INTO projects (id, name, one_liner, created_at, updated_at)
    VALUES ('legacy-1', '老项目', '升级前创建的', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    INSERT INTO artifacts (id, project_id, stage_key, key, type, title, created_at, updated_at)
    VALUES ('art-1', 'legacy-1', 'requirements', 'srs', 'srs', '需求规格', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    -- F9 之前的五阶段布局：没有 implementation，deployment 占着 order_index=4
    INSERT INTO stages (id, project_id, key, title, status, order_index, approved_at, updated_at) VALUES
      ('st-1', 'legacy-1', 'initiation',    '立项与可行性', 'approved',    0, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
      ('st-2', 'legacy-1', 'requirements',  '需求分析',     'approved',    1, '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z'),
      ('st-3', 'legacy-1', 'design',        '概要/详细设计', 'in_progress', 2, NULL, '2026-01-04T00:00:00.000Z'),
      ('st-4', 'legacy-1', 'test',          '测试',         'not_started', 3, NULL, '2026-01-01T00:00:00.000Z'),
      ('st-5', 'legacy-1', 'deployment',    '部署与维护',   'not_started', 4, NULL, '2026-01-01T00:00:00.000Z');
  `);
  db.close();
}

function columns(db: Database, table: string): string[] {
  const rows = db.raw.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    name: string;
  }>;
  return rows.map((row) => row.name);
}

describe('老库幂等升级（F10）', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-migrate-'));
    file = path.join(dir, 'legacy.db');
    legacyDatabase(file);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('补齐 F7/F8 引入的列，且老数据保留', () => {
    const db = new Database(file);
    try {
      expect(columns(db, 'projects')).toEqual(
        expect.arrayContaining(['entry_mode', 'anchor_stage']),
      );
      expect(columns(db, 'artifacts')).toEqual(
        expect.arrayContaining(['inferred', 'inferred_confirmed_at']),
      );
      expect(columns(db, 'change_requests')).toEqual(
        expect.arrayContaining(['thread_id', 'source', 'origin_stage', 'response_json']),
      );
      expect(columns(db, 'dialogue_threads')).toContain('target_stage');
      expect(columns(db, 'autopilot_jobs')).toEqual(
        expect.arrayContaining(['auto_approve', 'review_mode', 'blocked_reason']),
      );

      const project = db.raw
        .prepare('SELECT name, entry_mode, anchor_stage FROM projects WHERE id = ?')
        .get('legacy-1') as unknown as {
        name: string;
        entry_mode: string;
        anchor_stage: string | null;
      };
      expect(project.name).toBe('老项目');
      // 默认值必须让老项目自然落在"顺序模式"，而不是 NULL 导致读库时判空
      expect(project.entry_mode).toBe('scratch');
      expect(project.anchor_stage).toBeNull();

      const artifact = db.raw
        .prepare('SELECT inferred FROM artifacts WHERE id = ?')
        .get('art-1') as unknown as { inferred: number };
      expect(artifact.inferred).toBe(0);
    } finally {
      db.close();
    }
  });

  it('老项目缺 implementation 阶段时自动补齐，且不覆盖已有进度', () => {
    const db = new Database(file);
    try {
      const rows = db.raw
        .prepare('SELECT key, status, order_index FROM stages WHERE project_id = ? ORDER BY order_index')
        .all('legacy-1') as unknown as Array<{ key: string; status: string; order_index: number }>;

      expect(rows.map((row) => row.key)).toEqual([
        'initiation',
        'requirements',
        'design',
        'test',
        'implementation',
        'deployment',
      ]);
      // 补齐阶段必须是"未开始"，不能凭空空降一个已批准的阶段
      expect(rows.find((row) => row.key === 'implementation')?.status).toBe('not_started');
      // 已有进度原样保留 —— 自愈只动结构，不动状态
      expect(rows.find((row) => row.key === 'initiation')?.status).toBe('approved');
      expect(rows.find((row) => row.key === 'design')?.status).toBe('in_progress');
      // order_index 校正：deployment 原先占着 4，必须让位给 implementation
      expect(rows.map((row) => row.order_index)).toEqual([0, 1, 2, 3, 4, 5]);
    } finally {
      db.close();
    }
  });

  it('阶段已完整时不重复插入', () => {
    const first = new Database(file);
    first.close();

    const second = new Database(file);
    try {
      const count = second.raw
        .prepare('SELECT COUNT(*) AS n FROM stages WHERE project_id = ?')
        .get('legacy-1') as unknown as { n: number };
      expect(count.n).toBe(6);
    } finally {
      second.close();
    }
  });

  it('连续启动两次不报错（列已存在时跳过）', () => {
    const first = new Database(file);
    first.close();

    expect(() => {
      const second = new Database(file);
      second.close();
    }).not.toThrow();
  });
});
