import type { StageKey } from '../domain/stages';
import type { DialogueThread } from '../domain/dialogue';
import {
  getStageDefinition,
  getStageOrder,
  isStageKey,
  stageStatusAfterRunFailure,
  STAGE_DEFINITIONS,
} from '../domain/stages';
import type { DiagramDraft, StageOutput } from '../domain/schemas';
import type {
  ArtifactDetail,
  ChangeRequest,
  Project,
  Question,
  ReviewIssue,
  ReviewIssueInput,
  Run,
  Stage,
  StageDetail,
  StageInput,
  StageInputInference,
  TraceGraph,
  TraceLinkRecord,
} from '../domain/types';
import type { AgentRunner } from '../agents/agentRunner';
import type { SemanticReviewer } from '../agents/reviewerAgent';
import { buildStageInput } from './contextBuilder';
import { reviewStageOutput } from './reviewer';
import { ReviewLoop, type ReviewLoopResult, type ReviewMode } from './reviewLoop';
import {
  NegotiationService,
  type ConfirmInput,
  type ConfirmResult,
  type OpenedNegotiation,
} from './negotiation';
import type { ImpactAnalyzer } from './impactAnalyzer';
import type { ArtifactRepo } from '../db/artifactRepo';
import type { ProjectRepo, StageRepo } from '../db/projectStageRepo';
import type { DialogueRepo } from '../db/dialogueRepo';
import type { MaterialRepo } from '../db/materialRepo';
import type {
  ChangeRepo,
  QuestionRepo,
  ReviewRepo,
  RunRepo,
  TraceRepo,
} from '../db/workflowRepo';
import type { Database } from '../db/database';
import type { InterventionRepo } from '../db/autopilotRepo';
import type { CodegenService } from './codegen';
import { CODE_ARTIFACT_TYPE } from '../domain/codebase';
import type { DialogueWindow } from './dialogueWindow';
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
  dialogue: DialogueRepo;
  dialogueWindow: DialogueWindow;
  /** 阶段材料（每阶段上传的时序图/草稿），进入生成上下文 */
  materials: MaterialRepo;
  semanticReviewer: SemanticReviewer;
  negotiation: NegotiationService;
  /** 干预邮箱（F8）；未装配时手动跑阶段不消费干预 */
  interventions?: InterventionRepo;
  /** 代码落盘与类型检查（F9）；未装配时编码阶段只产出块不落盘 */
  codegen?: CodegenService;
  /** full 模式下的默认返修轮次上限（ADR B3：2 轮） */
  reviewMaxRounds: number;
}

export interface RunStageOptions {
  instruction?: string;
  changeRequestId?: string;
  reviewMode?: ReviewMode | 'off';
  maxReviewRounds?: number;
}

export interface RunStageResult {
  run: Run;
  stage: Stage;
  artifacts: ArtifactDetail[];
  questions: Question[];
  reviews: ReviewIssue[];
  blockingQuestions: Question[];
  /** 本轮评审对话的结论；未进入评审（有阻塞问题 / reviewMode=off）时为 null */
  review: ReviewLoopResult | null;
  /** 本轮提出并开启的协商（下游发现上游缺口时） */
  negotiations: OpenedNegotiation[];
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
  private readonly reviewLoop: ReviewLoop;
  /**
   * 正在运行的阶段（projectId:stageKey）。
   * 请求是并发进入的：双击运行、自动作业与手动点击撞在一起时，
   * 两个执行流会各自建 run、各自落库，后写的那次覆盖前一次，追溯与评审也跟着错乱。
   * 这里用进程内集合挡住重复执行；进程重启后集合自然清空，
   * 配合启动时的中断恢复，不会把"上次崩溃留下的 running"永久锁死。
   */
  private readonly inFlight = new Set<string>();

  constructor(private readonly deps: OrchestratorDeps) {
    this.reviewLoop = new ReviewLoop({
      dialogue: deps.dialogue,
      window: deps.dialogueWindow,
      reviewer: deps.semanticReviewer,
    });
  }

  /** 锚点模式下，位于锚点之前且未批准的阶段走"反推"（ADR Q1） */
  private isReverseInference(project: Project, order: number): boolean {
    if (project.entryMode !== 'anchor' || !project.anchorStage) return false;
    return order < getStageOrder(project.anchorStage);
  }

  /** 反推依据：锚点已有产物优先，否则退回已批准上游 + 项目简报 */
  private buildInference(
    project: Project,
    upstreamArtifacts: ArtifactDetail[],
  ): StageInputInference {
    const anchorStage = project.anchorStage as StageKey;
    const anchorArtifacts = this.deps.artifacts
      .listByStage(project.id, anchorStage)
      .filter((artifact) => artifact.currentVersion);
    const sourceArtifacts = anchorArtifacts.length > 0 ? anchorArtifacts : upstreamArtifacts;

    return {
      mode: 'reverse',
      anchorStage,
      basis: anchorArtifacts.length > 0 ? 'anchor-artifacts' : 'project-brief',
      sources: sourceArtifacts.map((artifact) => ({
        stageKey: artifact.stageKey,
        artifactKey: artifact.key,
        title: artifact.title,
        version: artifact.currentVersion?.version ?? 0,
        markdown: artifact.currentVersion?.markdown ?? '',
      })),
    };
  }

  /**
   * 消费干预邮箱（F8）：只在阶段边界生效，不打断正在进行的模型调用（§8）。
   * directive 拼进 instruction；add_constraint 写进项目约束；force_skip 留给作业层决定。
   */
  private consumeInterventions(
    projectId: string,
    stageKey: StageKey,
  ): { instruction: string | null; applied: number } {
    const repo = this.deps.interventions;
    if (!repo) return { instruction: null, applied: 0 };

    const texts: string[] = [];
    let applied = 0;

    for (const item of repo.pendingFor(projectId, stageKey)) {
      if (item.kind === 'force_skip') continue;

      if (item.kind === 'directive' && item.payload.text) {
        texts.push(item.payload.text);
        repo.markApplied(item.id);
        applied += 1;
        continue;
      }

      if (item.kind === 'add_constraint' && item.payload.key) {
        const project = this.deps.projects.get(projectId);
        if (!project) continue;
        this.deps.projects.update(projectId, {
          constraints: {
            ...project.constraints,
            [item.payload.key]: item.payload.value ?? '',
          } as Record<string, string | number | boolean | string[]>,
        });
        texts.push(`人工新增约束【${item.payload.key}】：${String(item.payload.value ?? '')}`);
        repo.markApplied(item.id);
        applied += 1;
      }
    }

    return { instruction: texts.length > 0 ? texts.join('\n') : null, applied };
  }

  /**
   * 编码阶段的落盘 + 类型检查（F9 / L2）。
   *
   * 编译错误直接变成 high 评审问题，于是"自动修复"就是评审回环的返修轮次 ——
   * 不需要第二套重试逻辑，门禁也自然生效（有 high 问题不能批准）。
   */
  private async checkCodebase(
    definition: { artifactTypes: string[] },
    projectId: string,
    output: StageOutput,
  ): Promise<ReviewIssueInput[]> {
    if (!this.deps.codegen) return [];
    if (!definition.artifactTypes.includes(CODE_ARTIFACT_TYPE)) return [];
    try {
      const result = await this.deps.codegen.check(projectId, output);
      return result.issues;
    } catch (error) {
      return [
        {
          severity: 'high',
          location: 'codebase',
          message: `代码落盘/校验失败：${error instanceof Error ? error.message : String(error)}`,
          suggestion: '检查导出目录权限与生成的路径是否合法',
        },
      ];
    }
  }

  /** 同一阶段串行执行：拿不到锁直接 409，不排队的理由见 inFlight 注释 */
  async runStage(
    projectId: string,
    stageKey: string,
    options: RunStageOptions = {},
  ): Promise<RunStageResult> {
    if (!isStageKey(stageKey)) throw notFound(`未知阶段：${stageKey}`);
    if (!this.deps.stages.get(projectId, stageKey)) throw notFound('阶段不存在');

    const lockKey = `${projectId}:${stageKey}`;
    if (this.inFlight.has(lockKey)) {
      throw conflict('STAGE_RUNNING', '本阶段正在运行，请等待当前运行结束', { stageKey });
    }
    this.inFlight.add(lockKey);
    try {
      return await this.executeStage(projectId, stageKey, options);
    } finally {
      this.inFlight.delete(lockKey);
    }
  }

  private async executeStage(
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

    // 锚点模式下的上游阶段：允许在"上游未批准"的情况下运行，产物将由锚点反推（ADR Q1）
    const reverseInference = this.isReverseInference(project, definition.order);

    if (!reverseInference && missingUpstream.length > 0) {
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
    if (
      !reverseInference &&
      definition.requiredUpstream.length > 0 &&
      upstreamArtifacts.length === 0
    ) {
      throw conflict('UPSTREAM_EMPTY', '上游阶段没有已批准的产物');
    }

    const inference = reverseInference
      ? this.buildInference(project, upstreamArtifacts)
      : undefined;

    // 干预邮箱在阶段边界统一消费（ADR Q5），合并进本轮指令
    const injected = this.consumeInterventions(projectId, stageKey);
    const instruction = [injected.instruction, options.instruction]
      .filter((part): part is string => Boolean(part && part.trim()))
      .join('\n\n');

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
      ...(instruction ? { instruction } : {}),
      ...(changeRequest
        ? { changeRequest: { id: changeRequest.id, description: changeRequest.description } }
        : {}),
      ...(inference ? { inference } : {}),
      materials: this.deps.materials.contextFor(projectId, stageKey),
    });

    const run = this.deps.runs.create({
      projectId,
      stageKey,
      agent: definition.agent,
      model: this.deps.agentRunner.mode,
      input,
    });
    this.deps.stages.updateStatus(projectId, stageKey, 'running');

    /** 每轮产物落库：版本、追溯、问题、评审条目 */
    const persistRound = (output: StageOutput, issues: ReviewIssueInput[], runId: string) => {
      const summary = reverseInference ? '反推生成（待人工确认）' : 'AI 生成';
      this.deps.db.transaction(() => {
        for (const draft of output.artifacts) {
          this.deps.artifacts.saveDraft(projectId, stageKey, draft, output.diagrams, summary, {
            inferred: reverseInference,
          });
        }
        this.deps.traces.replaceForStage(projectId, stageKey, output.traceLinks);
        this.deps.questions.upsertMany(projectId, stageKey, output.questions);
        this.deps.reviews.replaceForStage(projectId, stageKey, runId, issues);
      });
    };

    try {
      const result = await this.deps.agentRunner.run(definition, input);
      const reviewIssues = [
        ...reviewStageOutput(stageKey, result.output, input.upstream),
        ...(await this.checkCodebase(definition, projectId, result.output)),
      ];

      this.deps.runs.finish(run.id, {
        output: result.output,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        model: result.model,
      });
      persistRound(result.output, reviewIssues, run.id);

      const reviewMode: ReviewMode | 'off' = options.reviewMode ?? 'record';
      const blockingAfter = this.deps.questions.openBlocking(projectId, stageKey);
      let review: ReviewLoopResult | null = null;

      // 有阻塞问题时产物不完整，不进入评审（回答后重跑再评）
      if (reviewMode !== 'off' && blockingAfter.length === 0 && result.output.artifacts.length > 0) {
        review = await this.reviewLoop.execute({
          mode: reviewMode,
          projectId,
          stageKey,
          subject: `${definition.title} · ${result.output.artifacts[0]?.title ?? '阶段产物'}`,
          maxRounds: options.maxReviewRounds ?? this.deps.reviewMaxRounds,
          initial: {
            runId: run.id,
            round: 1,
            summary: result.output.summary,
            artifactKeys: result.output.artifacts.map((artifact) => artifact.key),
            issues: reviewIssues,
          },
          materials: { output: result.output, upstream: input.upstream },
          persistIssues: (issues, runId) =>
            this.deps.reviews.replaceForStage(projectId, stageKey, runId, issues),
          ...(reviewMode === 'full'
            ? {
                revise: async ({ round, critique, context }) => {
                  const revisionInput: StageInput = {
                    ...input,
                    human: {
                      ...input.human,
                      instruction: [
                        input.human.instruction,
                        `第 ${round} 轮返修：请逐条处理评审意见，只改必要部分，保持已有 ID 稳定。`,
                      ]
                        .filter((part): part is string => Boolean(part))
                        .join('\n'),
                    },
                    review: {
                      round,
                      issues: critique,
                      ...(context.summary ? { summary: context.summary } : {}),
                    },
                  };

                  const revisionRun = this.deps.runs.create({
                    projectId,
                    stageKey,
                    agent: definition.agent,
                    model: this.deps.agentRunner.mode,
                    input: revisionInput,
                  });
                  const revision = await this.deps.agentRunner.run(definition, revisionInput);
                  this.deps.runs.finish(revisionRun.id, {
                    output: revision.output,
                    inputTokens: revision.inputTokens,
                    outputTokens: revision.outputTokens,
                    model: revision.model,
                  });

                  const issues = [
                    ...reviewStageOutput(stageKey, revision.output, input.upstream),
                    ...(await this.checkCodebase(definition, projectId, revision.output)),
                  ];
                  persistRound(revision.output, issues, revisionRun.id);

                  return {
                    runId: revisionRun.id,
                    round,
                    summary: revision.output.summary,
                    artifactKeys: revision.output.artifacts.map((artifact) => artifact.key),
                    issues,
                    materials: { output: revision.output, upstream: input.upstream },
                  };
                },
              }
            : {}),
        });
      }

      const blockingFinal = this.deps.questions.openBlocking(projectId, stageKey);

      // 下游阶段在产物里提出的变更请求 → 开启与上游的协商线程（不自动改上游文档）
      let negotiations: OpenedNegotiation[] = [];
      const negotiationTarget = this.resolveNegotiationTarget(definition);
      if (
        blockingFinal.length === 0 &&
        negotiationTarget &&
        result.output.changeRequests.length > 0
      ) {
        negotiations = this.deps.negotiation.openFromStageOutput({
          projectId,
          originStage: stageKey,
          targetStage: negotiationTarget,
          drafts: result.output.changeRequests,
          runId: run.id,
        });
      }

      this.deps.stages.updateStatus(
        projectId,
        stageKey,
        blockingFinal.length > 0 ? 'awaiting_answers' : 'awaiting_approval',
      );

      return {
        run: this.deps.runs.get(run.id) as Run,
        stage: this.deps.stages.get(projectId, stageKey) as Stage,
        artifacts: this.deps.artifacts.listByStage(projectId, stageKey),
        questions: this.deps.questions.listByStage(projectId, stageKey),
        reviews: this.deps.reviews.listByStage(projectId, stageKey),
        blockingQuestions: blockingFinal,
        review,
        negotiations,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.runs.finish(run.id, { error: message });
      // 失败的是"这次重跑"，不是已有产物：有产物的阶段保留原状态，避免连批准一起丢掉
      this.deps.stages.updateStatus(
        projectId,
        stageKey,
        stageStatusAfterRunFailure(stage.status),
      );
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
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');

    const missingUpstream = definition.requiredUpstream.filter((key) => {
      return this.deps.stages.get(projectId, key)?.status !== 'approved';
    });
    // 反推阶段的上游本身也是反推产物，不能要求"上游已批准"，改为要求"反推已确认"
    const reverseInference = this.isReverseInference(project, definition.order);
    if (!reverseInference && missingUpstream.length > 0) {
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

    // 反推产物必须人工确认才能作为依据（ADR Q1），否则等于让模型编造需求
    const pendingInferred = artifacts.filter(
      (artifact) => artifact.inferred && !artifact.inferredConfirmedAt,
    );
    if (pendingInferred.length > 0) {
      throw conflict('INFERRED_NEEDS_CONFIRM', '存在未确认的反推产物，确认后才能批准', {
        artifacts: pendingInferred.map((artifact) => ({
          id: artifact.id,
          key: artifact.key,
          title: artifact.title,
        })),
      });
    }

    const highIssues = this.deps.reviews
      .listByStage(projectId, stageKey)
      .filter((issue) => issue.severity === 'high' && !issue.resolved);
    if (highIssues.length > 0) {
      throw conflict('UNRESOLVED_REVIEW_ISSUES', '存在高优先级评审问题，不能批准', {
        issues: highIssues,
      });
    }

    // 协商未闭环时不能批准：上游被要求补充的内容还没被人工确认（ADR C2）
    const pendingNegotiations = this.deps.dialogue
      .findThreads(projectId, { type: 'negotiation', targetStage: stageKey })
      .filter((thread) => thread.status === 'open');
    if (pendingNegotiations.length > 0) {
      throw conflict('PENDING_NEGOTIATION', '存在未闭环的需求协商，确认或拒绝后才能批准', {
        threads: pendingNegotiations.map((thread) => ({
          id: thread.id,
          subject: thread.subject,
        })),
      });
    }

    // 升级仲裁的阶段必须留下裁决记录；否则 escalate 只是换个状态名
    const unresolvedEscalations = this.deps.dialogue
      .findThreads(projectId, { status: 'escalated' })
      .filter((thread) => thread.stageKey === stageKey && !this.deps.dialogue.hasResolution(thread.id));
    if (unresolvedEscalations.length > 0) {
      throw conflict('ESCALATED_UNRESOLVED', '存在未裁决的升级仲裁，裁决后才能批准', {
        threads: unresolvedEscalations.map((thread) => ({ id: thread.id, subject: thread.subject })),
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
    const reverseInference = this.isReverseInference(project, definition.order);
    const stageArtifacts = this.deps.artifacts.listByStage(projectId, stageKey);

    return {
      project,
      stage,
      definition: {
        key: definition.key,
        title: definition.title,
        description: definition.description,
        requiredUpstream: definition.requiredUpstream,
        artifactTypes: definition.artifactTypes,
        requiredSlots: definition.requiredSlots,
        qualityChecks: definition.qualityChecks,
      },
      artifacts: stageArtifacts,
      questions: this.deps.questions.listByStage(projectId, stageKey),
      reviews: this.deps.reviews.listByStage(projectId, stageKey),
      traceLinks: this.deps.traces.listByStage(projectId, stageKey),
      latestRun: this.deps.runs.listByStage(projectId, stageKey, 1)[0] ?? null,
      canRun:
        (reverseInference || missingUpstream.length === 0) &&
        stage.status !== 'running' &&
        blocking.length === 0,
      missingUpstream,
      reverseInference,
      pendingInferredCount: stageArtifacts.filter(
        (artifact) => artifact.inferred && !artifact.inferredConfirmedAt,
      ).length,
      openNegotiations: this.deps.dialogue.findThreads(projectId, {
        type: 'negotiation',
        stageKey,
      }).filter((thread) => thread.status === 'open').length,
      openBlockingQuestions: blocking,
      materials: this.deps.materials.list(projectId, stageKey),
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

  /** 需求 Agent 应答协商：产出补充草案，不改文档（等人工确认） */
  async respondNegotiation(threadId: string): Promise<{
    thread: Awaited<ReturnType<NegotiationService['respond']>>['thread'];
    change: ChangeRequest;
    response: Awaited<ReturnType<NegotiationService['respond']>>['response'];
  }> {
    return this.deps.negotiation.respond(threadId);
  }

  /** 人工确认协商结论：采纳才升版并标记下游 stale */
  confirmNegotiation(changeRequestId: string, input: ConfirmInput): ConfirmResult {
    return this.deps.negotiation.confirm(changeRequestId, input);
  }

  /** 人工裁决升级仲裁的线程（F5 会在此之上增加仲裁 Agent 的建议） */
  resolveThread(threadId: string, input: { verdict: string; comment?: string }) {
    return this.deps.negotiation.resolveThread(threadId, input);
  }

  listNegotiations(projectId: string): Array<{
    thread: DialogueThread;
    change: ChangeRequest | null;
  }> {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');
    return this.deps.dialogue.findThreads(projectId, { type: 'negotiation' }).map((thread) => ({
      thread,
      change: this.deps.changes.findByThread(thread.id),
    }));
  }

  /**
   * 变更请求由下游发给谁：默认发往第一个必需上游（design → requirements）。
   * 立项阶段没有上游，不产生协商。
   */
  private resolveNegotiationTarget(definition: {
    key: StageKey;
    requiredUpstream: StageKey[];
  }): StageKey | null {
    const upstream = definition.requiredUpstream[0];
    if (!upstream || upstream === definition.key) return null;
    return upstream;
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
