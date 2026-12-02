import type { AgentMessage, DialogueThread } from '../domain/dialogue';
import type {
  ArbitrationContract,
  ArbitrationDecision,
  ArbitrationTrigger,
} from '../domain/arbitration';
import {
  ARBITRATION_VERDICTS,
  TRIGGER_LABELS,
  VERDICT_LABELS,
  checkArbitrationContract,
  issueKey,
} from '../domain/arbitration';
import type { ReviewIssueInput } from '../domain/types';
import type { DialogueRepo } from '../db/dialogueRepo';
import type { Arbitrator } from '../agents/arbitrator';
import { conflict, notFound } from '../lib/errors';

export interface TriggerScan {
  escalated: boolean;
  triggers: ArbitrationTrigger[];
  issues: ReviewIssueInput[];
  escalationReason: string | null;
  critiqueRounds: number;
  messageCount: number;
}

export interface ArbitrationResult {
  thread: DialogueThread;
  scan: TriggerScan;
  decision: ArbitrationDecision | null;
  contract: ArbitrationContract;
  arbitrator: string;
}

export interface ArbitrationConfirmInput {
  accept: boolean;
  comment?: string;
  /** accept=false 时必填：人工覆写的裁决结论 */
  verdict?: string;
}

/** 从消息 payload 里安全读取问题条目（payload 是 unknown，不能直接信任） */
function readIssues(value: unknown): ReviewIssueInput[] {
  if (!Array.isArray(value)) return [];
  const issues: ReviewIssueInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const severity = record.severity;
    if (severity !== 'high' && severity !== 'medium' && severity !== 'low') continue;
    if (typeof record.location !== 'string' || typeof record.message !== 'string') continue;
    issues.push({
      severity,
      location: record.location,
      message: record.message,
      suggestion: typeof record.suggestion === 'string' ? record.suggestion : '',
      ...(Array.isArray(record.evidence)
        ? { evidence: record.evidence.filter((entry): entry is string => typeof entry === 'string') }
        : {}),
    });
  }
  return issues;
}

function dedupeIssues(issues: ReviewIssueInput[]): ReviewIssueInput[] {
  const map = new Map<string, ReviewIssueInput>();
  for (const issue of issues) {
    map.set(`${issueKey(issue)}:${issue.message}`, issue);
  }
  return [...map.values()];
}

function isVerdict(value: unknown): value is keyof typeof VERDICT_LABELS {
  return typeof value === 'string' && (ARBITRATION_VERDICTS as readonly string[]).includes(value);
}

/**
 * 仲裁编排（F5）。
 * - 触发检测按 ADR D1 归类（轮次用尽 / 连续批评同一问题 / 高优先级未解决 / Agent 故障）。
 * - 仲裁读线程**全文**：这是 10 条窗口机制的唯一例外，否则裁决时看不到完整证据链。
 * - 裁决写入 verdict 消息，但线程仍保持 escalated —— 人工确认后才 resolved（ADR D2）。
 * - 验收契约失败时写 escalate 消息并转人工，绝不把"模型说不清"当成通过。
 */
export class ArbitrationService {
  constructor(
    private readonly deps: {
      dialogue: DialogueRepo;
      arbitrator: Arbitrator;
    },
  ) {}

  detect(threadId: string): TriggerScan & { thread: DialogueThread } {
    const thread = this.deps.dialogue.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);

    const messages = this.deps.dialogue.listMessages(threadId);
    const escalate = this.deps.dialogue.lastMessage(threadId, { kind: 'escalate' });
    const escalationReason =
      escalate && typeof escalate.payload.reason === 'string' ? escalate.payload.reason : null;

    const critiques = messages.filter((message) => message.kind === 'critique');
    const seen = new Map<string, { count: number; severity: string }>();
    for (const critique of critiques) {
      for (const issue of readIssues(critique.payload.issues)) {
        const key = issueKey(issue);
        const entry = seen.get(key);
        if (entry) entry.count += 1;
        else seen.set(key, { count: 1, severity: issue.severity });
      }
    }

    const triggers = new Set<ArbitrationTrigger>();
    if (escalate) {
      if (escalationReason === 'rounds_exhausted') triggers.add('rounds_exhausted');
      else if (
        escalationReason === 'revision_failed' ||
        escalationReason === 'responder_failed'
      ) {
        triggers.add('agent_failure');
      } else {
        triggers.add('manual');
      }
    }
    if (critiques.length >= 2) {
      const repeated = [...seen.values()].filter((entry) => entry.count >= 2);
      if (repeated.length > 0) triggers.add('repeated_critique');
      if (repeated.some((entry) => entry.severity === 'high')) triggers.add('unresolved_high');
    }
    if (thread.status === 'escalated' && triggers.size === 0) triggers.add('manual');

    const lastCritique = [...critiques].reverse()[0];
    const issues = dedupeIssues([
      ...(lastCritique ? readIssues(lastCritique.payload.issues) : []),
      ...(escalate ? readIssues(escalate.payload.issues) : []),
    ]);

    return {
      thread,
      escalated: thread.status === 'escalated' || Boolean(escalate),
      triggers: [...triggers],
      issues,
      escalationReason,
      critiqueRounds: critiques.length,
      messageCount: messages.length,
    };
  }

  /** 请求仲裁 Agent 出建议：只写消息，不改线程状态，不动产物 */
  async request(threadId: string): Promise<ArbitrationResult> {
    const scan = this.detect(threadId);
    const thread = scan.thread;

    if (thread.status === 'resolved' || thread.status === 'aborted') {
      throw conflict('THREAD_CLOSED', `线程已结束（${thread.status}），不能再次仲裁`);
    }
    if (!scan.escalated) {
      throw conflict('THREAD_NOT_ESCALATED', '只有已升级的线程才能请求仲裁', {
        status: thread.status,
      });
    }
    if (this.deps.dialogue.hasResolution(threadId)) {
      throw conflict('ALREADY_RESOLVED', '该线程已有裁决记录，无需再次仲裁');
    }

    const escalate = this.deps.dialogue.lastMessage(threadId, { kind: 'escalate' });
    const escalateSeq = escalate?.seq ?? 0;
    const existing = this.deps.dialogue.lastMessage(threadId, {
      kind: 'verdict',
      from: 'arbitrator',
    });
    if (existing && existing.seq > escalateSeq) {
      throw conflict('ALREADY_ARBITRATED', '已存在仲裁建议，请人工确认或覆写', {
        verdict: existing.payload.verdict ?? null,
      });
    }

    // 仲裁读全文，不裁剪窗口
    const messages = this.deps.dialogue.listMessages(threadId);

    let raw: unknown;
    try {
      raw = await this.deps.arbitrator.arbitrate({
        thread,
        triggers: scan.triggers,
        issues: scan.issues,
        messages,
        escalationReason: scan.escalationReason,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.dialogue.appendMessage({
        projectId: thread.projectId,
        threadId,
        stageKey: thread.stageKey,
        from: 'arbitrator',
        to: 'human',
        kind: 'escalate',
        round: thread.round,
        content: `仲裁 Agent 调用失败，转人工裁决：${message}`,
        payload: { reason: 'arbitrator_failed', error: message },
      });
      return {
        thread: this.deps.dialogue.getThread(threadId) as DialogueThread,
        scan,
        decision: null,
        contract: { passed: false, errors: [message] },
        arbitrator: this.deps.arbitrator.name,
      };
    }

    const { contract, decision } = checkArbitrationContract(raw);
    if (!decision) {
      this.deps.dialogue.appendMessage({
        projectId: thread.projectId,
        threadId,
        stageKey: thread.stageKey,
        from: 'arbitrator',
        to: 'human',
        kind: 'escalate',
        round: thread.round,
        content: `仲裁输出不符合验收契约（${contract.errors[0] ?? '未知原因'}），已转人工处理。`,
        payload: {
          reason: 'contract_violated',
          contractViolated: true,
          errors: contract.errors,
          arbitrator: this.deps.arbitrator.name,
        },
      });
      return {
        thread: this.deps.dialogue.getThread(threadId) as DialogueThread,
        scan,
        decision: null,
        contract,
        arbitrator: this.deps.arbitrator.name,
      };
    }

    const percent = Math.round(decision.confidence * 100);
    this.deps.dialogue.appendMessage({
      projectId: thread.projectId,
      threadId,
      stageKey: thread.stageKey,
      from: 'arbitrator',
      to: 'human',
      kind: 'verdict',
      round: thread.round,
      content: `仲裁建议：${VERDICT_LABELS[decision.verdict]}（置信度 ${percent}%）— ${decision.rationale}`,
      payload: {
        ...decision,
        triggers: scan.triggers,
        escalationReason: scan.escalationReason,
        issues: scan.issues.map((issue) => issueKey(issue)),
        evidence: {
          messages: scan.messageCount,
          critiques: scan.critiqueRounds,
          readFullThread: true,
        },
        arbitrator: this.deps.arbitrator.name,
      },
    });

    return {
      thread: this.deps.dialogue.getThread(threadId) as DialogueThread,
      scan,
      decision,
      contract,
      arbitrator: this.deps.arbitrator.name,
    };
  }

  /**
   * 人工确认仲裁建议（ADR D2）。
   * accept=true  → 写 human accept，采纳建议；
   * accept=false → 必须给 verdict，写 human verdict 覆写建议。
   * 只有这两条路径能让 escalated 线程变成 resolved。
   */
  confirm(
    threadId: string,
    input: ArbitrationConfirmInput,
  ): { thread: DialogueThread; decision: ArbitrationDecision | null } {
    const thread = this.deps.dialogue.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);
    if (thread.status !== 'escalated') {
      throw conflict('THREAD_NOT_ESCALATED', `线程当前状态为 ${thread.status}，无需裁决`);
    }

    const escalate = this.deps.dialogue.lastMessage(threadId, { kind: 'escalate' });
    const arbitration = this.deps.dialogue.lastMessage(threadId, {
      kind: 'verdict',
      from: 'arbitrator',
    });
    if (!arbitration || arbitration.seq < (escalate?.seq ?? 0)) {
      throw conflict('NO_ARBITRATION', '请先请求仲裁 Agent 给出裁决建议，再进行人工确认');
    }

    const payload = arbitration.payload as Record<string, unknown>;
    const suggested = isVerdict(payload.verdict) ? payload.verdict : null;
    const label = suggested ? VERDICT_LABELS[suggested] : '未给出裁决取值';

    if (input.accept) {
      this.deps.dialogue.appendMessage({
        projectId: thread.projectId,
        threadId,
        stageKey: thread.stageKey,
        from: 'human',
        to: thread.stageKey,
        kind: 'accept',
        round: thread.round,
        content: `人工采纳仲裁建议：${label}${input.comment ? `（${input.comment}）` : ''}`,
        payload: {
          verdict: suggested,
          arbitrationMessageId: arbitration.id,
          ...(input.comment ? { comment: input.comment } : {}),
        },
      });
      return {
        thread: this.deps.dialogue.updateThread(threadId, { status: 'resolved' }) as DialogueThread,
        decision: suggested ? (payload as unknown as ArbitrationDecision) : null,
      };
    }

    const verdict = (input.verdict ?? '').trim();
    if (!verdict) {
      throw conflict('VERDICT_REQUIRED', '不采纳仲裁建议时，必须给出人工裁决结论');
    }

    this.deps.dialogue.appendMessage({
      projectId: thread.projectId,
      threadId,
      stageKey: thread.stageKey,
      from: 'human',
      to: thread.stageKey,
      kind: 'verdict',
      round: thread.round,
      content: `人工覆写仲裁建议：${verdict}（原建议：${label}）${
        input.comment ? `（${input.comment}）` : ''
      }`,
      payload: {
        verdict,
        override: true,
        originalVerdict: suggested,
        arbitrationMessageId: arbitration.id,
        ...(input.comment ? { comment: input.comment } : {}),
      },
    });

    return {
      thread: this.deps.dialogue.updateThread(threadId, { status: 'resolved' }) as DialogueThread,
      decision: suggested ? (payload as unknown as ArbitrationDecision) : null,
    };
  }

  /** 供前端/只读接口：触发扫描 + 最近一次仲裁建议原文 */
  inspect(threadId: string): {
    scan: Omit<TriggerScan, 'thread'>;
    arbitration: AgentMessage | null;
    resolved: boolean;
  } {
    const scan = this.detect(threadId);
    const arbitration = this.deps.dialogue.lastMessage(threadId, {
      kind: 'verdict',
      from: 'arbitrator',
    });
    const { thread: _thread, ...rest } = scan;
    return {
      scan: rest,
      arbitration,
      resolved: this.deps.dialogue.hasResolution(threadId),
    };
  }
}
