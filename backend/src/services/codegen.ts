import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  buildTsConfig,
  collectCodeFiles,
  isTypeCheckable,
  parseTscOutput,
  summarizeCode,
  type CodeFile,
} from '../domain/codebase';
import type { StageOutput } from '../domain/schemas';
import type { ReviewIssueInput } from '../domain/types';
import { conflict } from '../lib/errors';

export interface CodegenDeps {
  /** 代码落盘根目录，默认 <cwd>/exports */
  rootDir?: string;
  /** tsc 入口；找不到时降级为只做结构校验 */
  tscPath?: string | null;
  timeoutMs?: number;
}

export interface MaterializeResult {
  projectId: string;
  dir: string;
  files: CodeFile[];
  invalidPaths: Array<{ path: string; reason: string }>;
  summary: ReturnType<typeof summarizeCode>;
  written: string[];
}

export interface CheckResult {
  materialized: MaterializeResult;
  /** 直接喂给评审回环的问题清单（high = 编译不过） */
  issues: ReviewIssueInput[];
  /** 是否真正跑过类型检查（无 tsc 时降级为 false） */
  typeChecked: boolean;
  diagnostics: Array<{ file: string; line: number | null; code: string; message: string }>;
  durationMs: number;
}

function resolveBackendRoot(): string {
  // 服务运行在 backend/ 下；dist 编译后也无所谓，这里只在需要找 tsc 时用
  return process.cwd();
}

/**
 * 代码生成落地与校验（F9 / L2）。
 *
 * 分工：
 * - 生成由 Agent 负责（`file` 块），这里不做任何创作；
 * - 这里只做"写盘 + 类型检查 + 把诊断翻译成评审问题"，
 *   于是自动修复复用评审回环的返修机制，不需要第二套重试逻辑。
 */
export class CodegenService {
  private readonly rootDir: string;
  private readonly tscPath: string | null;
  private readonly timeoutMs: number;

  constructor(deps: CodegenDeps = {}) {
    this.rootDir = deps.rootDir ?? path.join(resolveBackendRoot(), 'exports');
    this.tscPath = deps.tscPath === undefined ? this.findTsc() : deps.tscPath;
    this.timeoutMs = deps.timeoutMs ?? 60_000;
  }

  get available(): boolean {
    return this.tscPath !== null;
  }

  /** 只读：当前落盘的代码树 */
  readTree(projectId: string): MaterializeResult | null {
    const dir = this.projectDir(projectId);
    if (!fs.existsSync(dir)) return null;

    const files: CodeFile[] = [];
    const walk = (current: string) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) {
          walk(absolute);
          continue;
        }
        const relative = path.relative(dir, absolute).split(path.sep).join('/');
        files.push({
          path: relative,
          language: guessLanguage(relative),
          content: fs.readFileSync(absolute, 'utf8'),
        });
      }
    };
    walk(dir);

    return {
      projectId,
      dir,
      files: files.sort((left, right) => left.path.localeCompare(right.path)),
      invalidPaths: [],
      summary: summarizeCode(files),
      written: [],
    };
  }

  /**
   * 写盘 + 类型检查。
   * 路径非法直接判为 high 问题（这是安全问题，不是风格问题）。
   */
  async check(projectId: string, output: StageOutput): Promise<CheckResult> {
    const started = Date.now();
    const materialized = this.materialize(projectId, output);
    const issues: ReviewIssueInput[] = [];

    for (const item of materialized.invalidPaths) {
      issues.push({
        severity: 'high',
        location: item.path,
        message: `文件路径非法：${item.reason}`,
        suggestion: '改成相对工程根的路径，例如 src/index.ts，不要使用绝对路径或 ..',
      });
    }

    if (materialized.files.length === 0) {
      issues.push({
        severity: 'high',
        location: 'codebase',
        message: '编码阶段没有产出任何 file 块，无法落盘',
        suggestion: '每个文件用一个 file 块表示，至少包含入口文件与依赖清单',
      });
      return {
        materialized,
        issues,
        typeChecked: false,
        diagnostics: [],
        durationMs: Date.now() - started,
      };
    }

    if (!isTypeCheckable(materialized.files)) {
      // 非 TS/JS 语言只做落盘（ADR Q4：优先 TS/JS，其他语言降级 L1）
      return {
        materialized,
        issues,
        typeChecked: false,
        diagnostics: [],
        durationMs: Date.now() - started,
      };
    }

    if (!this.tscPath) {
      issues.push({
        severity: 'low',
        location: 'codebase',
        message: '本机未找到 typescript，本次只做落盘未做类型检查',
        suggestion: '在 backend 目录安装 typescript 后即可启用 L2 校验',
      });
      return {
        materialized,
        issues,
        typeChecked: false,
        diagnostics: [],
        durationMs: Date.now() - started,
      };
    }

    const { code, stdout } = await this.runTsc(materialized.dir);
    const diagnostics = parseTscOutput(stdout);

    for (const diagnostic of diagnostics) {
      issues.push({
        severity: 'high',
        location: diagnostic.line ? `${diagnostic.file}:${diagnostic.line}` : diagnostic.file,
        message: `${diagnostic.code} ${diagnostic.message}`,
        suggestion: '修正类型错误后重新生成；只改报错文件，保持其他文件不变',
      });
    }

    if (diagnostics.length === 0 && code !== 0) {
      issues.push({
        severity: 'high',
        location: 'codebase',
        message: `类型检查进程异常退出（code=${code}）`,
        suggestion: '检查生成的 tsconfig 与文件是否自洽',
      });
    }

    return {
      materialized,
      issues,
      typeChecked: true,
      diagnostics,
      durationMs: Date.now() - started,
    };
  }

  /** 把 file 块写到 `exports/<projectId>/code/` */
  materialize(projectId: string, output: StageOutput): MaterializeResult {
    const dir = this.projectDir(projectId);
    const blocks = output.artifacts.map((artifact) => artifact.blocks);
    const { files, invalid } = collectCodeFiles(blocks);

    if (files.length === 0) {
      return {
        projectId,
        dir,
        files: [],
        invalidPaths: invalid,
        summary: summarizeCode([]),
        written: [],
      };
    }

    // 重新生成时整目录重建，避免旧文件残留导致 tsc 报"幽灵错误"
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });

    const written: string[] = [];
    for (const file of files) {
      const absolute = path.join(dir, file.path);
      const relative = path.relative(dir, absolute);
      // 二次防线：normalize 之后仍要确认没跳出工作目录
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        invalid.push({ path: file.path, reason: '路径跳出工作目录' });
        continue;
      }
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, file.content, 'utf8');
      written.push(file.path);
    }

    fs.writeFileSync(path.join(dir, 'tsconfig.json'), buildTsConfig(), 'utf8');

    return {
      projectId,
      dir,
      files,
      invalidPaths: invalid,
      summary: summarizeCode(files),
      written,
    };
  }

  /** 手动触发一次检查（前端"重新校验"按钮） */
  async recheck(projectId: string): Promise<CheckResult> {
    const tree = this.readTree(projectId);
    if (!tree) {
      throw conflict('CODE_NOT_GENERATED', '该项目还没有落盘的代码，请先运行编码阶段');
    }
    if (!this.tscPath) {
      throw conflict('TSC_NOT_AVAILABLE', '本机未安装 typescript，无法做类型检查');
    }
    const started = Date.now();
    const { stdout } = await this.runTsc(tree.dir);
    const diagnostics = parseTscOutput(stdout);
    return {
      materialized: tree,
      issues: diagnostics.map((diagnostic) => ({
        severity: 'high' as const,
        location: diagnostic.line ? `${diagnostic.file}:${diagnostic.line}` : diagnostic.file,
        message: `${diagnostic.code} ${diagnostic.message}`,
        suggestion: '修正类型错误',
      })),
      typeChecked: true,
      diagnostics,
      durationMs: Date.now() - started,
    };
  }

  /** 删除项目时清掉导出的代码工程，避免磁盘上堆孤儿目录 */
  purge(projectId: string): void {
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) return;
    const dir = path.join(this.rootDir, projectId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }

  private projectDir(projectId: string): string {
    // projectId 由系统生成（uuid），仍然做一次白名单校验，防止路径注入
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) {
      throw conflict('INVALID_PROJECT_ID', `项目 ID 不合法：${projectId}`);
    }
    return path.join(this.rootDir, projectId, 'code');
  }

  private runTsc(cwd: string): Promise<{ code: number; stdout: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [this.tscPath as string, '--noEmit', '--pretty', 'false'], {
        cwd,
        timeout: this.timeoutMs,
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', () => resolve({ code: -1, stdout: `${stdout}\n${stderr}` }));
      child.on('close', (code) => resolve({ code: code ?? -1, stdout: `${stdout}\n${stderr}` }));
    });
  }

  private findTsc(): string | null {
    const candidates = [
      path.join(resolveBackendRoot(), 'node_modules', 'typescript', 'lib', 'tsc.js'),
      path.join(resolveBackendRoot(), '..', 'node_modules', 'typescript', 'lib', 'tsc.js'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
}

function guessLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.jsx': 'jsx',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.json': 'json',
    '.md': 'markdown',
    '.css': 'css',
    '.html': 'html',
    '.sql': 'sql',
  };
  return map[ext] ?? ext.replace('.', '') ?? 'text';
}
