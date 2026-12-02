import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';
import type { SemanticReviewer, SemanticReviewRequest } from '../src/agents/reviewerAgent';
import { ReviewLoop, type ReviewRound } from '../src/services/reviewLoop';
import type { ReviewIssueInput } from '../src/domain/types';
import type { StageOutput } from '../src/domain/schemas';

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
    payload,
  });
}

async function approveStage(projectId: string, stage: string) {
  const response = await built.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/stages/${stage}/approve`,
    payload: {},
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

async function prepareRequirements(projectId: string) {
  const initiation = await runStage(projectId, 'initiation');
  expect(initiation.statusCode).toBe(200);
  await approveStage(projectId, 'initiation');
}

function stubOutput(summary: string): StageOutput {
  return {
    stage: 'requirements',
    summary,
    artifacts: [
      {
        key: 'srs',
        type: 'srs',
        title: '需求规格说明书',
        blocks: [{ id: 'b1', type: 'paragraph', text: '返修后的正文' }],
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
  };
}

class CountingReviewer implements SemanticReviewer {
  readonly name = 'counting';
  calls = 0;
  constructor(private readonly issues: ReviewIssueInput[]) {}

  async review(_request: SemanticReviewRequest): Promise<ReviewIssueInput[]> {
    this.calls += 1;
    return this.issues;
  }
}

describe('review dialogue (record mode)', () => {
  it('records proposal and accept for a clean stage', async () => {
    const projectId = await createProject();
    const run = await runStage(projectId, 'initiation');
    expect(run.statusCode).toBe(200);
    const body = run.json();
    expect(body.review).toMatchObject({ status: 'resolved', rounds: 1, accepted: true });

    const messages = built.ctx.dialogue.listMessages(body.review.threadId);
    expect(messages.map((message) => message.kind)).toEqual(['proposal', 'accept']);
    expect(messages[0]!.from).toBe('initiation');
    expect(messages[0]!.to).toBe('reviewer');
    expect(messages[0]!.payload).toMatchObject({ runId: body.run.id });

    const list = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/dialogue?stage=initiation&type=review`,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0].thread.status).toBe('resolved');
  });

  it('does not open a review thread while blocking questions are open', async () => {
    const projectId = await createProject();
    await prepareRequirements(projectId);
    expect((await runStage(projectId, 'requirements')).statusCode).toBe(200);
    await approveStage(projectId, 'requirements');

    const design = await runStage(projectId, 'design');
    expect(design.statusCode).toBe(200);
    expect(design.json().stage.status).toBe('awaiting_answers');
    expect(design.json().review).toBeNull();

    const threads = built.ctx.dialogue.listThreads(projectId, { stageKey: 'design' });
    expect(threads).toHaveLength(0);
  });
});

describe('review loop (full mode)', () => {
  it('critiques once, revises, then accepts', async () => {
    const projectId = await createProject();
    await prepareRequirements(projectId);

    const run = await runStage(projectId, 'requirements', { reviewMode: 'full' });
    expect(run.statusCode).toBe(200);
    const body = run.json();
    expect(body.review).toMatchObject({ status: 'resolved', rounds: 2, accepted: true });

    const messages = built.ctx.dialogue.listMessages(body.review.threadId);
    expect(messages.map((message) => message.kind)).toEqual([
      'proposal',
      'critique',
      'revision',
      'accept',
    ]);

    const critique = messages.find((message) => message.kind === 'critique')!;
    expect(critique.payload).toMatchObject({ source: 'llm' });
    const issues = critique.payload.issues as ReviewIssueInput[];
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.severity !== 'low')).toBe(true);

    const revision = messages.find((message) => message.kind === 'revision')!;
    expect(revision.round).toBe(2);
    expect(revision.runId).toBeTruthy();
    expect(revision.runId).not.toBe(body.run.id);

    // 返修产生新版本，且内容里能看到处理记录
    const artifact = body.artifacts[0];
    expect(artifact.currentVersion.version).toBe(2);
    expect(artifact.currentVersion.markdown).toContain('评审修订说明（第 2 轮修订）');
    expect(body.reviews).toHaveLength(0);

    // 一次生成 + 一次返修 = 两条 run 审计记录
    expect(built.ctx.runs.listByStage(projectId, 'requirements')).toHaveLength(2);
  });

  it('skips semantic review when deterministic rules report a high issue', async () => {
    const projectId = await createProject();
    const reviewer = new CountingReviewer([
      { severity: 'medium', message: '不该被调用', location: 'X', suggestion: 'X' },
    ]);
    const loop = new ReviewLoop({
      dialogue: built.ctx.dialogue,
      window: built.ctx.dialogueWindow,
      reviewer,
    });

    const initial: ReviewRound = {
      runId: 'run-initial',
      round: 1,
      summary: '设计初稿',
      artifactKeys: ['design'],
      issues: [
        {
          severity: 'high',
          message: '需求 FR-001 没有设计落点',
          location: 'FR-001',
          suggestion: '补充模块或接口',
        },
      ],
    };

    const result = await loop.execute({
      mode: 'full',
      projectId,
      stageKey: 'design',
      subject: '设计评审',
      maxRounds: 1,
      initial,
      materials: { output: stubOutput('设计初稿'), upstream: [] },
      revise: async () => {
        throw new Error('轮次用尽，不应返修');
      },
    });

    // B1：确定性 high 问题直接返修，不消耗语义评审
    expect(reviewer.calls).toBe(0);
    expect(result).toMatchObject({ status: 'escalated', accepted: false });

    const messages = built.ctx.dialogue.listMessages(result.threadId);
    expect(messages.map((message) => message.kind)).toEqual(['proposal', 'critique', 'escalate']);
    expect(messages[1]!.payload).toMatchObject({ source: 'deterministic' });
  });

  it('escalates when the critique survives all rounds', async () => {
    const projectId = await createProject();
    const issue: ReviewIssueInput = {
      severity: 'medium',
      message: '需求与设计不一致：FR-009 无接口',
      location: 'FR-009',
      suggestion: '补充接口',
    };
    const reviewer = new CountingReviewer([issue]);
    const loop = new ReviewLoop({
      dialogue: built.ctx.dialogue,
      window: built.ctx.dialogueWindow,
      reviewer,
    });

    let revisions = 0;
    const result = await loop.execute({
      mode: 'full',
      projectId,
      stageKey: 'design',
      subject: '设计评审',
      maxRounds: 2,
      initial: { runId: 'run-1', round: 1, summary: '设计初稿', artifactKeys: [], issues: [] },
      materials: { output: stubOutput('设计初稿'), upstream: [] },
      revise: async ({ round }) => {
        revisions += 1;
        return {
          runId: `run-${round}`,
          round,
          summary: '修订稿',
          artifactKeys: [],
          issues: [issue],
          materials: { output: stubOutput('修订稿'), upstream: [] },
        };
      },
    });

    expect(revisions).toBe(1);
    expect(result).toMatchObject({ status: 'escalated', rounds: 2, accepted: false });

    const kinds = built.ctx.dialogue
      .listMessages(result.threadId)
      .map((message) => message.kind);
    expect(kinds).toEqual(['proposal', 'critique', 'revision', 'critique', 'escalate']);

    const escalate = built.ctx.dialogue
      .listMessages(result.threadId)
      .find((message) => message.kind === 'escalate')!;
    expect(escalate.to).toBe('arbitrator');
    expect(escalate.payload).toMatchObject({ reason: 'rounds_exhausted' });
    expect(built.ctx.dialogue.getThread(result.threadId)!.status).toBe('escalated');
  });

  it('degrades to accept when the semantic reviewer throws', async () => {
    const projectId = await createProject();
    const broken: SemanticReviewer = {
      name: 'broken',
      async review() {
        throw new Error('评审模型不可用');
      },
    };
    const loop = new ReviewLoop({
      dialogue: built.ctx.dialogue,
      window: built.ctx.dialogueWindow,
      reviewer: broken,
    });

    const result = await loop.execute({
      mode: 'full',
      projectId,
      stageKey: 'design',
      subject: '设计评审',
      maxRounds: 2,
      initial: { runId: 'run-1', round: 1, summary: '设计初稿', artifactKeys: [], issues: [] },
      materials: { output: stubOutput('设计初稿'), upstream: [] },
      revise: async () => {
        throw new Error('不应进入返修');
      },
    });

    expect(result).toMatchObject({ status: 'resolved', rounds: 1, accepted: true });
  });
});
