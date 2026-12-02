import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';
import { DialogueWindow, SUMMARY_MAX_CHARS, type Compressor } from '../src/services/dialogueWindow';

let built: BuiltApp;

beforeEach(async () => {
  built = await buildApp({ dbPath: ':memory:', llmMode: 'mock', logger: false });
});

afterEach(async () => {
  await built.app.close();
});

async function createProject(): Promise<string> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: {
      name: '校园二手交易平台',
      oneLiner: '面向本校学生的二手商品交易平台。',
      goals: ['完成交易闭环'],
      constraints: { tech: 'Next.js + SQLite', team: '3 人', period: '3 周' },
      glossary: {},
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json().project.id;
}

function makeThread(projectId: string) {
  return built.ctx.dialogue.createThread({
    projectId,
    stageKey: 'design',
    type: 'review',
    subject: 'FR-007 缺少退款接口',
  });
}

async function appendMany(threadId: string, projectId: string, count: number) {
  for (let index = 0; index < count; index += 1) {
    await built.ctx.dialogueWindow.append({
      projectId,
      threadId,
      stageKey: 'design',
      from: index % 2 === 0 ? 'design' : 'reviewer',
      to: index % 2 === 0 ? 'reviewer' : 'design',
      kind: index % 2 === 0 ? 'proposal' : 'critique',
      content: `第 ${index + 1} 条消息：讨论退款接口是否需要独立端点以及错误码设计。`,
    });
  }
}

describe('dialogue window', () => {
  it('keeps all messages while under the window size', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);

    await appendMany(thread.id, projectId, 3);

    const context = built.ctx.dialogueWindow.buildContext(thread.id);
    expect(context.messages).toHaveLength(3);
    expect(context.summary).toBe('');
    expect(context.compactedCount).toBe(0);
    expect(built.ctx.dialogue.countInWindow(thread.id)).toBe(3);
  });

  it('compacts overflow into a summary capped at 200 chars and keeps the last 10', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);

    await appendMany(thread.id, projectId, 15);

    const stored = built.ctx.dialogue.getThread(thread.id);
    expect(stored).not.toBeNull();
    expect(stored!.summary.length).toBeGreaterThan(0);
    expect(stored!.summary.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(stored!.summaryUntilSeq).toBe(5);

    const context = built.ctx.dialogueWindow.buildContext(thread.id);
    expect(context.messages).toHaveLength(10);
    expect(context.messages[0]!.seq).toBe(6);
    expect(context.messages.at(-1)!.content).toContain('第 15 条消息');
    expect(context.compactedCount).toBe(5);

    // 窗口内消息全部 inWindow=true，压缩掉的全部 inWindow=false
    expect(context.messages.every((message) => message.inWindow)).toBe(true);
    const all = built.ctx.dialogue.listMessages(thread.id);
    const compacted = all.filter((message) => !message.inWindow && message.kind !== 'summary');
    expect(compacted).toHaveLength(5);
  });

  it('records a summary marker message at each compaction point', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);

    await appendMany(thread.id, projectId, 13);
    await appendMany(thread.id, projectId, 4);

    const markers = built.ctx.dialogue
      .listMessages(thread.id)
      .filter((message) => message.kind === 'summary');
    expect(markers.length).toBeGreaterThanOrEqual(1);
    expect(markers[0]!.content).toContain('已压缩');
    expect(markers[0]!.payload).toMatchObject({ untilSeq: expect.any(Number) });
  });

  it('is idempotent: no second compaction while the window is full', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);

    await appendMany(thread.id, projectId, 12);
    const before = built.ctx.dialogue.getThread(thread.id)!.summaryUntilSeq;

    const again = await built.ctx.dialogueWindow.compact(thread.id);
    expect(again).toBeNull();
    expect(built.ctx.dialogue.getThread(thread.id)!.summaryUntilSeq).toBe(before);
  });

  it('falls back to dropping messages when the compressor throws', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);

    const broken: Compressor = {
      name: 'broken',
      async compress() {
        throw new Error('模型不可用');
      },
    };
    const window = new DialogueWindow(built.ctx.dialogue, broken, 10);

    for (let index = 0; index < 12; index += 1) {
      await window.append({
        projectId,
        threadId: thread.id,
        stageKey: 'design',
        from: 'design',
        to: 'reviewer',
        kind: 'proposal',
        content: `消息 ${index + 1}`,
      });
    }

    const stored = built.ctx.dialogue.getThread(thread.id)!;
    expect(stored.summary).toContain('压缩失败');
    expect(stored.summaryUntilSeq).toBe(2);
    expect(window.buildContext(thread.id).messages).toHaveLength(10);
  });
});

describe('dialogue api', () => {
  it('lists threads for a project and returns window plus full history', async () => {
    const projectId = await createProject();
    const thread = makeThread(projectId);
    await appendMany(thread.id, projectId, 12);

    const list = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/dialogue?stage=design`,
    });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].thread.id).toBe(thread.id);
    expect(body.items[0].messageCount).toBe(14); // 12 条消息 + 2 条压缩占位
    expect(body.items[0].windowSize).toBe(10);
    expect(body.items[0].compactedCount).toBe(2);

    const detail = await built.app.inject({ method: 'GET', url: `/api/threads/${thread.id}` });
    expect(detail.statusCode).toBe(200);
    const payload = detail.json();
    expect(payload.window).toHaveLength(10);
    expect(payload.messages).toHaveLength(14);
    expect(payload.context.summary.length).toBeGreaterThan(0);
  });

  it('returns 404 for unknown thread and unknown project', async () => {
    const missingThread = await built.app.inject({
      method: 'GET',
      url: '/api/threads/not-exist',
    });
    expect(missingThread.statusCode).toBe(404);
    expect(missingThread.json().error.code).toBe('NOT_FOUND');

    const missingProject = await built.app.inject({
      method: 'GET',
      url: '/api/projects/not-exist/dialogue',
    });
    expect(missingProject.statusCode).toBe(404);
  });
});
