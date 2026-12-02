import type { CompletionPlan, PlanAction } from './anchoring';
import type { StageKey } from './stages';
import type { StageDetail } from './types';

/** 作业状态机：queued → running →（paused | blocked）→ running … → done / cancelled / failed */
export type AutopilotJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'blocked'
  | 'failed'
  | 'done'
  | 'cancelled';

export type AutopilotStepStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'waiting_human';

/** 步骤动作：反推补齐 / 正向推进 */
export type AutopilotStepAction = 'infer' | 'forward';

/** 遇阻策略：blocking 问题出现时怎么办（ADR Q3） */
export type OnBlocking = 'pause' | 'assume' | 'skip';

export const TERMINAL_JOB_STATUSES: readonly AutopilotJobStatus[] = ['done', 'failed', 'cancelled'];

export function isTerminal(status: AutopilotJobStatus): boolean {
  return TERMINAL_JOB_STATUSES.includes(status);
}

export interface PlannedStep {
  seq: number;
  stageKey: StageKey;
  action: AutopilotStepAction;
  /** 计划里标注的方向，便于前端/日志解释"为什么这步是反推" */
  direction: string;
  reason: string;
}

export interface PlanToStepsResult {
  steps: PlannedStep[];
  /** 被计划直接判定为 blocked 的阶段（正常顺序执行后不该出现，出现即说明计划与状态不一致） */
  skippedBlocked: Array<{ stageKey: StageKey; reason: string }>;
  /** 已批准可复用、不需要执行的阶段 */
  reused: StageKey[];
}

function toStepAction(action: PlanAction): AutopilotStepAction | null {
  if (action === 'infer') return 'infer';
  if (action === 'run') return 'forward';
  return null;
}

/**
 * 计划 → 步骤序列（F8）。
 *
 * 纯函数：不写库。步骤只包含真正要执行的动作，
 * `reuse` 直接跳过（已批准阶段天然幂等），`blocked` 单独记下来供上层解释。
 */
export function planToSteps(plan: CompletionPlan): PlanToStepsResult {
  const steps: PlannedStep[] = [];
  const skippedBlocked: PlanToStepsResult['skippedBlocked'] = [];
  const reused: StageKey[] = [];
  let seq = 0;

  for (const stage of plan.stages) {
    if (stage.action === 'reuse') {
      reused.push(stage.stageKey);
      continue;
    }
    if (stage.action === 'blocked') {
      skippedBlocked.push({ stageKey: stage.stageKey, reason: stage.reason });
      continue;
    }

    const action = toStepAction(stage.action);
    if (!action) continue;

    seq += 1;
    steps.push({
      seq,
      stageKey: stage.stageKey,
      action,
      direction: stage.direction,
      reason: stage.reason,
    });
  }

  return { steps, skippedBlocked, reused };
}

/** 自动批准被哪些门禁挡住 —— 决定"作业该暂停还是该终止" */
export type AutoApproveVerdict =
  | { autoApprovable: true }
  | { autoApprovable: false; needsHuman: boolean; reason: string };

/**
 * 是否可以让作业自己按下"批准"。
 *
 * 这里只做"能不能自动过"的判断，不做门禁本身 —— 真正的门禁在 Orchestrator，
 * 作业层用它的错误码做分类，避免两套规则打架（DRY）。
 */
export function classifyApproveError(code: string): AutoApproveVerdict {
  switch (code) {
    case 'INFERRED_NEEDS_CONFIRM':
      // 反推内容必须人工认账，作业只能停在"待确认"
      return {
        autoApprovable: false,
        needsHuman: true,
        reason: '反推产物待人工确认',
      };
    case 'BLOCKING_QUESTIONS':
      return {
        autoApprovable: false,
        needsHuman: false,
        reason: '存在未回答的阻塞问题',
      };
    case 'UNRESOLVED_REVIEW_ISSUES':
      return {
        autoApprovable: false,
        needsHuman: true,
        reason: '存在未解决的高优先级评审问题',
      };
    case 'PENDING_NEGOTIATION':
      return {
        autoApprovable: false,
        needsHuman: true,
        reason: '需求协商未闭环',
      };
    case 'ESCALATED_UNRESOLVED':
      return {
        autoApprovable: false,
        needsHuman: true,
        reason: '升级仲裁未裁决',
      };
    case 'STAGE_NOT_READY':
    case 'NO_ARTIFACTS':
      return {
        autoApprovable: false,
        needsHuman: false,
        reason: '阶段还没有可批准的产物',
      };
    default:
      return { autoApprovable: false, needsHuman: true, reason: `未知门禁：${code}` };
  }
}

/** 阶段跑完后的下一步决策：继续推进、自动批准、还是停下来等人 */
export type StepOutcome =
  | { kind: 'advance'; autoApprove: boolean }
  | { kind: 'wait_human'; reason: string }
  | { kind: 'skip'; reason: string }
  | { kind: 'fail'; reason: string };

export interface DecideStepInput {
  action: AutopilotStepAction;
  autoApprove: boolean;
  onBlocking: OnBlocking;
  detail: StageDetail;
  /** 可用的默认答案数量（assume 策略的前提） */
  answerableBlocking: number;
}

/**
 * 跑完一个阶段后该怎么走（纯函数，可直接断言）。
 *
 * 三条硬规则：
 * 1. 反推阶段（action=infer）与"有反推产物未确认"的阶段，一律 waiting_human；
 * 2. 有阻塞问题：pause → 停下等答案；assume 且有默认答案 → 继续；否则按 skip 处理或停下；
 * 3. 其余情况在 autoApprove 开启时自动批准并推进，关闭时 waiting_human。
 */
export function decideStepOutcome(input: DecideStepInput): StepOutcome {
  const { action, autoApprove, onBlocking, detail, answerableBlocking } = input;

  if (detail.pendingInferredCount > 0 || action === 'infer') {
    return {
      kind: 'wait_human',
      reason: '反推产物必须人工确认后才能继续（ADR Q1）',
    };
  }

  // 本阶段提出的需求缺口还没人工拍板：继续跑等于让缺口静默通过（ADR C2）
  if (detail.openNegotiations > 0) {
    return {
      kind: 'wait_human',
      reason: `本阶段发起的 ${detail.openNegotiations} 条协商未闭环，需人工确认`,
    };
  }

  const blockingQuestions = detail.openBlockingQuestions.length;
  if (blockingQuestions > 0) {
    if (onBlocking === 'assume' && answerableBlocking >= blockingQuestions) {
      return { kind: 'advance', autoApprove };
    }
    if (onBlocking === 'skip') {
      return { kind: 'skip', reason: `存在 ${blockingQuestions} 个阻塞问题，按 skip 策略跳过` };
    }
    return { kind: 'wait_human', reason: `存在 ${blockingQuestions} 个未回答的阻塞问题` };
  }

  if (!autoApprove) {
    return { kind: 'wait_human', reason: '作业未开启自动批准，等待人工批准' };
  }

  return { kind: 'advance', autoApprove: true };
}

/** 作业统计，给接口和演示页用 */
export function summarizeSteps(
  steps: Array<{ status: AutopilotStepStatus }>,
): Record<AutopilotStepStatus, number> {
  const counts: Record<AutopilotStepStatus, number> = {
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    waiting_human: 0,
  };
  for (const step of steps) counts[step.status] += 1;
  return counts;
}

export interface AutopilotJob {
  id: string;
  projectId: string;
  entryMode: string;
  anchorStage: StageKey | null;
  targetStage: StageKey;
  status: AutopilotJobStatus;
  onBlocking: OnBlocking;
  autoApprove: boolean;
  reviewMode: 'off' | 'record' | 'full';
  blockedReason: string | null;
  plan: PlanToStepsResult & { plannedAt: string; anchorStage: StageKey | null };
  cursor: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AutopilotStep {
  id: string;
  jobId: string;
  seq: number;
  stageKey: StageKey;
  action: AutopilotStepAction;
  status: AutopilotStepStatus;
  runId: string | null;
  attempts: number;
  note: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/**
 * 干预类型（F8）：
 * - directive：自然语言指令，注入下一次生成
 * - add_constraint：往项目约束里写一条，后续所有阶段都看得见
 * - force_skip：强制跳过某阶段（作业层执行，不调模型）
 */
export type InterventionKind = 'directive' | 'add_constraint' | 'force_skip';

export type InterventionStatus = 'pending' | 'applied' | 'rejected';

/**
 * 运行阶段时，这些错误码不是"系统坏了"，而是"有人得先做点事"。
 * 作业遇到它们应当 blocked 等人，而不是 failed 终止。
 */
const WAITABLE_RUN_CODES = new Set([
  'BLOCKING_QUESTIONS',
  'ANSWER_REQUIRED',
  'INFERRED_NEEDS_CONFIRM',
  'PENDING_NEGOTIATION',
  'ESCALATED_UNRESOLVED',
  'UNRESOLVED_REVIEW_ISSUES',
  'UPSTREAM_NOT_APPROVED',
  'STAGE_NOT_READY',
  'NO_ARTIFACTS',
]);

export function isWaitableRunError(code: string): boolean {
  return WAITABLE_RUN_CODES.has(code);
}

export interface Intervention {
  id: string;
  projectId: string;
  jobId: string | null;
  stageKey: StageKey | null;
  kind: InterventionKind;
  payload: { text?: string; key?: string; value?: string | number | boolean };
  status: InterventionStatus;
  appliedAt: string | null;
  createdAt: string;
}

