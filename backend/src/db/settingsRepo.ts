import type { Database } from './database';
import { nowIso } from '../lib/validation';

/**
 * 通用键值设置表。目前只存模型路由（F13），
 * 后续任何"希望在界面上改、又不想进项目数据"的配置都可以复用。
 */
export class SettingsRepo {
  constructor(private readonly db: Database) {}

  get<T>(key: string): T | null {
    const row = this.db.raw
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      // 配置损坏时当作没有配置，回落到环境变量，避免整个服务起不来
      return null;
    }
  }

  set(key: string, value: unknown): void {
    this.db.raw
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), nowIso());
  }

  delete(key: string): void {
    this.db.raw.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  }
}
