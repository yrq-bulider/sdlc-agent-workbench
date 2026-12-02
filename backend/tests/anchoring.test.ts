import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';
import { buildCompletionPlan, plannedRunnable } from '../src/domain/anchoring';
import type { ArtifactDetail, Project, Stage } from '../src/domain/types';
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
    oneLiner: '二手交易闭环',
    goals: ['闭环'],
    constraints: {},
    glossary: {},
    entryMode,
    anchorStage,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function artifactFixture(
  stageKey: string,
  key: string,
  options: { inferred?: boolean; confirmed?: boolean } = {},
): ArtifactDetail {
  return {
    id: `a-${key}`,
    projectId: 'p1',
    stageKey: stageKey as ArtifactDetail['stageKey'],
    key,
    type: 'srs',
    title: key,
    status: 'draft',
    currentVersionId: 'v1',
    inferred: options.inferred ?? false,
    inferredConfirmedAt: options.confirmed ? '2026-01-02T00:00:00.000Z' : null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    currentVersion: {
      id: 'v1',
      artifactId: `a-${key}`,
      version: 1,
      markdown: `# ${key}`,
      changeSummary: 'AI 生成',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  };
}

describe('stage anchoring plan (F7, 纯函数)', () => {
  it('scratch 模式：按顺序推进，不产生反推', () => {
    const plan = buildCompletionPlan({
      project: projectFixture('scratch', null),
      stages: STAGE_DEFINITIONS.map((definition) => stageFixture(definition.key, 'not_started')),
      artifacts: [],
    });

    expect(plan.anchorStage).toBeNull();
    expect(plan.stages.every((stage) => stage.action !== 'infer')).toBe(true);
    expect(plan.requiresConfirmation).toHaveLength(0);
    expect(plan.next).toBe('initiation');
    // scratch 模式下每个阶段都可顺序运行，计划里不存在阻塞
    expect(plan.counts.blocked).toBe(0);
    expect(plan.counts.run).toBe(6);
    expect(plannedRunnable(plan)).toEqual([
      'initiation',
      'requirements',
      'design',
      'test',
      'implementation',
      'deployment',
    ]);
  });

  it('anchor=design：上游反推、锚点与下游顺序运行', () => {
    const plan = buildCompletionPlan({
      project: projectFixture('anchor', 'design'),
      stages: STAGE_DEFINITIONS.map((definition) => stageFixture(definition.key, 'not_started')),
      artifacts: [],
    });

    const byKey = new Map(plan.stages.map((stage) => [stage.stageKey, stage]));
    expect(byKey.get('initiation')?.action).toBe('infer');
    expect(byKey.get('initiation')?.direction).toBe('upstream');
    expect(byKey.get('requirements')?.action).toBe('infer');
    expect(byKey.get('design')?.action).toBe('run');
    expect(byKey.get('design')?.direction).toBe('anchor');
    expect(byKey.get('test')?.direction).toBe('downstream');
    expect(byKey.get('test')?.action).toBe('run');

    expect(plan.next).toBe('initiation');
    expect(plan.requiresConfirmation.map((item) => item.stageKey)).toEqual([
      'initiation',
      'requirements',
    ]);
    expect(plan.notes.join()).toContain('锚点阶段');
  });

  it('已批准的阶段复用，不重复运行', () => {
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
      artifacts: [artifactFixture('initiation', 'feasibility')],
    });

    const initiation = plan.stages.find((stage) => stage.stageKey === 'initiation');
    expect(initiation?.action).toBe('reuse');
    expect(plan.next).toBe('requirements');
    expect(plan.requiresConfirmation.map((item) => item.stageKey)).toEqual(['requirements']);
  });

  it('反推产物未确认时仍要求确认，已确认则不再提示', () => {
    const pending = buildCompletionPlan({
      project: projectFixture('anchor', 'design'),
      stages: [
        stageFixture('initiation', 'not_started'),
        stageFixture('requirements', 'awaiting_approval'),
        stageFixture('design', 'not_started'),
        stageFixture('test', 'not_started'),
        stageFixture('implementation', 'not_started'),
        stageFixture('deployment', 'not_started'),
      ],
      artifacts: [artifactFixture('requirements', 'srs', { inferred: true })],
    });

    const requirements = pending.stages.find((stage) => stage.stageKey === 'requirements');
    expect(requirements?.inferredPending).toBe(true);
    expect(pending.requiresConfirmation.map((item) => item.stageKey)).toContain('requirements');

    const confirmed = buildCompletionPlan({
      project: projectFixture('anchor', 'design'),
      stages: [
        stageFixture('initiation', 'not_started'),
        stageFixture('requirements', 'awaiting_approval'),
        stageFixture('design', 'not_started'),
        stageFixture('test', 'not_started'),
        stageFixture('implementation', 'not_started'),
        stageFixture('deployment', 'not_started'),
      ],
      artifacts: [artifactFixture('requirements', 'srs', { inferred: true, confirmed: true })],
    });

    expect(
      confirmed.stages.find((stage) => stage.stageKey === 'requirements')?.inferredPending,
    ).toBe(false);
    expect(confirmed.requiresConfirmation.map((item) => item.stageKey)).not.toContain(
      'requirements',
    );
  });
});

describe('stage anchoring (F7, API)', () => {
  let built: BuiltApp;

  beforeEach(async () => {
    built = await buildApp({ dbPath: ':memory:', llmMode: 'mock', logger: false });
  });

  afterEach(async () => {
    await built.app.close();
  });

  const post = (url: string, payload: object = {}) =>
    built.app.inject({ method: 'POST', url, payload });
  const put = (url: string, payload: object = {}) =>
    built.app.inject({ method: 'PUT', url, payload });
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
    expect(created.statusCode).toBe(201);
    return created.json().project.id as string;
  }

  it('创建时带 anchorStage 即进入锚点模式', async () => {
    const id = await createProject('design');
    const detail = await get(`/api/projects/${id}`);
    expect(detail.json().project.entryMode).toBe('anchor');
    expect(detail.json().project.anchorStage).toBe('design');
  });

  it('锚点上游未批准也能运行，产物标记为反推且必须确认后才能批准', async () => {
    const id = await createProject('design');

    const detailBefore = await get(`/api/projects/${id}/stages/requirements`);
    expect(detailBefore.json().reverseInference).toBe(true);
    expect(detailBefore.json().canRun).toBe(true);

    const run = await post(`/api/projects/${id}/stages/requirements/run`, { reviewMode: 'off' });
    expect(run.statusCode).toBe(200);

    const stageDetail = await get(`/api/projects/${id}/stages/requirements`);
    const artifacts = stageDetail.json().artifacts as ArtifactDetail[];
    expect(artifacts.length).toBeGreaterThan(0);
    expect(artifacts.every((artifact) => artifact.inferred)).toBe(true);
    expect(stageDetail.json().pendingInferredCount).toBe(artifacts.length);

    const blocked = await post(`/api/projects/${id}/stages/requirements/approve`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe('INFERRED_NEEDS_CONFIRM');

    const confirmed = await post(`/api/projects/${id}/stages/requirements/confirm-inferred`);
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().artifacts.every((a: ArtifactDetail) => a.inferredConfirmedAt)).toBe(
      true,
    );
    expect(confirmed.json().plan.requiresConfirmation.map((i: { stageKey: string }) => i.stageKey))
      .not.toContain('requirements');

    const approved = await post(`/api/projects/${id}/stages/requirements/approve`);
    expect(approved.statusCode).toBe(200);
  });

  it('计划接口给出补齐顺序，锚点上游优先反推', async () => {
    const id = await createProject('design');
    const plan = await get(`/api/projects/${id}/plan`);
    expect(plan.statusCode).toBe(200);
    expect(plan.json().next).toBe('initiation');
    expect(plan.json().counts.infer).toBe(2);
  });

  it('下游已批准时拒绝改锚点，切回 scratch 可清除锚点', async () => {
    const id = await createProject();
    await post(`/api/projects/${id}/stages/initiation/run`, { reviewMode: 'off' });
    await post(`/api/projects/${id}/stages/initiation/approve`);
    await post(`/api/projects/${id}/stages/requirements/run`, { reviewMode: 'off' });
    await post(`/api/projects/${id}/stages/requirements/approve`);

    // 需求（order=1）已在立项下游且已批准，此时把锚点前移到立项会让它的依据消失
    const conflict = await put(`/api/projects/${id}/anchor`, { stageKey: 'initiation' });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('ANCHOR_CONFLICT');

    // 锚点设到最下游不冲突
    const ok = await put(`/api/projects/${id}/anchor`, { stageKey: 'deployment' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().project.entryMode).toBe('anchor');

    const clear = await put(`/api/projects/${id}/anchor`, { stageKey: null });
    expect(clear.statusCode).toBe(200);
    expect(clear.json().project.entryMode).toBe('scratch');
    expect(clear.json().project.anchorStage).toBeNull();
  });
});
