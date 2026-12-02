import type { ArtifactDetail, EntryMode, Project, Stage } from './types';
import {
  STAGE_DEFINITIONS,
  getStageDefinition,
  getStageOrder,
  type StageKey,
  type StageStatus,
} from './stages';

export type PlanDirection = 'main' | 'upstream' | 'anchor' | 'downstream';

export type PlanAction = 'reuse' | 'infer' | 'run' | 'blocked';

export interface PlannedStage {
  stageKey: StageKey;
  title: string;
  order: number;
  status: StageStatus;
  direction: PlanDirection;
  action: PlanAction;
  /** 人类可读的理由，直接给前端/答辩用 */
  reason: string;
  artifactCount: number;
  /** 已有的反推产物还没被人工确认 */
  inferredPending: boolean;
}

export interface CompletionPlan {
  projectId: string;
  entryMode: EntryMode;
  anchorStage: StageKey | null;
  stages: PlannedStage[];
  /** 下一个可执行的阶段（infer 或 run），全部就绪时为 null */
  next: StageKey | null;
  counts: Record<PlanAction, number>;
  /** 需要人工确认的反推阶段 */
  requiresConfirmation: Array<{ stageKey: StageKey; reason: string }>;
  blockers: string[];
  notes: string[];
}

export interface BuildPlanInput {
  project: Project;
  stages: Stage[];
  artifacts: ArtifactDetail[];
}

function pendingInferred(artifacts: ArtifactDetail[]): boolean {
  return artifacts.some(
    (artifact) => artifact.inferred && !artifact.inferredConfirmedAt && artifact.currentVersion,
  );
}

function reasonFor(
  action: PlanAction,
  direction: PlanDirection,
  status: StageStatus,
  artifactCount: number,
): string {
  if (action === 'reuse') return '已批准，可直接作为下游依据';
  if (action === 'infer') {
    return direction === 'upstream'
      ? '位于锚点上游且尚无产物：由锚点产物（或项目简报）反推，需人工确认'
      : '尚无产物，需生成';
  }
  if (action === 'blocked') {
    return '前置阶段未就绪，暂不能运行';
  }
  if (status === 'stale') return '已标记 stale，需增量重跑';
  if (artifactCount > 0) return '已有产物但未批准，需评审后批准';
  return '待生成';
}

/**
 * 生成补齐计划（ADR Q1）。
 *
 * 纯函数：只读项目、阶段状态、产物，不写库、不调模型。
 * 这样计划可以在任何界面预览，也能被测试直接断言 —— 自动化的前提是可解释。
 */
export function buildCompletionPlan(input: BuildPlanInput): CompletionPlan {
  const { project, stages } = input;
  const anchorStage = project.entryMode === 'anchor' ? project.anchorStage : null;
  const anchorOrder = anchorStage ? getStageOrder(anchorStage) : null;

  const artifactsByStage = new Map<StageKey, ArtifactDetail[]>();
  for (const artifact of input.artifacts) {
    const list = artifactsByStage.get(artifact.stageKey) ?? [];
    list.push(artifact);
    artifactsByStage.set(artifact.stageKey, list);
  }

  const ordered = [...stages].sort((left, right) => left.order - right.order);
  const available = new Set<StageKey>();
  const planned: PlannedStage[] = [];
  const requiresConfirmation: CompletionPlan['requiresConfirmation'] = [];
  const blockers: string[] = [];
  const notes: string[] = [];

  for (const stage of ordered) {
    const definition = getStageDefinition(stage.key);
    if (!definition) continue;

    const artifacts = artifactsByStage.get(stage.key) ?? [];
    const withVersion = artifacts.filter((artifact) => artifact.currentVersion);
    const artifactCount = withVersion.length;

    let direction: PlanDirection = 'main';
    if (anchorOrder !== null) {
      if (stage.order < anchorOrder) direction = 'upstream';
      else if (stage.order === anchorOrder) direction = 'anchor';
      else direction = 'downstream';
    }

    const upstreamReady = definition.requiredUpstream.every((key) => available.has(key));

    let action: PlanAction;
    if (stage.status === 'approved') {
      action = 'reuse';
    } else if (artifactCount > 0) {
      // 产物已在但有未确认的反推内容时，仍要走"评审 + 确认"
      action = upstreamReady || direction === 'upstream' ? 'run' : 'blocked';
    } else if (direction === 'upstream') {
      action = 'infer';
    } else if (upstreamReady) {
      action = 'run';
    } else {
      action = 'blocked';
    }

    if (action !== 'blocked') available.add(stage.key);
    else {
      const missing = definition.requiredUpstream.filter((key) => !available.has(key));
      blockers.push(`${stage.key}：前置阶段未就绪（${missing.join('、')}）`);
    }

    const inferredPending = pendingInferred(withVersion);
    if (action === 'infer' || inferredPending) {
      requiresConfirmation.push({
        stageKey: stage.key,
        reason:
          action === 'infer'
            ? '该阶段将由锚点产物反推生成'
            : '该阶段存在未确认的反推产物',
      });
    }

    planned.push({
      stageKey: stage.key,
      title: stage.title,
      order: stage.order,
      status: stage.status,
      direction,
      action,
      reason: reasonFor(action, direction, stage.status, artifactCount),
      artifactCount,
      inferredPending,
    });
  }

  const nextStage = planned.find((stage) => stage.action === 'infer' || stage.action === 'run');

  if (anchorStage) {
    const anchorPlanned = planned.find((stage) => stage.stageKey === anchorStage);
    notes.push(
      `锚点阶段为「${getStageDefinition(anchorStage)?.title ?? anchorStage}」：上游反推、下游顺序补齐。`,
    );
    if (anchorPlanned && anchorPlanned.artifactCount === 0) {
      notes.push('锚点阶段尚无产物，反推只能以项目简报为依据，结论需重点核对。');
    }
    if (requiresConfirmation.length > 0) {
      notes.push('反推产物必须人工确认（ADR Q1），未确认前不能批准对应阶段。');
    }
  } else {
    notes.push('当前为 scratch 模式：按阶段顺序推进，不使用反推。');
  }

  const counts: Record<PlanAction, number> = { reuse: 0, infer: 0, run: 0, blocked: 0 };
  for (const stage of planned) counts[stage.action] += 1;

  return {
    projectId: project.id,
    entryMode: project.entryMode,
    anchorStage,
    stages: planned,
    next: nextStage?.stageKey ?? null,
    counts,
    requiresConfirmation,
    blockers,
    notes,
  };
}

/** 计划里"需要跑"的阶段（自动化作业的输入） */
export function plannedRunnable(plan: CompletionPlan): StageKey[] {
  return plan.stages
    .filter((stage) => stage.action === 'infer' || stage.action === 'run')
    .map((stage) => stage.stageKey);
}

export const PLAN_ACTIONS: readonly PlanAction[] = ['reuse', 'infer', 'run', 'blocked'];
export const STAGE_ORDER = STAGE_DEFINITIONS.map((definition) => definition.key);
