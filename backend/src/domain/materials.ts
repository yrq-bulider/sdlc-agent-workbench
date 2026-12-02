import path from 'node:path';
import { z } from 'zod';
import type { StageKey } from './stages';

/**
 * 阶段材料：用户在每个阶段上传的输入（时序图、需求草稿、接口文档、数据库脚本、样例代码…）。
 * 软件工程课程里每个阶段都有"输入"和"产出"，材料就是"输入"的载体：
 * 智能体据此补齐该阶段缺失的产物，而不是凭空生成（ADR F1）。
 */

export type MaterialKind = 'diagram' | 'image' | 'document' | 'code' | 'data';

export interface StageMaterial {
  id: string;
  projectId: string;
  stageKey: StageKey;
  kind: MaterialKind;
  filename: string;
  mimeType: string;
  size: number;
  /** 是否成功提取到文本（图片在 mock 模式下为 false，只作为依据占位） */
  hasText: boolean;
  /** 前 200 字摘要，列表展示用，不含全文 */
  excerpt: string;
  createdAt: string;
}

export interface StageMaterialDetail extends StageMaterial {
  text: string;
}

/** 允许的文本类扩展名：这些文件内容直接进生成上下文 */
const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.text', '.rst',
  '.puml', '.plantuml', '.mmd', '.mermaid', '.drawio', '.txt',
  '.json', '.yaml', '.yml', '.csv', '.sql', '.xml', '.html', '.htm',
  '.ts', '.tsx', '.js', '.jsx', '.py', '.java', '.go', '.rs', '.c', '.cpp', '.h',
  '.css', '.sh', '.env', '.ini', '.toml',
]);

const DIAGRAM_EXTENSIONS = new Set(['.puml', '.plantuml', '.mmd', '.mermaid', '.drawio', '.svg', '.vsdx']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const IMAGE_MIME_PREFIX = 'image/';
const BINARY_UPLOAD_LIMIT = 4 * 1024 * 1024;

/** 单文件上限：够放时序图图片和需求草稿，又不会把上下文撑爆 */
export const MATERIAL_SIZE_LIMIT = BINARY_UPLOAD_LIMIT;

export const MaterialKindSchema = z.enum(['diagram', 'image', 'document', 'code', 'data']);

export const UploadMaterialSchema = z
  .object({
    filename: z.string().min(1).max(200),
    mimeType: z.string().max(120).optional(),
    /** 二进制内容（图片、二进制图），base64 编码 */
    contentBase64: z.string().optional(),
    /** 纯文本内容；文本类材料可以直接传文本，省掉一次 base64 往返 */
    text: z.string().optional(),
    kind: MaterialKindSchema.optional(),
  })
  .refine((value) => Boolean(value.contentBase64) !== Boolean(value.text), {
    message: 'contentBase64 与 text 必须且只能提供一个',
  });

export type UploadMaterialInput = z.infer<typeof UploadMaterialSchema>;

export function extensionOf(filename: string): string {
  return path.extname(filename).toLowerCase();
}

export function isTextLike(filename: string, mimeType: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (mimeType === 'application/json' || mimeType === 'application/xml') return true;
  return TEXT_EXTENSIONS.has(extensionOf(filename));
}

export function inferKind(filename: string, mimeType: string, explicit?: MaterialKind): MaterialKind {
  if (explicit) return explicit;
  const ext = extensionOf(filename);
  if (DIAGRAM_EXTENSIONS.has(ext)) return 'diagram';
  if (IMAGE_EXTENSIONS.has(ext) || mimeType.startsWith(IMAGE_MIME_PREFIX)) return 'image';
  if (['.json', '.yaml', '.yml', '.csv', '.sql', '.xml'].includes(ext)) return 'data';
  if (['.ts', '.tsx', '.js', '.jsx', '.py', '.java', '.go', '.rs', '.c', '.cpp', '.h', '.sh'].includes(ext)) {
    return 'code';
  }
  return 'document';
}

/** 文件名只保留安全字符，避免路径穿越写坏目录 */
export function safeFilename(filename: string): string {
  const base = path.basename(filename).replace(/[^\w.\-()\u4e00-\u9fa5]/g, '_');
  return base.length > 0 ? base.slice(0, 120) : 'material';
}

export function excerptOf(text: string, limit = 200): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
}
