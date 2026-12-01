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
    const columns = this.raw
      .prepare('PRAGMA table_info(change_requests)')
      .all() as unknown as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'thread_id')) {
      this.raw.exec('ALTER TABLE change_requests ADD COLUMN thread_id TEXT;');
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
