import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';
import type { RequirementResponder } from '../src/agents/requirementResponder';
import { NegotiationResponseSchema } from '../src/domain/negotiation';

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

async function runStage(projectId: string, stage: string, payload: Record<string, unknown> = {}) {
  return built.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/stages/${stage}/run`,
    payload: { reviewMode: 'off', ...payload },
  });
}

async function approve(projectId: string, stage: string) {
  return built.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/stages/${stage}/approve`,
    payload: {},
  });
}

async function answerBlocking(projectId: string, stage: string) {
  const detail = await built.app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/stages/${stage}`,
  });
  const question = detail.json().openBlockingQuestions[0];
  expect(question).toBeTruthy();
  const answered = await built.app.inject({
    method: 'POST',
    url: `/api/questions/${question.id}/answer`,
    payload: { useDefault: true },
  });
  expect(answered.statusCode).toBe(200);
}

/** 走到设计阶段运行完成（且设计已提出变更请求） */
async function prepareDesign(): Promise<{ projectId: string; designRun: any }> {
  const projectId = await createProject();
  expect((await runStage(projectId, 'initiation')).statusCode).toBe(200);
  expect((await approve(projectId, 'initiation')).statusCode).toBe(200);
  expect((await runStage(projectId, 'requirements')).statusCode).toBe(200);
  expect((await approve(projectId, 'requirements')).statusCode).toBe(200);

  const first = await runStage(projectId, 'design');
  expect(first.statusCode).toBe(200);
  expect(first.json().blockingQuestions.length).toBeGreaterThan(0);
  await answerBlocking(projectId, 'design');

  const second = await runStage(projectId, 'design');
  expect(second.statusCode).toBe(200);
  return { projectId, designRun: second.json() };
}

function requirementVersion(projectId: string): number {
  const artifacts = built.ctx.artifacts.listByStage(projectId, 'requirements');
  return artifacts[0]?.currentVersion?.version ?? 0;
}

describe('negotiation (design → requirements)', () => {
  it('opens a negotiation thread when design reports a requirement gap', async () => {
    const { projectId, designRun } = await prepareDesign();

    expect(designRun.negotiations).toHaveLength(1);
    const [opened] = designRun.negotiations;
    expect(opened.duplicated).toBe(false);
    expect(opened.thread.type).toBe('negotiation');
    expect(opened.thread.stageKey).toBe('design');
    expect(opened.thread.targetStage).toBe('requirements');
    expect(opened.thread.status).toBe('open');
    expect(opened.change.source).toBe('agent');
    expect(opened.change.originStage).toBe('design');
    expect(opened.change.status).toBe('proposed');
    expect(opened.change.threadId).toBe(opened.thread.id);

    const messages = built.ctx.dialogue.listMessages(opened.thread.id);
    expect(messages.map((message) => message.kind)).toEqual(['proposal']);
    expect(messages[0]!.from).toBe('design');
    expect(messages[0]!.to).toBe('requirements');
    expect(messages[0]!.payload).toMatchObject({ changeRequestId: opened.change.id });

    // 协商只是提出，不动需求文档
    expect(requirementVersion(projectId)).toBe(1);
  });

  it('respond produces a draft without touching the requirements artifact', async () => {
    const { projectId, designRun } = await prepareDesign();
    const [opened] = designRun.negotiations;

    const response = await built.app.inject({
      method: 'POST',
      url: `/api/threads/${opened.thread.id}/respond`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.response.decision).toBe('accept');
    expect(body.response.operations).toHaveLength(1);
    expect(body.response.operations[0]).toMatchObject({
      op: 'add_requirement',
      reqId: 'NFR-004',
    });
    expect(body.change.status).toBe('answered');
    expect(body.change.response).not.toBeNull();

    // 人工没确认前不升版（ADR C2）
    expect(requirementVersion(projectId)).toBe(1);
    const kinds = built.ctx.dialogue
      .listMessages(opened.thread.id)
      .map((message) => message.kind);
    expect(kinds).toEqual(['proposal', 'proposal']);

    const approveRequirements = await approve(projectId, 'requirements');
    expect(approveRequirements.statusCode).toBe(409);
    expect(approveRequirements.json().error.code).toBe('PENDING_NEGOTIATION');
  });

  it('confirm applies the draft, bumps requirements version and marks downstream stale', async () => {
    const { projectId, designRun } = await prepareDesign();
    const [opened] = designRun.negotiations;

    await built.app.inject({
      method: 'POST',
      url: `/api/threads/${opened.thread.id}/respond`,
    });

    const confirmed = await built.app.inject({
      method: 'POST',
      url: `/api/change-requests/${opened.change.id}/confirm`,
      payload: { accept: true, comment: '同意补充回滚规则' },
    });
    expect(confirmed.statusCode).toBe(200);
    const body = confirmed.json();

    expect(body.change.status).toBe('applied');
    expect(body.thread.status).toBe('resolved');
    expect(body.artifact.currentVersion.version).toBe(2);
    expect(body.artifact.currentVersion.markdown).toContain('NFR-004');

    const requirementBlock = body.artifact.currentVersion.blocks.find(
      (block: { type: string; reqId?: string }) =>
        block.type === 'requirement' && block.reqId === 'NFR-004',
    );
    expect(requirementBlock).toBeTruthy();

    // 需求被改写：本阶段待重新批准，下游全部 stale
    expect(body.staleStages.map((stage: { key: string }) => stage.key)).toContain('design');
    expect(built.ctx.stages.get(projectId, 'requirements')!.status).toBe('awaiting_approval');
    expect(built.ctx.stages.get(projectId, 'design')!.status).toBe('stale');

    const kinds = built.ctx.dialogue
      .listMessages(opened.thread.id)
      .map((message) => message.kind);
    expect(kinds).toEqual(['proposal', 'proposal', 'directive', 'revision']);
  });

  it('reject closes the negotiation without bumping the version', async () => {
    const { projectId, designRun } = await prepareDesign();
    const [opened] = designRun.negotiations;

    await built.app.inject({
      method: 'POST',
      url: `/api/threads/${opened.thread.id}/respond`,
    });
    const rejected = await built.app.inject({
      method: 'POST',
      url: `/api/change-requests/${opened.change.id}/confirm`,
      payload: { accept: false, comment: '不回滚，成本太高' },
    });

    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().change.status).toBe('rejected');
    expect(rejected.json().thread.status).toBe('aborted');
    expect(requirementVersion(projectId)).toBe(1);

    const messages = built.ctx.dialogue.listMessages(opened.thread.id);
    expect(messages.at(-1)!.kind).toBe('reject');
    expect(messages.at(-1)!.from).toBe('human');
  });

  it('does not open a second thread when the same stage runs again', async () => {
    const { projectId, designRun } = await prepareDesign();
    const [opened] = designRun.negotiations;

    const rerun = await runStage(projectId, 'design');
    expect(rerun.statusCode).toBe(200);
    expect(rerun.json().negotiations).toHaveLength(1);
    expect(rerun.json().negotiations[0].duplicated).toBe(true);
    expect(rerun.json().negotiations[0].thread.id).toBe(opened.thread.id);

    const threads = built.ctx.dialogue.findThreads(projectId, { type: 'negotiation' });
    expect(threads).toHaveLength(1);
  });

  it('keeps clarify as an open thread that cannot be confirmed', async () => {
    const { projectId, designRun } = await prepareDesign();
    const [opened] = designRun.negotiations;

    const clarifyResponder: RequirementResponder = {
      name: 'test-clarify',
      async respond() {
        return NegotiationResponseSchema.parse({
          decision: 'clarify',
          summary: '缺少回滚范围说明，无法补充',
          artifactKey: 'srs',
          operations: [],
          openQuestions: ['回滚范围是整个流程还是单步操作？'],
        });
      },
    };

    const replied = await built.ctx.negotiation.respond(opened.thread.id, {
      responder: clarifyResponder,
    });
    expect(replied.response.decision).toBe('clarify');
    expect(replied.thread.status).toBe('open');
    expect(replied.change.status).toBe('answered');

    const kinds = built.ctx.dialogue
      .listMessages(opened.thread.id)
      .map((message) => message.kind);
    expect(kinds).toEqual(['proposal', 'critique']);

    const confirmed = await built.app.inject({
      method: 'POST',
      url: `/api/change-requests/${opened.change.id}/confirm`,
      payload: { accept: true },
    });
    expect(confirmed.statusCode).toBe(409);
    expect(confirmed.json().error.code).toBe('NO_RESPONSE');
    expect(requirementVersion(projectId)).toBe(1);
  });

  it('requires a verdict before an escalated stage can be approved', async () => {
    const projectId = await createProject();
    await runStage(projectId, 'initiation');
    await approve(projectId, 'initiation');
    await runStage(projectId, 'requirements');

    const thread = built.ctx.dialogue.createThread({
      projectId,
      stageKey: 'requirements',
      type: 'review',
      subject: '评审回环用尽',
    });
    built.ctx.dialogue.appendMessage({
      projectId,
      threadId: thread.id,
      stageKey: 'requirements',
      from: 'orchestrator',
      to: 'arbitrator',
      kind: 'escalate',
      round: 2,
      content: '已用尽 2 轮返修，升级仲裁。',
      payload: { reason: 'rounds_exhausted' },
    });
    built.ctx.dialogue.updateThread(thread.id, { status: 'escalated' });

    const blocked = await approve(projectId, 'requirements');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe('ESCALATED_UNRESOLVED');

    const resolved = await built.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/resolve`,
      payload: { verdict: '以评审意见为准，按 medium 问题返修后放行' },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().thread.status).toBe('resolved');

    const approvedAgain = await approve(projectId, 'requirements');
    expect(approvedAgain.statusCode).toBe(200);
  });
});
