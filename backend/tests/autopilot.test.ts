import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type BuiltApp } from '../src/app';
import { decideStepOutcome, planToSteps, summarizeSteps } from '../src/domain/autopilot';
import { buildCompletionPlan } from '../src/domain/anchoring';
import type { Project, Stage, StageDetail } from '../src/domain/types';
import { STAGE_DEFINITIONS } from '../src/domain/stages';

function stageFixture(key: string, status: Stage['status']): Stage {
  const definition = STAGE_DEFINITIONS.find((item) => item.key === key);
  if (!definition) throw new Error(`未知阶段：${key}`);
  return {
    id: `stage-${key}`,
    projectId: 'p1',
    key: definition.key,
    title: definition.title,
    status,
    order: definition.order,
    approvedAt: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function projectFixture(entryMode: Project['entryMode'], anchorStage: Project['anchorStage']): Project {
  return {
    id: 'p1',
    name: '校园二手交易平台',
    oneLiner: '闭环',
    goals: [],
    constraints: {},
    glossary: {},
    entryMode,
    anchorStage,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function detailFixture(options: {
  status?: Stage['status'];
  blocking?: number;
  pendingInferred?: number;
  openNegotiations?: number;
}): StageDetail {
  const stage = stageFixture('design', options.status ?? 'awaiting_approval');
  return {
    project: projectFixture('scratch', null),
    stage,
    definition: {
      key: 'design',
      title: '概要/详细设计',
      description: '',
      agent: 'design',
      artifactTypes: ['design'],
      requiredSlots: [],
      qualityChecks: [],
    },
    artifacts: [],
    questions: [],
    reviews: [],
    traceLinks: [],
    latestRun: null,
    canRun: true,
    missingUpstream: [],
    reverseInference: false,
    pendingInferredCount: options.pendingInferred ?? 0,
    openNegotiations: options.openNegotiations ?? 0,
    openBlockingQuestions: Array.from({ length: options.blocking ?? 0 }, (_unused, index) => ({
      id: `q-${index}`,
      code: `Q-${index}`,
      projectId: 'p1',
      stageKey: 'design',
      text: '问题',
      why: '',
      blocking: true,
      options: [],
      defaultAnswer: '默认答案',
      answer: null,
      status: 'open',
      createdAt: '2026-01-01T00:00:00.000Z',
      answeredAt: null,
    })),
  } as StageDetail;
}

describe('autopilot 计划与决策（F8，纯函数）', () => {
  it('把补齐计划转成步骤序列，reuse 直接跳过', () => {
    const plan = buildCompletionPlan({
      project: projectFixture('anchor', 'design'),
      stages: [
        stageFixture('initiation', 'approved'),
        stageFixture('requirements', 'not_started'),
        stageFixture('design', 'not_started'),
        stageFixture('test', 'not_started'),
        stageFixture('implementation', 'not_started'),
        stageFixture('deployment', 'not_started'),
      ],
      artifacts: [],
    });

    const prepared = planToSteps(plan);
    expect(prepared.reused).toEqual(['initiation']);
    expect(prepared.steps.map((step) => step.stageKey)).toEqual([
      'requirements',
      'design',
      'test',
      'implementation',
      'deployment',
    ]);
    expect(prepared.steps[0]?.action).toBe('infer');
    expect(prepared.steps[0]?.seq).toBe(1);
    expect(prepared.steps[1]?.action).toBe('forward');
    expect(prepared.skippedBlocked).toHaveLength(0);
  });

  it('反推阶段一律停下等人确认（ADR Q1）', () => {
    const outcome = decideStepOutcome({
      action: 'infer',
      autoApprove: true,
      onBlocking: 'assume',
      detail: detailFixture({ pendingInferred: 0 }),
      answerableBlocking: 0,
    });
    expect(outcome.kind).toBe('wait_human');
  });

  it('有未确认反推产物时不允许自动批准', () => {
    const outcome = decideStepOutcome({
      action: 'forward',
      autoApprove: true,
      onBlocking: 'assume',
      detail: detailFixture({ pendingInferred: 2 }),
      answerableBlocking: 0,
    });
    expect(outcome.kind).toBe('wait_human');
  });

  it('阻塞问题按策略分流：pause 停、assume 推进、skip 跳过', () => {
    const detail = detailFixture({ blocking: 2 });
    expect(
      decideStepOutcome({
        action: 'forward',
        autoApprove: true,
        onBlocking: 'pause',
        detail,
        answerableBlocking: 2,
      }).kind,
    ).toBe('wait_human');

    expect(
      decideStepOutcome({
        action: 'forward',
        autoApprove: true,
        onBlocking: 'assume',
        detail,
        answerableBlocking: 2,
      }).kind,
    ).toBe('advance');

    // 只有部分问题能自动回答时不能 assume，否则会带缺口继续
    expect(
      decideStepOutcome({
        action: 'forward',
        autoApprove: true,
        onBlocking: 'assume',
        detail,
        answerableBlocking: 1,
      }).kind,
    ).toBe('wait_human');

    expect(
      decideStepOutcome({
        action: 'forward',
        autoApprove: true,
        onBlocking: 'skip',
        detail,
        answerableBlocking: 0,
      }).kind,
    ).toBe('skip');
  });

  it('关闭自动批准后每步都等人', () => {
    const outcome = decideStepOutcome({
      action: 'forward',
      autoApprove: false,
      onBlocking: 'assume',
      detail: detailFixture({}),
      answerableBlocking: 0,
    });
    expect(outcome.kind).toBe('wait_human');
  });

  it('本阶段发起的协商未闭环时必须停下等人（ADR C2）', () => {
    const outcome = decideStepOutcome({
      action: 'forward',
      autoApprove: true,
      onBlocking: 'assume',
      detail: detailFixture({ openNegotiations: 1 }),
      answerableBlocking: 0,
    });
    expect(outcome.kind).toBe('wait_human');
    expect(outcome.kind === 'wait_human' && outcome.reason).toContain('协商');
  });

  it('统计各步状态', () => {
    expect(
      summarizeSteps([{ status: 'done' }, { status: 'done' }, { status: 'waiting_human' }]),
    ).toMatchObject({ done: 2, waiting_human: 1, pending: 0 });
  });
});

describe('autopilot 作业（F8，API）', () => {
  let built: BuiltApp;
  let codegenRoot: string;

  beforeEach(async () => {
    // 编码阶段会真的落盘 + 跑 tsc，用临时目录避免污染仓库
    codegenRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-codegen-'));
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

  const post = (url: string, payload: object = {}) =>
    built.app.inject({ method: 'POST', url, payload });
  const get = (url: string) => built.app.inject({ method: 'GET', url });

  async function createProject(anchorStage?: string): Promise<string> {
    const created = await post('/api/projects', {
      name: '校园二手交易平台',
      oneLiner: '二手交易闭环',
      goals: ['闭环'],
      constraints: {},
      glossary: {},
      ...(anchorStage ? { anchorStage } : {}),
    });
    return created.json().project.id as string;
  }

  /** 轮询作业详情直到离开 running/queued（避免测试依赖固定延时） */
  async function waitJob(jobId: string, timeoutMs = 8000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const body = (await get(`/api/autopilot/${jobId}`)).json() as {
        job: { status: string };
      };
      if (body.job.status !== 'running' && body.job.status !== 'queued') {
        return body as unknown as Record<string, unknown>;
      }
      if (Date.now() > deadline) throw new Error(`作业超时未结束：${body.job.status}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('创建作业：按计划落步骤，重复创建被拒', async () => {
    const id = await createProject();
    const created = await post(`/api/projects/${id}/autopilot`, { onBlocking: 'pause' });
    expect(created.statusCode).toBe(201);

    const body = created.json();
    expect(body.job.status).toBe('queued');
    expect(body.job.onBlocking).toBe('pause');
    expect(body.job.autoApprove).toBe(true);
    expect(body.steps).toHaveLength(6);
    expect(body.steps[0]).toMatchObject({ stageKey: 'initiation', status: 'pending', seq: 1 });

    const again = await post(`/api/projects/${id}/autopilot`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('JOB_ALREADY_ACTIVE');
  });

  it('关闭自动批准时单步执行会停下等人', async () => {
    const id = await createProject();
    const created = await post(`/api/projects/${id}/autopilot`, { autoApprove: false });
    const jobId = created.json().job.id as string;

    const stepped = await post(`/api/autopilot/${jobId}/step`);
    expect(stepped.statusCode).toBe(200);
    expect(stepped.json().outcome).toBe('wait_human');
    expect(stepped.json().job.status).toBe('blocked');

    const detail = await get(`/api/autopilot/${jobId}`);
    expect(detail.json().waiting.reason).toContain('自动批准');
  });

  it('遇阻暂停 → 人工闭环协商 → 继续跑到 done / 再建作业无活可干', async () => {
    const id = await createProject();
    const created = await post(`/api/projects/${id}/autopilot`, {
      onBlocking: 'assume',
      reviewMode: 'off',
    });
    const jobId = created.json().job.id as string;

    await post(`/api/autopilot/${jobId}/run`);
    const blocked = await waitJob(jobId);

    // 设计阶段必然提出变更请求，协商未闭环时作业必须停下等人工拍板（ADR C2）
    const blockedStatus = (blocked.job as { status: string }).status;
    expect(blockedStatus).toBe('blocked');
    const blockedReason = (blocked.job as { blockedReason: string | null }).blockedReason ?? '';
    expect(blockedReason).toContain('协商');

    // 人工闭环：让需求 Agent 应答，然后采纳升版
    const negotiations = (await get(`/api/projects/${id}/negotiations`)).json() as {
      items: Array<{ thread: { id: string }; change: { id: string } | null }>;
    };
    const pending = negotiations.items.find((item) => item.change);
    expect(pending).toBeTruthy();
    await post(`/api/threads/${pending?.thread.id}/respond`);
    const confirmed = await post(`/api/change-requests/${pending?.change?.id}/confirm`, {
      accept: true,
    });
    expect(confirmed.statusCode).toBe(200);

    // 继续跑：设计产物因需求升版变 stale，作业会重跑一次再批准
    await post(`/api/autopilot/${jobId}/resume`);
    await post(`/api/autopilot/${jobId}/run`);
    const done = await waitJob(jobId);

    expect((done.job as { error: string | null }).error).toBeNull();
    expect((done.job as { status: string }).status).toBe('done');
    expect((done.counts as Record<string, number>).done).toBe(6);

    const project = (await get(`/api/projects/${id}`)).json() as {
      stages: Array<{ key: string; status: string }>;
    };
    expect(project.stages.every((stage) => stage.status === 'approved')).toBe(true);

    // 编码阶段真的落盘了：文件树能读回，且通过了类型检查
    const code = (await get(`/api/projects/${id}/code`)).json() as {
      generated: boolean;
      files: Array<{ path: string }>;
      summary: { fileCount: number };
    };
    expect(code.generated).toBe(true);
    expect(code.files.map((file) => file.path)).toContain('src/index.ts');
    expect(code.summary.fileCount).toBeGreaterThan(0);

    // 导出也要认得 file 块：Markdown 里是「路径 + 代码块」，JSON 里是 codebase 产物
    const markdown = (await get(`/api/projects/${id}/export/markdown`)).body;
    expect(markdown).toContain('`src/index.ts`');
    expect(markdown).toContain('```typescript');
    expect(markdown).not.toContain('```undefined');

    const bundle = (await get(`/api/projects/${id}/export`)).json() as {
      stages: Array<{ key: string; artifacts: Array<{ type: string; markdown: string }> }>;
    };
    const codeStage = bundle.stages.find((stage) => stage.key === 'implementation');
    expect(codeStage?.artifacts.some((artifact) => artifact.type === 'codebase')).toBe(true);
    expect(codeStage?.artifacts[0]?.markdown).toContain('src/index.ts');

    const again = await post(`/api/projects/${id}/autopilot`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('NOTHING_TO_DO');
  });

  it('干预邮箱：directive 注入下一次生成，force_skip 直接跳过该阶段', async () => {
    const id = await createProject();

    const directive = await post(`/api/projects/${id}/interventions`, {
      kind: 'directive',
      text: '人工要求：所有导出必须支持 CSV',
    });
    expect(directive.statusCode).toBe(201);

    const created = await post(`/api/projects/${id}/autopilot`, { reviewMode: 'off' });
    const jobId = created.json().job.id as string;

    const first = await post(`/api/autopilot/${jobId}/step`);
    expect(first.json().outcome).toBe('advance');

    const runId = first.json().step.runId as string;
    const run = (await get(`/api/runs/${runId}`)).json() as {
      input: { human: { instruction: string | null } };
    };
    expect(run.input.human.instruction).toContain('所有导出必须支持 CSV');

    const list = (await get(`/api/projects/${id}/interventions`)).json() as {
      items: Array<{ kind: string; status: string }>;
    };
    expect(list.items[0]).toMatchObject({ kind: 'directive', status: 'applied' });

    // force_skip：第二阶段直接跳过，不调模型
    await post(`/api/projects/${id}/interventions`, {
      kind: 'force_skip',
      stageKey: 'requirements',
    });
    const second = await post(`/api/autopilot/${jobId}/step`);
    expect(second.json().outcome).toBe('skip');
    expect(second.json().step).toMatchObject({ stageKey: 'requirements', status: 'skipped' });
  });

  it('可以暂停、取消；结束后再推进直接返回 finished', async () => {
    const id = await createProject();
    const created = await post(`/api/projects/${id}/autopilot`, { reviewMode: 'off' });
    const jobId = created.json().job.id as string;

    const paused = await post(`/api/autopilot/${jobId}/pause`);
    expect(paused.json().job.status).toBe('paused');

    const cancelled = await post(`/api/autopilot/${jobId}/cancel`);
    expect(cancelled.json().job.status).toBe('cancelled');

    const stepped = await post(`/api/autopilot/${jobId}/step`);
    expect(stepped.json().finished).toBe(true);
    expect(stepped.json().outcome).toBe('finished');
  });

  it('遇到阻塞问题是 blocked 等人，不是 failed 终止', async () => {
    const id = await createProject();

    // 先把上游批掉，再跑设计：设计会提出阻塞问题，停在 awaiting_answers
    await post(`/api/projects/${id}/stages/initiation/run`, { reviewMode: 'off' });
    await post(`/api/projects/${id}/stages/initiation/approve`);
    await post(`/api/projects/${id}/stages/requirements/run`, { reviewMode: 'off' });
    await post(`/api/projects/${id}/stages/requirements/approve`);
    const design = await post(`/api/projects/${id}/stages/design/run`, { reviewMode: 'off' });
    expect(design.json().stage.status).toBe('awaiting_answers');

    // 作业接手时设计阶段仍有未回答的阻塞问题 → 应当 blocked
    const created = await post(`/api/projects/${id}/autopilot`, {
      onBlocking: 'pause',
      reviewMode: 'off',
    });
    const jobId = created.json().job.id as string;
    await post(`/api/autopilot/${jobId}/run`);
    const settled = await waitJob(jobId);

    expect((settled.job as { status: string }).status).toBe('blocked');
    expect((settled.job as { blockedReason: string | null }).blockedReason ?? '').toContain(
      'BLOCKING_QUESTIONS',
    );
    expect((settled.job as { error: string | null }).error).toBeNull();
  });
});
