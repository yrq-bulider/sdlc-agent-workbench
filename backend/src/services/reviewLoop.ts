import type { AgentKey, DialogueThread, MessageKind, ThreadContext } from '../domain/dialogue';
import type { StageOutput } from '../domain/schemas';
import type { StageKey } from '../domain/stages';
import type { ReviewIssueInput, StageInputUpstream } from '../domain/types';
import type { DialogueRepo } from '../db/dialogueRepo';
import type { SemanticReviewer } from '../agents/reviewerAgent';
import type { DialogueWindow } from './dialogueWindow';

export type ReviewMode = 'record' | 'full';

/** 一轮生成的结果（首轮由编排器生成，返修轮由 revise 回调生成） */
export interface ReviewRound {
  runId: string;
  round: number;
  summary: string;
  artifactKeys: string[];
  issues: ReviewIssueInput[];
}

export interface ReviewReviseInput {
  round: number;
  /** 只含 high + medium（ADR B2） */
  critique: ReviewIssueInput[];
  context: ThreadContext;
}

/** 语义评审所需材料（首轮产物；返修后由下一轮 ReviewRound 携带） */
export interface ReviewMaterials {
  output: StageOutput;
  upstream: StageInputUpstream[];
}

export interface ReviewLoopInput {
  mode: ReviewMode;
  projectId: string;
  stageKey: StageKey;
  subject: string;
  maxRounds: number;
  initial: ReviewRound;
  materials: ReviewMaterials;
  /** full 模式必传；record 模式不返修 */
  revise?: (input: ReviewReviseInput) => Promise<ReviewRound & { materials: ReviewMaterials }>;
  /** 评审结论变化时同步 reviews 表（扁平视图） */
  persistIssues?: (issues: ReviewIssueInput[], runId: string) => void;
}

export interface ReviewLoopResult {
  threadId: string;
  status: 'resolved' | 'escalated' | 'open';
  rounds: number;
  accepted: boolean;
  issues: ReviewIssueInput[];
}

function dedupe(issues: ReviewIssueInput[]): ReviewIssueInput[] {
  const map = new Map<string, ReviewIssueInput>();
  for (const issue of issues) {
    map.set(`${issue.severity}:${issue.location}:${issue.message}`, issue);
  }
  return [...map.values()];
}

function countBySeverity(issues: ReviewIssueInput[]): { high: number; medium: number } {
  return {
    high: issues.filter((issue) => issue.severity === 'high').length,
    medium: issues.filter((issue) => issue.severity === 'medium').length,
  };
}

/**
 * 评审回环：proposal → critique → revision → … → accept / escalate。
 * 设计见 docs/architecture/agent-collaboration.md 第 4 节。
 * - Agent 之间不直接调用：消息经本服务（代表编排器）落库后投递。
 * - record 模式只记录确定性评审结论，不返修、不调用语义评审。
 * - full 模式在无 high 问题时调用语义评审；有问题返修；轮次用尽升级仲裁。
 */
export class ReviewLoop {
  constructor(
    private readonly deps: {
      dialogue: DialogueRepo;
      window: DialogueWindow;
      reviewer: SemanticReviewer;
    },
  ) {}

  async execute(input: ReviewLoopInput): Promise<ReviewLoopResult> {
    const thread = this.deps.dialogue.createThread({
      projectId: input.projectId,
      stageKey: input.stageKey,
      type: 'review',
      subject: input.subject,
      maxRounds: input.maxRounds,
    });

    const agent = input.stageKey;
    let current = input.initial;
    let materials = input.materials;

    await this.append(thread, {
      from: agent,
      to: 'reviewer',
      kind: 'proposal',
      round: 1,
      content: `提交《${input.subject}》待评审：${input.initial.summary}`,
      payload: {
        runId: input.initial.runId,
        artifactKeys: input.initial.artifactKeys,
      },
      runId: input.initial.runId,
    });
    this.deps.dialogue.updateThread(thread.id, { round: 1 });

    for (let round = 1; ; round += 1) {
      let issues = dedupe(current.issues);
      let source: 'deterministic' | 'llm' = 'deterministic';
      const hasHigh = issues.some((issue) => issue.severity === 'high');

      // B1：确定性规则有 high 问题时不调语义评审，省钱且避免误导
      if (input.mode === 'full' && input.revise && !hasHigh) {
        const context = this.deps.window.buildContext(thread.id);
        const semantic = await this.safeReview(materials, input.stageKey, round, context);
        if (semantic.length > 0) {
          source = 'llm';
          issues = dedupe([...issues, ...semantic]);
          input.persistIssues?.(issues, current.runId);
        }
      }

      const actionable = issues.filter((issue) => issue.severity !== 'low');

      if (actionable.length === 0) {
        await this.append(thread, {
          from: 'reviewer',
          to: agent,
          kind: 'accept',
          round,
          content:
            round === 1
              ? '评审通过：未发现高/中优先级问题。'
              : `第 ${round} 轮复审通过：上一轮问题已处理。`,
          payload: { rounds: round, runId: current.runId, source },
          runId: current.runId,
        });
        this.deps.dialogue.updateThread(thread.id, { status: 'resolved', round });
        return { threadId: thread.id, status: 'resolved', rounds: round, accepted: true, issues };
      }

      const severity = countBySeverity(actionable);
      await this.append(thread, {
        from: 'reviewer',
        to: agent,
        kind: 'critique',
        round,
        content: `第 ${round} 轮评审发现 ${actionable.length} 个待处理问题（high ${severity.high} / medium ${severity.medium}）。`,
        payload: { issues: actionable, source, round },
        runId: current.runId,
      });

      if (input.mode === 'record' || !input.revise) {
        this.deps.dialogue.updateThread(thread.id, { round });
        return { threadId: thread.id, status: 'open', rounds: round, accepted: false, issues };
      }

      if (round >= input.maxRounds) {
        await this.append(thread, {
          from: 'orchestrator',
          to: 'arbitrator',
          kind: 'escalate',
          round,
          content: `已用尽 ${input.maxRounds} 轮返修，升级仲裁或转人工处理。`,
          payload: { reason: 'rounds_exhausted', issues: actionable },
        });
        this.deps.dialogue.updateThread(thread.id, { status: 'escalated', round });
        return { threadId: thread.id, status: 'escalated', rounds: round, accepted: false, issues };
      }

      let revised: ReviewRound & { materials: ReviewMaterials };
      try {
        revised = await input.revise({
          round: round + 1,
          critique: actionable,
          context: this.deps.window.buildContext(thread.id),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.append(thread, {
          from: 'orchestrator',
          to: 'arbitrator',
          kind: 'escalate',
          round,
          content: `第 ${round + 1} 轮返修失败，升级人工处理：${message}`,
          payload: { reason: 'revision_failed', error: message },
        });
        this.deps.dialogue.updateThread(thread.id, { status: 'escalated', round });
        return { threadId: thread.id, status: 'escalated', rounds: round, accepted: false, issues };
      }

      await this.append(thread, {
        from: agent,
        to: 'reviewer',
        kind: 'revision',
        round: revised.round,
        content: `第 ${revised.round} 轮修订：${revised.summary}`,
        payload: {
          runId: revised.runId,
          artifactKeys: revised.artifactKeys,
          addressed: actionable.map((issue) => issue.location),
        },
        runId: revised.runId,
      });
      this.deps.dialogue.updateThread(thread.id, { round: revised.round });
      current = revised;
      materials = revised.materials;
    }
  }

  private async append(
    thread: DialogueThread,
    message: {
      from: AgentKey;
      to: AgentKey;
      kind: MessageKind;
      content: string;
      round: number;
      payload?: Record<string, unknown>;
      runId?: string | null;
    },
  ): Promise<void> {
    await this.deps.window.append({
      projectId: thread.projectId,
      threadId: thread.id,
      stageKey: thread.stageKey,
      ...message,
    });
  }

  /** 评审模型不可用时降级为"无额外问题"，不阻塞主流程 */
  private async safeReview(
    materials: ReviewMaterials,
    stageKey: StageKey,
    round: number,
    context: ThreadContext,
  ): Promise<ReviewIssueInput[]> {
    try {
      return await this.deps.reviewer.review({
        stageKey,
        output: materials.output,
        upstream: materials.upstream,
        round,
        context,
      });
    } catch (error) {
      console.warn('[review-loop] 语义评审失败，本轮按无额外问题处理：', error);
      return [];
    }
  }
}
