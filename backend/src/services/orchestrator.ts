import type { StageKey } from '../domain/stages';
import { getStageDefinition, isStageKey, STAGE_DEFINITIONS } from '../domain/stages';
import type { DiagramDraft } from '../domain/schemas';
import type {
  ArtifactDetail,
  ChangeRequest,
  Project,
  Question,
  ReviewIssue,
  Run,
  Stage,
  StageDetail,
  TraceGraph,
  TraceLinkRecord,
} from '../domain/types';
import type { AgentRunner } from '../agents/agentRunner';
import { buildStageInput } from './contextBuilder';
import { reviewStageOutput } from './reviewer';
import type { ImpactAnalyzer } from './impactAnalyzer';
import type { ArtifactRepo } from '../db/artifactRepo';
import type { ProjectRepo, StageRepo } from '../db/projectStageRepo';
import type {
  ChangeRepo,
  QuestionRepo,
  ReviewRepo,
  RunRepo,
  TraceRepo,
} from '../db/workflowRepo';
import type { Database } from '../db/database';
import { conflict, notFound } from '../lib/errors';

export interface OrchestratorDeps {
  db: Database;
  projects: ProjectRepo;
  stages: StageRepo;
  artifacts: ArtifactRepo;
  questions: QuestionRepo;
  traces: TraceRepo;
  runs: RunRepo;
  reviews: ReviewRepo;
  changes: ChangeRepo;
  agentRunner: AgentRunner;
  impactAnalyzer: ImpactAnalyzer;
}

export interface RunStageOptions {
  instruction?: string;
  changeRequestId?: string;
}

export interface RunStageResult {
  run: Run;
  stage: Stage;
  artifacts: ArtifactDetail[];
  questions: Question[];
  reviews: ReviewIssue[];
  blockingQuestions: Question[];
}

export interface ProjectDetail {
  project: Project;
  stages: Array<
    Stage & {
      artifactCount: number;
      openQuestionCount: number;
      blockingQuestionCount: number;
    }
  >;
  progress: {
    approved: number;
    total: number;
    percent: number;
  };
}

export class Orchestrator {
  constructor(private readonly deps: OrchestratorDeps) {}

  async runStage(
    projectId: string,
    stageKey: string,
    options: RunStageOptions = {},
  ): Promise<RunStageResult> {
    if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');

    const definition = getStageDefinition(stageKey);
    if (!definition) throw notFound(`未知阶段：${stageKey}`);
    const stage = this.deps.stages.get(projectId, stageKey);
    if (!stage) throw notFound('阶段不存在');

    const missingUpstream = definition.requiredUpstream.filter((key) => {
      return this.deps.stages.get(projectId, key)?.status !== 'approved';
    });
    if (missingUpstream.length > 0) {
      throw conflict('UPSTREAM_NOT_APPROVED', '上游阶段尚未批准，不能运行本阶段', {
        missingUpstream,
      });
    }

    const blockingBefore = this.deps.questions.openBlocking(projectId, stageKey);
    if (blockingBefore.length > 0) {
      throw conflict('BLOCKING_QUESTIONS', '存在未回答的阻塞问题，请先补充信息', {
        questions: blockingBefore,
      });
    }

    const upstreamArtifacts = definition.requiredUpstream.flatMap((key) =>
      this.deps.artifacts
        .listByStage(projectId, key)
        .filter((artifact) => artifact.status === 'approved' && artifact.currentVersion),
    );
    if (definition.requiredUpstream.length > 0 && upstreamArtifacts.length === 0) {
      throw conflict('UPSTREAM_EMPTY', '上游阶段没有已批准的产物');
    }

    const answeredQuestions = this.deps.questions.answeredByStage(projectId, stageKey);
    const changeRequest = options.changeRequestId
      ? this.deps.changes.get(options.changeRequestId)
      : null;
    if (options.changeRequestId && !changeRequest) {
      throw notFound('变更请求不存在');
    }
    if (changeRequest && changeRequest.projectId !== projectId) {
      throw notFound('变更请求不属于当前项目');
    }

    const input = buildStageInput({
      project,
      definition,
      upstreamArtifacts,
      answeredQuestions,
      ...(options.instruction ? { instruction: options.instruction } : {}),
      ...(changeRequest
        ? { changeRequest: { id: changeRequest.id, description: changeRequest.description } }
        : {}),
    });

    const run = this.deps.runs.create({
      projectId,
      stageKey,
      agent: definition.agent,
      model: this.deps.agentRunner.mode,
      input,
    });
    this.deps.stages.updateStatus(projectId, stageKey, 'running');

    try {
      const result = await this.deps.agentRunner.run(definition, input);
      const reviewIssues = reviewStageOutput(stageKey, result.output, input.upstream);

      this.deps.db.transaction(() => {
        for (const draft of result.output.artifacts) {
          this.deps.artifacts.saveDraft(
            projectId,
            stageKey,
            draft,
            result.output.diagrams,
            'AI 生成',
          );
        }

        this.deps.traces.replaceForStage(projectId, stageKey, result.output.traceLinks);
        this.deps.questions.upsertMany(projectId, stageKey, result.output.questions);
        this.deps.reviews.replaceForStage(projectId, stageKey, run.id, reviewIssues);

        const blockingAfter = this.deps.questions.openBlocking(projectId, stageKey);
        this.deps.stages.updateStatus(
          projectId,
          stageKey,
          blockingAfter.length > 0 ? 'awaiting_answers' : 'awaiting_approval',
        );
        this.deps.runs.finish(run.id, {
          output: result.output,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        });
      });

      const updatedRun = this.deps.runs.get(run.id) as Run;
      const blockingQuestions = this.deps.questions.openBlocking(projectId, stageKey);
      return {
        run: updatedRun,
        stage: this.deps.stages.get(projectId, stageKey) as Stage,
        artifacts: this.deps.artifacts.listByStage(projectId, stageKey),
        questions: this.deps.questions.listByStage(projectId, stageKey),
        reviews: this.deps.reviews.listByStage(projectId, stageKey),
        blockingQuestions,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.runs.finish(run.id, { error: message });
      this.deps.stages.updateStatus(projectId, stageKey, 'failed');
      throw error;
    }
  }

  approveStage(
    projectId: string,
    stageKey: string,
  ): { stage: Stage; staleStages: Stage[]; artifacts: ArtifactDetail[] } {
    if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);
    const definition = getStageDefinition(stageKey);
    if (!definition) throw notFound(`未知阶段：${stageKey}`);
    const stage = this.deps.stages.get(projectId, stageKey);
    if (!stage) throw notFound('阶段不存在');

    const missingUpstream = definition.requiredUpstream.filter((key) => {
      return this.deps.stages.get(projectId, key)?.status !== 'approved';
    });
    if (missingUpstream.length > 0) {
      throw conflict('UPSTREAM_NOT_APPROVED', '上游阶段尚未批准，不能批准本阶段', {
        missingUpstream,
      });
    }

    if (stage.status !== 'awaiting_approval' && stage.status !== 'approved') {
      // 先让 blocking 问题返回更具体的错误；没有 blocking 时再提示“请先运行”。
      const blockingQuestions = this.deps.questions.openBlocking(projectId, stageKey);
      if (blockingQuestions.length > 0) {
        throw conflict('BLOCKING_QUESTIONS', '存在未回答的阻塞问题，不能批准', {
          questions: blockingQuestions,
        });
      }
      throw conflict('STAGE_NOT_READY', '阶段还没有可批准的最新版本，请先运行阶段', {
        status: stage.status,
      });
    }

    const blocking = this.deps.questions.openBlocking(projectId, stageKey);
    if (blocking.length > 0) {
      throw conflict('BLOCKING_QUESTIONS', '存在未回答的阻塞问题，不能批准', {
        questions: blocking,
      });
    }

    const artifacts = this.deps.artifacts.listByStage(projectId, stageKey);
    if (artifacts.length === 0) {
      throw conflict('NO_ARTIFACTS', '本阶段还没有可批准的产物');
    }

    const highIssues = this.deps.reviews
      .listByStage(projectId, stageKey)
      .filter((issue) => issue.severity === 'high' && !issue.resolved);
    if (highIssues.length > 0) {
      throw conflict('UNRESOLVED_REVIEW_ISSUES', '存在高优先级评审问题，不能批准', {
        issues: highIssues,
      });
    }

    let staleStages: Stage[] = [];
    this.deps.db.transaction(() => {
      this.deps.stages.approve(projectId, stageKey);
      this.deps.artifacts.approveByStage(projectId, stageKey);
      staleStages = this.deps.stages.markDownstreamStale(projectId, stageKey);
    });

    return {
      stage: this.deps.stages.get(projectId, stageKey) as Stage,
      staleStages,
      artifacts: this.deps.artifacts.listByStage(projectId, stageKey),
    };
  }

  answerQuestion(
    questionId: string,
    input: { answer?: string; useDefault?: boolean },
  ): { question: Question; stage: Stage } {
    const question = this.deps.questions.getById(questionId);
    if (!question) throw notFound('问题不存在');

    const finalAnswer = input.useDefault
      ? question.defaultAnswer ?? ''
      : (input.answer ?? '').trim();
    if (!finalAnswer) {
      throw conflict('ANSWER_REQUIRED', '请填写回答，或使用默认值', { question });
    }

    const answered = this.deps.questions.answer(questionId, finalAnswer);
    if (!answered) throw notFound('问题不存在');

    const blocking = this.deps.questions.openBlocking(question.projectId, question.stageKey);
    const current = this.deps.stages.get(question.projectId, question.stageKey);
    if (current && current.status === 'awaiting_answers' && blocking.length === 0) {
      this.deps.stages.updateStatus(question.projectId, question.stageKey, 'ready');
    }

    return {
      question: answered,
      stage: this.deps.stages.get(question.projectId, question.stageKey) as Stage,
    };
  }

  getStageDetail(projectId: string, stageKey: string): StageDetail {
    if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    const definition = getStageDefinition(stageKey);
    const stage = this.deps.stages.get(projectId, stageKey);
    if (!definition || !stage) throw notFound('阶段不存在');

    const missingUpstream = definition.requiredUpstream.filter(
      (key) => this.deps.stages.get(projectId, key)?.status !== 'approved',
    );
    const blocking = this.deps.questions.openBlocking(projectId, stageKey);

    return {
      project,
      stage,
      definition: {
        key: definition.key,
        title: definition.title,
        description: definition.description,
        requiredUpstream: definition.requiredUpstream,
        requiredSlots: definition.requiredSlots,
        qualityChecks: definition.qualityChecks,
      },
      artifacts: this.deps.artifacts.listByStage(projectId, stageKey),
      questions: this.deps.questions.listByStage(projectId, stageKey),
      reviews: this.deps.reviews.listByStage(projectId, stageKey),
      traceLinks: this.deps.traces.listByStage(projectId, stageKey),
      latestRun: this.deps.runs.listByStage(projectId, stageKey, 1)[0] ?? null,
      canRun:
        missingUpstream.length === 0 &&
        stage.status !== 'running' &&
        blocking.length === 0,
      missingUpstream,
      openBlockingQuestions: blocking,
    };
  }

  getProjectDetail(projectId: string): ProjectDetail {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    const stages = this.deps.stages.listByProject(projectId);
    const enriched = stages.map((stage) => {
      const stageQuestions = this.deps.questions.listByStage(projectId, stage.key);
      return {
        ...stage,
        artifactCount: this.deps.artifacts.countByStage(projectId, stage.key),
        openQuestionCount: stageQuestions.filter((question) => question.status === 'open').length,
        blockingQuestionCount: stageQuestions.filter(
          (question) => question.status === 'open' && question.blocking,
        ).length,
      };
    });
    const approved = enriched.filter((stage) => stage.status === 'approved').length;

    return {
      project,
      stages: enriched,
      progress: {
        approved,
        total: enriched.length,
        percent: enriched.length === 0 ? 0 : Math.round((approved / enriched.length) * 100),
      },
    };
  }

  getTraceGraph(projectId: string): TraceGraph {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    const links = this.deps.traces.listByProject(projectId);
    const nodeIds = new Set<string>();
    for (const link of links) {
      nodeIds.add(link.from);
      nodeIds.add(link.to);
    }

    const requirementNodes = [...nodeIds]
      .filter((node) => /^(FR|NFR)-/.test(node))
      .sort();

    return {
      nodes: [...nodeIds].sort().map((id) => ({ id, type: id.split('-')[0] })),
      edges: links,
      matrix: requirementNodes.map((requirement) => {
        const related = links
          .filter((link) => link.from === requirement || link.to === requirement)
          .map((link) => (link.from === requirement ? link.to : link.from));
        const designs = [...new Set(related.filter((node) => /^(MOD|API|TBL|ADR|CLASS)-/.test(node)))];
        const tests = [...new Set(related.filter((node) => /^TC-/.test(node)))];
        return {
          requirement,
          designs,
          tests,
          covered: designs.length > 0 && tests.length > 0,
        };
      }),
    };
  }

  createChangeRequest(
    projectId: string,
    input: { description: string; reason?: string; affectedNodes?: string[] },
  ): ChangeRequest {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    const links = this.deps.traces.listByProject(projectId);
    const impact = this.deps.impactAnalyzer.analyze(
      links,
      input.description,
      input.affectedNodes,
    );
    return this.deps.changes.create({
      projectId,
      description: input.description,
      ...(input.reason ? { reason: input.reason } : {}),
      impact,
    });
  }

  applyChangeRequest(id: string): { change: ChangeRequest; staleStages: Stage[] } {
    const change = this.deps.changes.get(id);
    if (!change) throw notFound('变更请求不存在');
    if (!change.impact) throw conflict('NO_IMPACT', '变更请求还没有影响分析结果');
    const staleStages = this.deps.stages.markStale(change.projectId, change.impact.stages);
    const updated = this.deps.changes.markApplied(id) as ChangeRequest;
    return { change: updated, staleStages };
  }

  exportProject(projectId: string): {
    project: Project;
    stages: Array<{
      key: StageKey;
      title: string;
      status: string;
      artifacts: Array<{
        key: string;
        type: string;
        title: string;
        version: number;
        markdown: string;
        diagrams: DiagramDraft[];
      }>;
    }>;
    traceLinks: TraceLinkRecord[];
    exportedAt: string;
  } {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    const stages = this.deps.stages.listByProject(projectId);

    return {
      project,
      stages: stages.map((stage) => ({
        key: stage.key,
        title: stage.title,
        status: stage.status,
        artifacts: this.deps.artifacts.listByStage(projectId, stage.key).flatMap((artifact) => {
          if (!artifact.currentVersion) return [];
          return [
            {
              key: artifact.key,
              type: artifact.type,
              title: artifact.title,
              version: artifact.currentVersion.version,
              markdown: artifact.currentVersion.markdown,
              diagrams: artifact.currentVersion.diagrams,
            },
          ];
        }),
      })),
      traceLinks: this.deps.traces.listByProject(projectId),
      exportedAt: new Date().toISOString(),
    };
  }

  exportMarkdown(projectId: string): string {
    const data = this.exportProject(projectId);
    const sections: string[] = [`# ${data.project.name}`, '', data.project.oneLiner, ''];
    for (const stage of data.stages) {
      sections.push(`## ${stage.title}（${stage.status}）`, '');
      for (const artifact of stage.artifacts) {
        sections.push(`### ${artifact.title}（v${artifact.version}）`, '', artifact.markdown, '');
      }
    }
    sections.push('## 追溯矩阵', '');
    for (const row of this.getTraceGraph(projectId).matrix) {
      sections.push(
        `- ${row.requirement} → 设计：${row.designs.join('、') || '无'}；测试：${row.tests.join('、') || '无'}；${row.covered ? '已覆盖' : '未覆盖'}`,
      );
    }
    return sections.join('\n');
  }

  getStageDefinitionList() {
    return STAGE_DEFINITIONS;
  }
}
