import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';
import { ArbitrationService } from '../src/services/arbitration';
import type { ArbitrationRequest, Arbitrator } from '../src/agents/arbitrator';
import type { ReviewIssueInput } from '../src/domain/types';

class StubArbitrator implements Arbitrator {
  readonly name = 'stub-arbitrator';
  calls = 0;
  lastRequest: ArbitrationRequest | null = null;

  constructor(private readonly produce: () => unknown) {}

  async arbitrate(request: ArbitrationRequest): Promise<unknown> {
    this.calls += 1;
    this.lastRequest = request;
    return this.produce();
  }
}

const HIGH_ISSUE: ReviewIssueInput = {
  severity: 'high',
  location: 'FR-001',
  message: '需求 FR-001 没有设计落点',
  suggestion: '补充模块与接口',
};

const MEDIUM_ISSUE: ReviewIssueInput = {
  severity: 'medium',
  location: 'NFR',
  message: '非功能需求没有说明验证方式',
  suggestion: '补充验证方法',
};

describe('arbitration (F5)', () => {
  let built: BuiltApp;

  beforeEach(async () => {
    built = await buildApp({ dbPath: ':memory:', llmMode: 'mock', logger: false });
  });

  afterEach(async () => {
    await built.app.close();
  });

  const post = (url: string, payload: object = {}) =>
    built.app.inject({ method: 'POST', url, payload });
  const get = (url: string) => built.app.inject({ method: 'GET', url });

  async function createProject(): Promise<string> {
    const created = await post('/api/projects', {
      name: '校园二手交易平台',
      oneLiner: '二手交易闭环',
      goals: ['闭环'],
      constraints: {},
      glossary: {},
    });
    const id = created.json().project.id as string;
    await post(`/api/projects/${id}/stages/initiation/run`, { reviewMode: 'off' });
    await post(`/api/projects/${id}/stages/initiation/approve`);
    return id;
  }

  /** 需求阶段用 1 轮上限跑 full 评审，必然因轮次用尽升级仲裁 */
  async function escalateRequirements(projectId: string): Promise<{ threadId: string }> {
    const result = await post(`/api/projects/${projectId}/stages/requirements/run`, {
      reviewMode: 'full',
      maxReviewRounds: 1,
    });
    const body = result.json();
    expect(body.review.status).toBe('escalated');
    return { threadId: body.review.threadId as string };
  }

  /** 直接造一条"两轮批评同一问题后升级"的线程，供纯服务层断言 */
  function seedEscalatedThread(projectId: string): string {
    const thread = built.ctx.dialogue.createThread({
      projectId,
      stageKey: 'design',
      type: 'review',
      subject: '设计评审',
      maxRounds: 2,
    });
    const base = { projectId, threadId: thread.id, stageKey: 'design' as const };

    built.ctx.dialogue.appendMessage({
      ...base,
      from: 'design',
      to: 'reviewer',
      kind: 'proposal',
      round: 1,
      content: '提交设计初稿待评审',
      payload: { artifactKeys: ['design'] },
    });
    for (let round = 1; round <= 2; round += 1) {
      built.ctx.dialogue.appendMessage({
        ...base,
        from: 'reviewer',
        to: 'design',
        kind: 'critique',
        round,
        content: `第 ${round} 轮评审发现 2 个问题`,
        payload: { issues: [HIGH_ISSUE, MEDIUM_ISSUE], round },
      });
      if (round === 1) {
        built.ctx.dialogue.appendMessage({
          ...base,
          from: 'design',
          to: 'reviewer',
          kind: 'revision',
          round: 2,
          content: '第 2 轮修订：已按意见补充设计落点',
          payload: { addressed: ['FR-001', 'NFR'] },
        });
      }
    }
    built.ctx.dialogue.appendMessage({
      ...base,
      from: 'orchestrator',
      to: 'arbitrator',
      kind: 'escalate',
      round: 2,
      content: '已用尽 2 轮返修，升级仲裁或转人工处理。',
      payload: { reason: 'rounds_exhausted', issues: [HIGH_ISSUE, MEDIUM_ISSUE] },
    });
    built.ctx.dialogue.updateThread(thread.id, { status: 'escalated', round: 2 });
    return thread.id;
  }

  describe('mock 全链路：升级 → 仲裁建议 → 人工确认 → 放行', () => {
    it('仲裁建议本身不能放行，人工确认后才解除门禁', async () => {
      const projectId = await createProject();
      const { threadId } = await escalateRequirements(projectId);

      // 升级后门禁拦批准
      const blocked = await post(`/api/projects/${projectId}/stages/requirements/approve`);
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.code).toBe('ESCALATED_UNRESOLVED');

      const listed = await get(`/api/projects/${projectId}/arbitrations`);
      expect(listed.json().items).toHaveLength(1);
      expect(listed.json().items[0].scan.triggers).toContain('rounds_exhausted');

      const arbitrated = await post(`/api/threads/${threadId}/arbitrate`);
      expect(arbitrated.statusCode).toBe(200);
      const body = arbitrated.json();
      expect(body.contract.passed).toBe(true);
      expect(body.decision.verdict).toBe('uphold_generation');
      expect(body.decision.requiresHumanConfirm).toBe(true);
      expect(body.decision.rejectedIssues.length).toBeGreaterThan(0);
      // 线程仍为 escalated：建议不自动生效（ADR D2）
      expect(body.thread.status).toBe('escalated');

      const stillBlocked = await post(`/api/projects/${projectId}/stages/requirements/approve`);
      expect(stillBlocked.statusCode).toBe(409);
      expect(stillBlocked.json().error.code).toBe('ESCALATED_UNRESOLVED');

      const confirmed = await post(`/api/threads/${threadId}/arbitration/confirm`, {
        accept: true,
        comment: '剩余为中优先级问题，接受风险',
      });
      expect(confirmed.statusCode).toBe(200);
      expect(confirmed.json().thread.status).toBe('resolved');

      const approved = await post(`/api/projects/${projectId}/stages/requirements/approve`);
      expect(approved.statusCode).toBe(200);
      expect(approved.json().stage.status).toBe('approved');
    });

    it('重复请求仲裁返回 ALREADY_ARBITRATED', async () => {
      const projectId = await createProject();
      const { threadId } = await escalateRequirements(projectId);

      expect((await post(`/api/threads/${threadId}/arbitrate`)).statusCode).toBe(200);
      const again = await post(`/api/threads/${threadId}/arbitrate`);
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('ALREADY_ARBITRATED');
    });
  });

  describe('触发检测（ADR D1）', () => {
    it('两轮批评同一问题同时标记 repeated_critique 与 unresolved_high', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);

      const scan = built.ctx.arbitration.detect(threadId);
      expect(scan.escalated).toBe(true);
      expect(scan.triggers).toEqual(
        expect.arrayContaining(['rounds_exhausted', 'repeated_critique', 'unresolved_high']),
      );
      expect(scan.critiqueRounds).toBe(2);
      expect(scan.issues).toHaveLength(2);
    });

    it('未升级的线程不能请求仲裁', async () => {
      const projectId = await createProject();
      const thread = built.ctx.dialogue.createThread({
        projectId,
        stageKey: 'design',
        type: 'review',
        subject: '普通评审',
      });

      const response = await post(`/api/threads/${thread.id}/arbitrate`);
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('THREAD_NOT_ESCALATED');
    });
  });

  describe('验收契约：结论不可机器判定时一律转人工', () => {
    it('verdict 不在枚举内 → 契约失败，不写 verdict，只写 escalate', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const stub = new StubArbitrator(() => ({ verdict: 'looks_fine', rationale: '都挺好' }));
      const service = new ArbitrationService({
        dialogue: built.ctx.dialogue,
        arbitrator: stub,
      });

      const result = await service.request(threadId);
      expect(result.decision).toBeNull();
      expect(result.contract.passed).toBe(false);
      expect(result.contract.errors.join(' ')).toContain('verdict');

      const messages = built.ctx.dialogue.listMessages(threadId);
      expect(messages.some((message) => message.kind === 'verdict')).toBe(false);
      const last = messages.at(-1);
      expect(last?.kind).toBe('escalate');
      expect(last?.payload.contractViolated).toBe(true);
      expect(built.ctx.dialogue.hasResolution(threadId)).toBe(false);
    });

    it('verdict=uphold_review 但 acceptedIssues 为空 → 契约失败', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const stub = new StubArbitrator(() => ({
        verdict: 'uphold_review',
        rationale: '评审说得对',
        confidence: 0.9,
        acceptedIssues: [],
        rejectedIssues: [],
        recommendations: [],
        requiresHumanConfirm: true,
      }));
      const service = new ArbitrationService({ dialogue: built.ctx.dialogue, arbitrator: stub });

      const result = await service.request(threadId);
      expect(result.contract.passed).toBe(false);
      expect(result.contract.errors.join(' ')).toContain('acceptedIssues');
    });

    it('partial 缺少任一清单 → 契约失败', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const stub = new StubArbitrator(() => ({
        verdict: 'partial',
        rationale: '部分成立',
        confidence: 0.5,
        acceptedIssues: ['high:FR-001'],
        rejectedIssues: [],
        recommendations: [],
        requiresHumanConfirm: true,
      }));
      const service = new ArbitrationService({ dialogue: built.ctx.dialogue, arbitrator: stub });

      const result = await service.request(threadId);
      expect(result.contract.passed).toBe(false);
      expect(result.contract.errors.join(' ')).toContain('partial');
    });

    it('仲裁 Agent 抛错 → 转人工并记录 arbitrator_failed', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const stub = new StubArbitrator(() => {
        throw new Error('模型不可用');
      });
      const service = new ArbitrationService({ dialogue: built.ctx.dialogue, arbitrator: stub });

      const result = await service.request(threadId);
      expect(result.decision).toBeNull();
      const last = built.ctx.dialogue.listMessages(threadId).at(-1);
      expect(last?.kind).toBe('escalate');
      expect(last?.payload.reason).toBe('arbitrator_failed');
    });
  });

  describe('人工复核权', () => {
    it('人工覆写仲裁建议会留下 override 记录并解除门禁', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const stub = new StubArbitrator(() => ({
        verdict: 'uphold_review',
        rationale: 'FR-001 仍然没有设计落点',
        confidence: 0.8,
        acceptedIssues: ['high:FR-001', 'medium:NFR'],
        rejectedIssues: [],
        recommendations: ['继续返修'],
        requiresHumanConfirm: true,
      }));
      const service = new ArbitrationService({ dialogue: built.ctx.dialogue, arbitrator: stub });

      const requested = await service.request(threadId);
      expect(requested.decision?.verdict).toBe('uphold_review');
      expect(requested.thread.status).toBe('escalated');
      // 仲裁读全文：证据里能看到全部消息
      expect(stub.lastRequest?.messages.length).toBe(5);

      const confirmed = service.confirm(threadId, {
        accept: false,
        verdict: '设计已覆盖 FR-001，接受剩余风险后放行',
        comment: '与设计负责人确认过',
      });
      expect(confirmed.thread.status).toBe('resolved');

      const messages = built.ctx.dialogue.listMessages(threadId);
      const humanVerdict = messages.filter(
        (message) => message.kind === 'verdict' && message.from === 'human',
      );
      expect(humanVerdict).toHaveLength(1);
      expect(humanVerdict[0]?.payload.override).toBe(true);
      expect(humanVerdict[0]?.payload.originalVerdict).toBe('uphold_review');
      expect(built.ctx.dialogue.hasResolution(threadId)).toBe(true);
    });

    it('没有仲裁建议时不能人工确认', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);

      const response = await post(`/api/threads/${threadId}/arbitration/confirm`, {
        accept: true,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('NO_ARBITRATION');
    });

    it('不采纳却不给 verdict 时返回 VERDICT_REQUIRED', async () => {
      const projectId = await createProject();
      const threadId = seedEscalatedThread(projectId);
      const service = new ArbitrationService({
        dialogue: built.ctx.dialogue,
        arbitrator: new StubArbitrator(() => ({
          verdict: 'uphold_generation',
          rationale: '可放行',
          confidence: 0.6,
          acceptedIssues: [],
          rejectedIssues: ['medium:NFR'],
          recommendations: [],
          requiresHumanConfirm: true,
        })),
      });
      await service.request(threadId);

      expect(() => service.confirm(threadId, { accept: false })).toThrowError(
        /人工裁决结论/,
      );
    });
  });
});
