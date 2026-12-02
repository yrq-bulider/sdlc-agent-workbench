import fs from 'node:fs';
import path from 'node:path';
import type { StageKey } from '../domain/stages';
import {
  excerptOf,
  safeFilename,
  type MaterialKind,
  type StageMaterial,
  type StageMaterialDetail,
} from '../domain/materials';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';
import { badRequest, notFound } from '../lib/errors';

interface MaterialRow {
  id: string;
  project_id: string;
  stage_key: string;
  kind: string;
  filename: string;
  mime_type: string;
  size: number;
  storage_path: string | null;
  text_content: string;
  created_at: string;
}

export interface CreateMaterialInput {
  projectId: string;
  stageKey: StageKey;
  kind: MaterialKind;
  filename: string;
  mimeType: string;
  /** 二进制内容；纯文本材料传 null，只存 text */
  buffer: Buffer | null;
  text: string;
}

export interface MaterialRepoOptions {
  /** 原始文件落盘目录，默认 <cwd>/data/uploads */
  rootDir?: string;
}

export class MaterialRepo {
  private readonly rootDir: string;

  constructor(private readonly db: Database, options: MaterialRepoOptions = {}) {
    this.rootDir = options.rootDir ?? path.join(process.cwd(), 'data', 'uploads');
  }

  private toMaterial(row: MaterialRow): StageMaterial {
    return {
      id: row.id,
      projectId: row.project_id,
      stageKey: row.stage_key as StageKey,
      kind: row.kind as MaterialKind,
      filename: row.filename,
      mimeType: row.mime_type,
      size: row.size,
      hasText: row.text_content.trim().length > 0,
      excerpt: excerptOf(row.text_content),
      createdAt: row.created_at,
    };
  }

  create(input: CreateMaterialInput): StageMaterialDetail {
    const id = newId();
    let storagePath: string | null = null;
    if (input.buffer) {
      const dir = path.join(this.rootDir, input.projectId);
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${id}__${safeFilename(input.filename)}`);
      fs.writeFileSync(target, input.buffer);
      storagePath = path.relative(this.rootDir, target);
    }

    this.db.raw
      .prepare(
        `INSERT INTO stage_materials
           (id, project_id, stage_key, kind, filename, mime_type, size, storage_path, text_content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.stageKey,
        input.kind,
        input.filename,
        input.mimeType,
        input.buffer ? input.buffer.byteLength : Buffer.byteLength(input.text, 'utf8'),
        storagePath,
        input.text,
        nowIso(),
      );

    const created = this.get(id);
    if (!created) throw notFound('材料写入失败');
    return created;
  }

  get(id: string): StageMaterialDetail | null {
    const row = this.db.raw
      .prepare('SELECT * FROM stage_materials WHERE id = ?')
      .get(id) as unknown as MaterialRow | undefined;
    if (!row) return null;
    return { ...this.toMaterial(row), text: row.text_content };
  }

  list(projectId: string, stageKey?: StageKey): StageMaterial[] {
    const rows = (
      stageKey
        ? this.db.raw
            .prepare(
              'SELECT * FROM stage_materials WHERE project_id = ? AND stage_key = ? ORDER BY created_at',
            )
            .all(projectId, stageKey)
        : this.db.raw
            .prepare('SELECT * FROM stage_materials WHERE project_id = ? ORDER BY created_at')
            .all(projectId)
    ) as unknown as MaterialRow[];
    return rows.map((row) => this.toMaterial(row));
  }

  /** 生成上下文只带文本，按顺序拼接并做总量截断，避免撑爆 token */
  contextFor(projectId: string, stageKey: StageKey, totalLimit = 8000): Array<{
    filename: string;
    kind: MaterialKind;
    text: string;
  }> {
    const rows = this.db.raw
      .prepare(
        'SELECT * FROM stage_materials WHERE project_id = ? AND stage_key = ? ORDER BY created_at',
      )
      .all(projectId, stageKey) as unknown as MaterialRow[];

    const result: Array<{ filename: string; kind: MaterialKind; text: string }> = [];
    let remaining = totalLimit;
    for (const row of rows) {
      if (remaining <= 0) break;
      const text = row.text_content.trim();
      if (text.length === 0) {
        // 图片类没有可提取文本，仍然把"有这份材料"告诉生成方
        result.push({
          filename: row.filename,
          kind: row.kind as MaterialKind,
          text: `（${row.kind === 'image' ? '图片' : '二进制'}材料，无文本内容，请按文件名理解为该阶段已有的输入依据）`,
        });
        continue;
      }
      const clipped = text.length > remaining ? `${text.slice(0, remaining)}\n…[材料过长已截断]` : text;
      remaining -= clipped.length;
      result.push({ filename: row.filename, kind: row.kind as MaterialKind, text: clipped });
    }
    return result;
  }

  /** 读原始文件；只对存了二进制内容的材料可用 */
  readFile(id: string): { filename: string; mimeType: string; buffer: Buffer } {
    const row = this.db.raw
      .prepare('SELECT * FROM stage_materials WHERE id = ?')
      .get(id) as unknown as MaterialRow | undefined;
    if (!row) throw notFound('材料不存在');
    if (!row.storage_path) {
      return {
        filename: `${row.filename}.txt`,
        mimeType: 'text/plain; charset=utf-8',
        buffer: Buffer.from(row.text_content, 'utf8'),
      };
    }
    const target = path.join(this.rootDir, row.storage_path);
    if (!fs.existsSync(target)) throw badRequest('材料文件已丢失，请重新上传');
    return {
      filename: row.filename,
      mimeType: row.mime_type || 'application/octet-stream',
      buffer: fs.readFileSync(target),
    };
  }

  delete(id: string): void {
    const row = this.db.raw
      .prepare('SELECT storage_path FROM stage_materials WHERE id = ?')
      .get(id) as unknown as { storage_path: string | null } | undefined;
    if (!row) throw notFound('材料不存在');
    if (row.storage_path) {
      const target = path.join(this.rootDir, row.storage_path);
      if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    }
    this.db.raw.prepare('DELETE FROM stage_materials WHERE id = ?').run(id);
  }

  /** 删除项目时清掉落盘的原始文件（数据库行由外键级联删除） */
  purge(projectId: string): void {
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) return;
    const dir = path.join(this.rootDir, projectId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
}
