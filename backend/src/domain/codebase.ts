import posix from 'node:path/posix';
import type { Block, FileBlock } from './schemas';

/** 抽出代码文件块（F9）：一个 file 块就是一个文件 */
export interface CodeFile {
  path: string;
  language: string;
  content: string;
}

export interface InvalidPath {
  path: string;
  reason: string;
}

/**
 * 路径合法性：只允许相对路径。
 *
 * 这是安全边界不是格式洁癖 —— 模型产出的路径会直接用于 `writeFile`，
 * 放行 `..` 或绝对路径等于把写盘权限交给模型。
 */
export function validateFilePath(filePath: string): string | null {
  const value = filePath.trim();
  if (value.length === 0) return '路径为空';
  if (value.startsWith('/') || value.startsWith('\\')) return '不允许绝对路径';
  if (/^[a-zA-Z]:/.test(value)) return '不允许盘符路径';
  if (value.includes('\0')) return '路径含非法字符';
  if (value.split(/[\\/]/).includes('..')) return '不允许 .. 上跳';
  if (value.endsWith('/') || value.endsWith('\\')) return '路径不能是目录';
  return null;
}

function isFileBlock(block: Block): block is Block & FileBlock {
  return block.type === 'file';
}

/** 从块里收集文件（按路径去重，后出现的覆盖先出现的） */
export function collectCodeFiles(
  blocksByArtifact: Block[][],
): { files: CodeFile[]; invalid: InvalidPath[] } {
  const byPath = new Map<string, CodeFile>();
  const invalid: InvalidPath[] = [];

  for (const blocks of blocksByArtifact) {
    for (const block of blocks) {
      if (!isFileBlock(block)) continue;
      const normalized = posix.normalize(block.path.trim().replace(/\\/g, '/'));
      const reason = validateFilePath(normalized);
      if (reason) {
        invalid.push({ path: block.path, reason });
        continue;
      }
      byPath.set(normalized, {
        path: normalized,
        language: block.language,
        content: block.content,
      });
    }
  }

  return { files: [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path)), invalid };
}

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];

export function isTypeScript(file: CodeFile): boolean {
  return TS_EXTENSIONS.some((ext) => file.path.endsWith(ext));
}

export function isTypeCheckable(files: CodeFile[]): boolean {
  return files.some((file) => isTypeScript(file) || JS_EXTENSIONS.some((ext) => file.path.endsWith(ext)));
}

/**
 * 生成最小 tsconfig。
 *
 * 不用用户工程里的配置：作业只想要"这些文件能不能通过类型检查"这一个答案，
 * 配置越固定，结论越可比。
 */
export function buildTsConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        allowJs: true,
        esModuleInterop: true,
        forceConsistentCasingInFileNames: true,
        types: [],
      },
      include: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
      exclude: ['node_modules'],
    },
    null,
    2,
  )}\n`;
}

export interface DiagnosticIssue {
  file: string;
  line: number | null;
  code: string;
  message: string;
}

/**
 * 解析 `tsc --pretty false --noEmit` 的输出。
 *
 * 形如：`src/index.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.`
 * 只保留 error，warning 不影响"可编译"这个结论。
 */
export function parseTscOutput(stdout: string): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];
  const pattern = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.*)$/;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const matched = pattern.exec(line);
    if (!matched) continue;
    const [, file, lineNo, , severity, code, message] = matched;
    if (severity !== 'error') continue;
    issues.push({
      file: (file ?? '').replace(/\\/g, '/'),
      line: lineNo ? Number(lineNo) : null,
      code: code ?? 'TS0000',
      message: (message ?? '').trim(),
    });
  }

  return issues;
}

/** 代码规模的粗指标，给导出与前端展示用 */
export function summarizeCode(files: CodeFile[]): {
  fileCount: number;
  lineCount: number;
  languages: string[];
  entryCandidates: string[];
} {
  const languages = [...new Set(files.map((file) => file.language))].sort();
  const lineCount = files.reduce((total, file) => total + file.content.split(/\r?\n/).length, 0);
  const entryCandidates = files
    .filter((file) => /(^|\/)(index|main|app|server)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file.path))
    .map((file) => file.path);

  return { fileCount: files.length, lineCount, languages, entryCandidates };
}

export const CODE_ARTIFACT_TYPE = 'codebase';
