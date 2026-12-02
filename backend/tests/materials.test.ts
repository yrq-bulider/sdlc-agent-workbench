import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';

let built: BuiltApp;
let uploadsRoot: string;

beforeEach(async () => {
  uploadsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'se-materials-'));
  built = await buildApp({
    dbPath: ':memory:',
    llmMode: 'mock',
    logger: false,
    uploadsRoot,
    codegenRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'se-code-')),
  });
});

afterEach(async () => {
  await built.app.close();
  fs.rmSync(uploadsRoot, { recursive: true, force: true });
});

async function createProject(): Promise<string> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: {
      name: '图书借阅系统',
      oneLiner: '面向校内读者的借阅、续借与逾期管理平台。',
      goals: ['支持借阅闭环'],
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json().project.id;
}

const SEQUENCE_DIAGRAM = `sequenceDiagram
  actor Reader
  participant API
  participant LoanService
  Reader->>API: 提交借阅请求
  API->>LoanService: 校验库存与额度
  LoanService-->>API: 借阅成功
  API-->>Reader: 返回借阅单号
`;

describe('阶段材料上传', () => {
  it('上传纯文本时序图后能出现在阶段详情里', async () => {
    const projectId = await createProject();
    const upload = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/design/materials`,
      payload: { filename: 'borrow-sequence.mmd', text: SEQUENCE_DIAGRAM },
    });
    expect(upload.statusCode).toBe(201);
    const material = upload.json();
    expect(material.kind).toBe('diagram');
    expect(material.hasText).toBe(true);
    expect(material.excerpt).toContain('sequenceDiagram');

    const detail = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/stages/design`,
    });
    expect(detail.statusCode).toBe(200);
    const materials = detail.json().materials;
    expect(materials).toHaveLength(1);
    expect(materials[0].filename).toBe('borrow-sequence.mmd');
    // 列表只带摘要不带全文，避免详情接口过重
    expect(materials[0]).not.toHaveProperty('text');
  });

  it('图片材料落盘并可下载，且标记为无文本', async () => {
    const projectId = await createProject();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const upload = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/requirements/materials`,
      payload: {
        filename: 'usecase.png',
        mimeType: 'image/png',
        contentBase64: png.toString('base64'),
      },
    });
    expect(upload.statusCode).toBe(201);
    const material = upload.json();
    expect(material.kind).toBe('image');
    expect(material.hasText).toBe(false);

    const content = await built.app.inject({
      method: 'GET',
      url: `/api/materials/${material.id}/content`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-type']).toContain('image/png');
    expect(content.rawPayload.equals(png)).toBe(true);
  });

  it('纯文本材料也可以通过 base64 上传，服务端会解码成文本', async () => {
    const projectId = await createProject();
    const upload = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/requirements/materials`,
      payload: {
        filename: 'requirements.md',
        mimeType: 'text/markdown',
        contentBase64: Buffer.from('# 需求草稿\n- FR-001 借阅', 'utf8').toString('base64'),
      },
    });
    expect(upload.statusCode).toBe(201);
    const material = upload.json();
    expect(material.kind).toBe('document');
    expect(material.excerpt).toContain('FR-001');
  });

  it('同时传 text 和 contentBase64 会被拒绝', async () => {
    const projectId = await createProject();
    const response = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/design/materials`,
      payload: { filename: 'a.md', text: 'x', contentBase64: 'eA==' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('未知阶段拒绝上传', async () => {
    const projectId = await createProject();
    const response = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/nope/materials`,
      payload: { filename: 'a.md', text: 'x' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('删除材料后列表为空且原始文件被清理', async () => {
    const projectId = await createProject();
    const upload = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/design/materials`,
      payload: {
        filename: 'flow.png',
        mimeType: 'image/png',
        contentBase64: Buffer.from('fake').toString('base64'),
      },
    });
    const material = upload.json();
    const stored = fs.readdirSync(path.join(uploadsRoot, projectId));
    expect(stored).toHaveLength(1);

    const removed = await built.app.inject({
      method: 'DELETE',
      url: `/api/materials/${material.id}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(fs.readdirSync(path.join(uploadsRoot, projectId))).toHaveLength(0);

    const list = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/stages/design/materials`,
    });
    expect(list.json().items).toHaveLength(0);
  });

  it('上传的材料会进入生成上下文，产物中声明依据', async () => {
    const projectId = await createProject();

    for (const stage of ['initiation', 'requirements']) {
      const run = await built.app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/stages/${stage}/run`,
        payload: { reviewMode: 'off' },
      });
      expect(run.statusCode).toBe(200);
      const approve = await built.app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/stages/${stage}/approve`,
        payload: {},
      });
      expect(approve.statusCode).toBe(200);
    }

    await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/design/materials`,
      payload: { filename: 'borrow-sequence.mmd', text: SEQUENCE_DIAGRAM },
    });

    const run = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/design/run`,
      payload: { reviewMode: 'off' },
    });
    expect(run.statusCode).toBe(200);

    const detail = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/stages/design`,
    });
    const markdown = detail
      .json()
      .artifacts.map((artifact: { currentVersion: { markdown: string } | null }) =>
        artifact.currentVersion?.markdown ?? '',
      )
      .join('\n');
    expect(markdown).toContain('依据的上传材料');
    expect(markdown).toContain('borrow-sequence.mmd');

    // 运行记录里也留痕，便于追溯"这次产物用了哪些材料"
    expect(JSON.stringify(run.json().run.input)).toContain('borrow-sequence.mmd');
    expect(JSON.stringify(run.json().run.input)).toContain('LoanService');
  });

  it('可执行类型的材料只允许下载，不内联返回（防存储型 XSS）', async () => {
    const projectId = await createProject();
    const html = Buffer.from('<script>alert(1)</script>', 'utf8');
    const upload = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/stages/requirements/materials`,
      payload: {
        filename: 'evil.html',
        mimeType: 'text/html',
        contentBase64: html.toString('base64'),
      },
    });
    expect(upload.statusCode).toBe(201);

    const content = await built.app.inject({
      method: 'GET',
      url: `/api/materials/${upload.json().id}/content`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-disposition']).toMatch(/^attachment;/);
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    expect(String(content.headers['content-security-policy'])).toContain('sandbox');
  });
});
