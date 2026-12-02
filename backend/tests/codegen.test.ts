import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildTsConfig,
  collectCodeFiles,
  parseTscOutput,
  summarizeCode,
  validateFilePath,
} from '../src/domain/codebase';
import { CodegenService } from '../src/services/codegen';
import { buildApp, type BuiltApp } from '../src/app';
import type { Block, StageOutput } from '../src/domain/schemas';

function fileBlock(id: string, filePath: string, content: string, language = 'typescript'): Block {
  return { id, type: 'file', path: filePath, language, content };
}

function outputFixture(blocks: Block[]): StageOutput {
  return {
    stage: 'implementation',
    summary: '测试用代码产物',
    artifacts: [
      {
        key: 'codebase',
        type: 'codebase',
        title: '代码工程',
        blocks,
        sourceRefs: [],
      },
    ],
    diagrams: [],
    questions: [],
    assumptions: [],
    traceLinks: [],
    changeRequests: [],
    selfCheck: [],
    sourceRefs: [],
  } as StageOutput;
}

describe('codebase 领域规则（F9，纯函数）', () => {
  it('路径只接受相对工程根的写法', () => {
    expect(validateFilePath('src/index.ts')).toBeNull();
    expect(validateFilePath('package.json')).toBeNull();

    expect(validateFilePath('')).toContain('为空');
    expect(validateFilePath('/etc/passwd')).toContain('绝对路径');
    expect(validateFilePath('C:\\Windows\\system32')).toContain('盘符');
    expect(validateFilePath('../outside.ts')).toContain('..');
    expect(validateFilePath('src/../../escape.ts')).toContain('..');
    expect(validateFilePath('src/')).toContain('目录');
  });

  it('收集文件块：反斜杠归一、按路径去重、非法路径单独报告', () => {
    const { files, invalid } = collectCodeFiles([
      [
        fileBlock('b1', 'src\\index.ts', 'export const a = 1;'),
        fileBlock('b2', 'src/util.ts', 'export const b = 2;'),
      ],
      [
        // 同名文件后出现者覆盖前者（返修轮次只改部分文件时的合并语义）
        fileBlock('b3', 'src/index.ts', 'export const a = 2;'),
        fileBlock('b4', '../escape.ts', 'bad'),
      ],
    ]);

    expect(files.map((file) => file.path)).toEqual(['src/index.ts', 'src/util.ts']);
    expect(files[0]?.content).toBe('export const a = 2;');
    expect(invalid.map((item) => item.path)).toEqual(['../escape.ts']);
  });

  it('解析 tsc 输出：只留 error，能取到文件与行号', () => {
    const stdout = [
      "src/index.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/util.ts(9,1): warning TS6133: 'x' is declared but never read.",
      'Found 2 errors in the same file.',
    ].join('\n');

    const issues = parseTscOutput(stdout);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ file: 'src/index.ts', line: 3, code: 'TS2322' });
  });

  it('规模统计能识别入口与语言种类', () => {
    const summary = summarizeCode([
      { path: 'src/index.ts', language: 'typescript', content: 'a\nb' },
      { path: 'src/util.ts', language: 'typescript', content: 'c' },
      { path: 'package.json', language: 'json', content: '{}' },
    ]);

    expect(summary.fileCount).toBe(3);
    expect(summary.lineCount).toBe(4);
    expect(summary.languages).toEqual(['json', 'typescript']);
    expect(summary.entryCandidates).toEqual(['src/index.ts']);
  });

  it('tsconfig 固定为 noEmit + strict，结论才可比', () => {
    const config = JSON.parse(buildTsConfig()) as {
      compilerOptions: { strict: boolean; noEmit: boolean };
    };
    expect(config.compilerOptions.strict).toBe(true);
    expect(config.compilerOptions.noEmit).toBe(true);
  });
});

describe('CodegenService 落盘与校验（F9）', () => {
  let root: string;
  let service: CodegenService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-codegen-unit-'));
    service = new CodegenService({ rootDir: root, timeoutMs: 60_000 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('写出文件树，严格模式能编过就不报问题', async () => {
    const result = await service.check(
      'proj-pass',
      outputFixture([
        fileBlock(
          'b1',
          'package.json',
          JSON.stringify({ name: 'demo', type: 'module' }),
          'json',
        ),
        fileBlock('b2', 'src/index.ts', 'export const answer: number = 42;\n'),
      ]),
    );

    expect(result.typeChecked).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.materialized.written).toEqual(['package.json', 'src/index.ts']);

    const written = fs.readFileSync(path.join(root, 'proj-pass', 'code', 'src', 'index.ts'), 'utf8');
    expect(written).toContain('answer');
  });

  it('类型错误翻译成 high 评审问题，带文件与行号', async () => {
    const result = await service.check(
      'proj-fail',
      outputFixture([
        fileBlock('b1', 'package.json', '{}', 'json'),
        fileBlock('b2', 'src/index.ts', "export const answer: number = 'not a number';\n"),
      ]),
    );

    expect(result.typeChecked).toBe(true);
    expect(result.issues.length).toBeGreaterThan(0);
    const first = result.issues[0];
    expect(first?.severity).toBe('high');
    expect(first?.location).toContain('src/index.ts');
    expect(first?.message).toContain('TS');
  });

  it('路径非法直接判 high，不落盘到工作目录之外', async () => {
    const result = await service.check(
      'proj-escape',
      outputFixture([
        fileBlock('b1', 'src/index.ts', 'export const a = 1;\n'),
        fileBlock('b2', '../escape.ts', 'export const b = 2;\n'),
      ]),
    );

    expect(result.issues.some((issue) => issue.message.includes('路径非法'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'escape.ts'))).toBe(false);
  });

  it('没有任何 file 块时拒绝通过', async () => {
    const result = await service.check('proj-empty', outputFixture([]));

    expect(result.typeChecked).toBe(false);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toContain('file 块');
  });

  it('重新生成会清掉旧文件，避免幽灵错误', async () => {
    await service.check(
      'proj-reset',
      outputFixture([fileBlock('b1', 'src/old.ts', 'export const old = 1;\n')]),
    );
    expect(fs.existsSync(path.join(root, 'proj-reset', 'code', 'src', 'old.ts'))).toBe(true);

    await service.check(
      'proj-reset',
      outputFixture([fileBlock('b1', 'src/new.ts', 'export const fresh = 1;\n')]),
    );
    expect(fs.existsSync(path.join(root, 'proj-reset', 'code', 'src', 'old.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'proj-reset', 'code', 'src', 'new.ts'))).toBe(true);
  });
});

describe('代码接口（F9，API）', () => {
  let built: BuiltApp;
  let codegenRoot: string;

  beforeEach(async () => {
    codegenRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-codegen-api-'));
    built = await buildApp({
      dbPath: ':memory:',
      llmMode: 'mock',
      logger: false,
      codegenRoot,
    });
  });

  afterEach(async () => {
    await built.app.close();
    fs.rmSync(codegenRoot, { recursive: true, force: true });
  });

  async function createProject(): Promise<string> {
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '代码接口测试', oneLiner: '验证代码接口' },
    });
    return created.json().project.id as string;
  }

  it('没有代码时返回 generated=false，重新校验给出明确错误', async () => {
    const id = await createProject();

    const tree = await built.app.inject({ method: 'GET', url: `/api/projects/${id}/code` });
    expect(tree.statusCode).toBe(200);
    expect(tree.json().generated).toBe(false);
    expect(tree.json().files).toEqual([]);

    const recheck = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/code/recheck`,
    });
    expect(recheck.statusCode).toBe(409);
    expect(recheck.json().error.code).toBe('CODE_NOT_GENERATED');
  });

  it('读文件必须命中已落盘的文件', async () => {
    const id = await createProject();
    const missing = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${id}/code/file?path=src/index.ts`,
    });
    expect(missing.statusCode).toBe(404);
  });
});
