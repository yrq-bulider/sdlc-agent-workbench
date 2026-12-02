import type { ArtifactDetail, Project } from '../domain/types';
import {
  buildCompletionPlan,
  type CompletionPlan,
  type BuildPlanInput,
} from '../domain/anchoring';
import { getStageDefinition, isStageKey, type StageKey } from '../domain/stages';
import type { ArtifactRepo } from '../db/artifactRepo';
import type { ProjectRepo, StageRepo } from '../db/projectStageRepo';
import { conflict, notFound } from '../lib/errors';

export interface AnchoringDeps {
  projects: ProjectRepo;
  stages: StageRepo;
  artifacts: ArtifactRepo;
}

export interface ConfirmInferredResult {
  stageKey: StageKey;
  confirmedAt: string;
  artifacts: ArtifactDetail[];
  plan: CompletionPlan;
}

/**
 * 阶段锚定与双向补齐（F7）。
 * 只做三件事：算计划、设锚点、确认反推产物。
 * 真正"自动把上下游跑完"是 F8 Autopilot 的职责 —— 这里不越界，便于单独测试。
 */
export class AnchoringService {
  constructor(private readonly deps: AnchoringDeps) {}

  plan(projectId: string): CompletionPlan {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    return this.buildPlan(project);
  }

  setAnchor(
    projectId: string,
    stageKey: StageKey | null,
  ): { project: Project; plan: CompletionPlan } {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');

    if (stageKey !== null) {
      if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);
      const stages = this.deps.stages.listByProject(projectId);
      const anchorOrder = getStageDefinition(stageKey)?.order ?? 0;
      const approvedDownstream = stages.filter(
        (stage) => stage.order > anchorOrder && stage.status === 'approved',
      );
      if (approvedDownstream.length > 0) {
        throw conflict(
          'ANCHOR_CONFLICT',
          '锚点下游已有批准阶段，改锚点会让已批准的产物失去依据；请先确认是否重做',
          { approvedDownstream: approvedDownstream.map((stage) => stage.key), stageKey },
        );
      }
    }

    const updated = this.deps.projects.setAnchor(
      projectId,
      stageKey,
      stageKey === null ? 'scratch' : 'anchor',
    );
    if (!updated) throw notFound('项目不存在');
    return { project: updated, plan: this.buildPlan(updated) };
  }

  /** 人工确认反推产物；未确认前对应阶段不能批准（门禁在 Orchestrator） */
  confirmInferred(projectId: string, stageKey: string): ConfirmInferredResult {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);

    const existing = this.deps.artifacts.listByStage(projectId, stageKey);
    const inferred = existing.filter((artifact) => artifact.inferred);
    if (inferred.length === 0) {
      throw conflict('NO_INFERRED_ARTIFACTS', '本阶段没有反推产物，无需确认', {
        stageKey,
      });
    }

    const artifacts = this.deps.artifacts.confirmInferred(projectId, stageKey);
    return {
      stageKey,
      confirmedAt:
        artifacts.find((artifact) => artifact.inferredConfirmedAt)?.inferredConfirmedAt ?? '',
      artifacts,
      plan: this.buildPlan(project),
    };
  }

  /** 阶段详情/门禁用：列出未确认的反推产物 */
  pendingInferred(projectId: string, stageKey: StageKey): ArtifactDetail[] {
    return this.deps.artifacts
      .listByStage(projectId, stageKey)
      .filter((artifact) => artifact.inferred && !artifact.inferredConfirmedAt);
  }

  private buildPlan(project: Project): CompletionPlan {
    const stages = this.deps.stages.listByProject(project.id);
    const input: BuildPlanInput = {
      project,
      stages,
      artifacts: stages.flatMap((stage) => this.deps.artifacts.listByStage(project.id, stage.key)),
    };
    return buildCompletionPlan(input);
  }
}
