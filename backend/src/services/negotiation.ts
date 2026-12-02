import type {
  ChangeRequestDraft,
  Block,
  DiagramDraft,
} from '../domain/schemas';
import type { DialogueThread, ThreadContext } from '../domain/dialogue';
import type { ArtifactDetail, ChangeRequest, Stage } from '../domain/types';
import type { StageKey } from '../domain/stages';
import type { RequirementResponder } from '../agents/requirementResponder';
import type { NegotiationResponse } from '../domain/negotiation';
import { conflict, notFound } from '../lib/errors';
import type { Database } from '../db/database';
import type {
  ChangeRepo,
  TraceRepo,
} from '../db/workflowRepo';
import type { ArtifactRepo } from '../db/artifactRepo';
import type { StageRepo } from '../db/projectStageRepo';
import type { DialogueRepo } from '../db/dialogueRepo';
import type { DialogueWindow } from './dialogueWindow';
import type { ImpactAnalyzer } from './impactAnalyzer';

export interface NegotiationDeps {
  db: Database;
  stages: StageRepo;
  artifacts: ArtifactRepo;
  changes: ChangeRepo;
  traces: TraceRepo;
  dialogue: DialogueRepo;
  dialogueWindow: DialogueWindow;
  impactAnalyzer: ImpactAnalyzer;
  responder: RequirementResponder;
}

export interface OpenedNegotiation {
  thread: DialogueThread;
  change: ChangeRequest;
  /** true 表示该变更请求已存在（同一阶段重复运行时不会重复开线程） */
  duplicated: boolean;
}

export interface ConfirmInput {
  accept: boolean;
  comment?: string;
}

export interface ConfirmResult {
  change: ChangeRequest;
  thread: DialogueThread;
  artifact: ArtifactDetail | null;
  staleStages: Stage[];
}

function short(text: string, limit = 40): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

/**
 * 协商编排：下游提出变更 → 上游应答 → 人工确认 → 上游升版并标记下游 stale。
 * Agent 之间不直接调用，所有消息由本服务（代表编排器）落库后投递。
 * 设计见 docs/architecture/agent-collaboration.md 第 5 节。
 */
export class NegotiationService {
  constructor(private readonly deps: NegotiationDeps) {}

  /** 下游阶段运行结束后，把输出里的 changeRequests 转成协商线程 */
  openFromStageOutput(input: {
    projectId: string;
    originStage: StageKey;
    targetStage: StageKey;
    drafts: ChangeRequestDraft[];
    runId?: string;
  }): OpenedNegotiation[] {
    const opened: OpenedNegotiation[] = [];

    for (const draft of input.drafts) {
      const existing = this.deps.changes.findOpenByOrigin(
        input.projectId,
        input.originStage,
        draft.description,
      );
      if (existing) {
        const thread = existing.threadId ? this.deps.dialogue.getThread(existing.threadId) : null;
        if (thread) {
          opened.push({ thread, change: existing, duplicated: true });
          continue;
        }
      }

      // 同一个缺口已经有人拍过板（采纳/拒绝）时不再重开：自动作业重跑阶段时
      // 会把同样的变更请求再提一次，不去重就永远卡在"协商未闭环"。
      const settled = this.deps.changes.findLatestByOrigin(
        input.projectId,
        input.originStage,
        draft.description,
      );
      if (settled && (settled.status === 'applied' || settled.status === 'rejected')) {
        const thread = settled.threadId ? this.deps.dialogue.getThread(settled.threadId) : null;
        if (thread) {
          opened.push({ thread, change: settled, duplicated: true });
          continue;
        }
      }

      const impact = this.deps.impactAnalyzer.analyze(
        this.deps.traces.listByProject(input.projectId),
        draft.description,
        draft.suggestedScope,
      );

      const thread = this.deps.dialogue.createThread({
        projectId: input.projectId,
        stageKey: input.originStage,
        targetStage: input.targetStage,
        type: 'negotiation',
        subject: `变更请求：${short(draft.description)}`,
        maxRounds: 2,
      });
      const change = this.deps.changes.create({
        projectId: input.projectId,
        description: draft.description,
        ...(draft.reason ? { reason: draft.reason } : {}),
        impact,
        source: 'agent',
        originStage: input.originStage,
        threadId: thread.id,
        status: 'proposed',
      });

      this.deps.dialogue.appendMessage({
        projectId: input.projectId,
        threadId: thread.id,
        stageKey: input.originStage,
        from: input.originStage,
        to: input.targetStage,
        kind: 'proposal',
        round: 1,
        content: `提出变更请求：${draft.description}`,
        payload: {
          changeRequestId: change.id,
          reason: draft.reason ?? null,
          suggestedScope: draft.suggestedScope,
          impact,
        },
        ...(input.runId ? { runId: input.runId } : {}),
      });
      this.deps.dialogue.updateThread(thread.id, { round: 1 });

      opened.push({ thread, change, duplicated: false });
    }

    return opened;
  }

  /** 上游 Agent 应答：产出补充草案，写入 change_requests.response_json，不落版 */
  async respond(
    threadId: string,
    options: { responder?: RequirementResponder } = {},
  ): Promise<{ thread: DialogueThread; change: ChangeRequest; response: NegotiationResponse }> {
    const thread = this.deps.dialogue.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);
    if (thread.type !== 'negotiation') {
      throw conflict('NOT_NEGOTIATION', '该线程不是协商线程，不能应答');
    }
    if (thread.status === 'resolved' || thread.status === 'aborted') {
      throw conflict('THREAD_CLOSED', `线程已结束（${thread.status}），不能再应答`);
    }

    const change = this.deps.changes.findByThread(threadId);
    if (!change) throw notFound('协商对应的变更请求不存在');
    if (change.status === 'applied') {
      throw conflict('ALREADY_APPLIED', '该变更已落版，不能重复应答');
    }

    const targetStage = (thread.targetStage ?? 'requirements') as StageKey;
    const artifact = this.deps.artifacts
      .listByStage(thread.projectId, targetStage)
      .find((item) => item.currentVersion);
    if (!artifact || !artifact.currentVersion) {
      throw conflict('UPSTREAM_EMPTY', '被请求补充的阶段还没有可编辑的产物');
    }

    const context: ThreadContext = this.deps.dialogueWindow.buildContext(threadId);
    const responder = options.responder ?? this.deps.responder;

    let response: NegotiationResponse;
    try {
      response = await responder.respond({
        changeRequest: {
          id: change.id,
          description: change.description,
          ...(change.reason ? { reason: change.reason } : {}),
          suggestedScope: Array.isArray(change.impact?.seeds) ? change.impact.seeds : [],
        },
        originStage: thread.stageKey,
        requirements: {
          artifactKey: artifact.key,
          title: artifact.title,
          version: artifact.currentVersion.version,
          markdown: artifact.currentVersion.markdown,
          requirementIds: artifact.currentVersion.blocks
            .filter((block): block is Extract<Block, { type: 'requirement' }> =>
              block.type === 'requirement',
            )
            .map((block) => block.reqId),
        },
        context,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.dialogue.appendMessage({
        projectId: thread.projectId,
        threadId,
        stageKey: thread.stageKey,
        from: 'orchestrator',
        to: 'arbitrator',
        kind: 'escalate',
        round: thread.round + 1,
        content: `需求协商应答失败，升级人工处理：${message}`,
        payload: { reason: 'responder_failed', changeRequestId: change.id, error: message },
      });
      this.deps.dialogue.updateThread(threadId, { status: 'escalated' });
      throw conflict('RESPONDER_FAILED', '需求协商应答失败，已升级人工处理', { error: message });
    }

    const updated = this.deps.changes.setResponse(change.id, response) as ChangeRequest;

    this.deps.dialogue.appendMessage({
      projectId: thread.projectId,
      threadId,
      stageKey: thread.stageKey,
      from: targetStage,
      to: thread.stageKey,
      kind: response.decision === 'clarify' ? 'critique' : 'proposal',
      round: thread.round,
      content: `${response.decision === 'clarify' ? '暂不能补充' : '给出补充草案'}：${response.summary}`,
      payload: {
        changeRequestId: change.id,
        decision: response.decision,
        operations: response.operations,
        openQuestions: response.openQuestions,
        responder: responder.name,
      },
    });
    this.deps.dialogue.updateThread(threadId, { status: 'open' });

    return {
      thread: this.deps.dialogue.getThread(threadId) as DialogueThread,
      change: updated,
      response,
    };
  }

  /** 人工确认：采纳才升版（ADR C2），拒绝则关闭协商 */
  confirm(changeRequestId: string, input: ConfirmInput): ConfirmResult {
    const change = this.deps.changes.get(changeRequestId);
    if (!change) throw notFound('变更请求不存在');
    if (change.source !== 'agent' || !change.threadId) {
      throw conflict('NOT_NEGOTIATION', '该变更请求不是协商产生的，请使用 apply 接口');
    }
    if (change.status === 'applied' || change.status === 'rejected') {
      throw conflict('ALREADY_CLOSED', `变更请求已结束（${change.status}）`);
    }

    const thread = this.deps.dialogue.getThread(change.threadId);
    if (!thread) throw notFound('协商线程不存在');
    const targetStage = (thread.targetStage ?? 'requirements') as StageKey;

    if (!input.accept) {
      this.deps.changes.setStatus(changeRequestId, 'rejected');
      this.deps.dialogue.appendMessage({
        projectId: change.projectId,
        threadId: thread.id,
        stageKey: thread.stageKey,
        from: 'human',
        to: targetStage,
        kind: 'reject',
        round: thread.round,
        content: `人工拒绝该变更请求：${input.comment ?? '不采纳该补充建议'}`,
        payload: { changeRequestId },
      });
      this.deps.dialogue.updateThread(thread.id, { status: 'aborted' });
      return {
        change: this.deps.changes.get(changeRequestId) as ChangeRequest,
        thread: this.deps.dialogue.getThread(thread.id) as DialogueThread,
        artifact: null,
        staleStages: [],
      };
    }

    const response = change.response;
    if (!response || response.decision === 'clarify' || response.operations.length === 0) {
      throw conflict('NO_RESPONSE', '需求 Agent 还没有给出可落版的补充草案，请先应答', {
        status: change.status,
      });
    }

    const artifact = this.deps.artifacts
      .listByStage(change.projectId, targetStage)
      .find((item) => item.key === response.artifactKey && item.currentVersion);
    if (!artifact || !artifact.currentVersion) {
      throw conflict('ARTIFACT_NOT_FOUND', `被请求补充的产物不存在：${response.artifactKey}`);
    }

    const blocks = this.applyOperations(artifact.currentVersion.blocks, response);
    const diagrams: DiagramDraft[] = artifact.currentVersion.diagrams;

    const saved: ArtifactDetail[] = [];
    let staleStages: Stage[] = [];
    this.deps.db.transaction(() => {
      saved.push(
        this.deps.artifacts.saveDraft(
          change.projectId,
          targetStage,
          {
            key: artifact.key,
            type: artifact.type,
            title: artifact.title,
            blocks,
            sourceRefs: [],
          },
          diagrams,
          `需求协商补充（${short(change.description, 24)}）`,
        ),
      );
      this.deps.changes.markApplied(changeRequestId);
      // 需求被改写：本阶段需重新批准，下游全部标 stale（ADR E2，不自动重跑）
      this.deps.stages.updateStatus(change.projectId, targetStage, 'awaiting_approval');
      staleStages = this.deps.stages.markDownstreamStale(change.projectId, targetStage);
    });
    const updatedArtifact = saved[0] ?? null;

    // 消息写入自带事务，放在业务事务之外，避免嵌套 BEGIN
    const version = updatedArtifact?.currentVersion?.version ?? 0;
    this.deps.dialogue.appendMessage({
      projectId: change.projectId,
      threadId: thread.id,
      stageKey: thread.stageKey,
      from: 'human',
      to: targetStage,
      kind: 'directive',
      round: thread.round,
      content: `人工确认采纳协商结论，要求升级需求产物到 v${version}`,
      payload: { changeRequestId, artifactVersion: version },
    });
    this.deps.dialogue.appendMessage({
      projectId: change.projectId,
      threadId: thread.id,
      stageKey: thread.stageKey,
      from: targetStage,
      to: thread.stageKey,
      kind: 'revision',
      round: thread.round + 1,
      content: `需求已按协商结论升版 v${version}（新增 ${response.operations.length} 处），请下游重新对齐。`,
      payload: { changeRequestId, artifactVersion: version },
    });
    this.deps.dialogue.updateThread(thread.id, { status: 'resolved', round: thread.round + 1 });

    return {
      change: this.deps.changes.get(changeRequestId) as ChangeRequest,
      thread: this.deps.dialogue.getThread(thread.id) as DialogueThread,
      artifact: updatedArtifact,
      staleStages,
    };
  }

  /** 升级仲裁的线程必须人工裁决后才能继续（F5 会在此之上加仲裁 Agent 的建议） */
  resolveThread(threadId: string, input: { verdict: string; comment?: string }): DialogueThread {
    const thread = this.deps.dialogue.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);
    if (thread.status !== 'escalated') {
      throw conflict('THREAD_NOT_ESCALATED', '只有升级仲裁的线程需要裁决', {
        status: thread.status,
      });
    }
    const verdict = input.verdict.trim();
    if (!verdict) throw conflict('VERDICT_REQUIRED', '请填写裁决结论');

    this.deps.dialogue.appendMessage({
      projectId: thread.projectId,
      threadId,
      stageKey: thread.stageKey,
      from: 'human',
      to: thread.stageKey,
      kind: 'verdict',
      round: thread.round,
      content: `人工裁决：${verdict}${input.comment ? `（${input.comment}）` : ''}`,
      payload: { verdict, ...(input.comment ? { comment: input.comment } : {}) },
    });
    return this.deps.dialogue.updateThread(threadId, { status: 'resolved' }) as DialogueThread;
  }

  /** 把补充动作应用到已有块上：只增量改，不动人工块内容 */
  private applyOperations(current: Block[], response: NegotiationResponse): Block[] {
    const blocks = current.map((block) => ({ ...block } as Block));
    for (const operation of response.operations) {
      const index = blocks.findIndex(
        (block) => block.type === 'requirement' && block.reqId === operation.reqId,
      );

      if (operation.op === 'add_requirement') {
        if (index >= 0) continue; // 幂等：同 ID 已存在就不重复加
        blocks.push({
          id: `neg-${operation.reqId}`,
          type: 'requirement',
          reqId: operation.reqId,
          text: operation.text,
          priority: operation.priority,
        });
        continue;
      }

      if (index < 0) continue;
      const existing = blocks[index];
      if (!existing || existing.type !== 'requirement') continue;
      blocks[index] = {
        ...existing,
        ...(operation.text ? { text: operation.text } : {}),
        ...(operation.priority ? { priority: operation.priority } : {}),
      };
    }
    return blocks;
  }
}
