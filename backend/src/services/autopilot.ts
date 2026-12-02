import {
  classifyApproveError,
  decideStepOutcome,
  isTerminal,
  isWaitableRunError,
  planToSteps,
  summarizeSteps,
  type AutopilotJob,
  type AutopilotJobStatus,
  type AutopilotStep,
  type OnBlocking,
} from '../domain/autopilot';
import { getStageDefinition, type StageKey } from '../domain/stages';
import type { AutopilotRepo, InterventionRepo } from '../db/autopilotRepo';
import type { ProjectRepo, StageRepo } from '../db/projectStageRepo';
import type { QuestionRepo } from '../db/workflowRepo';
import type { AnchoringService } from './anchoring';
import type { Orchestrator } from './orchestrator';
import { AppError, conflict, notFound } from '../lib/errors';

export interface AutopilotDeps {
  projects: ProjectRepo;
  stages: StageRepo;
  questions: QuestionRepo;
  jobs: AutopilotRepo;
  interventions: InterventionRepo;
  anchoring: AnchoringService;
  orchestrator: Orchestrator;
}

export interface StartJobOptions {
  targetStage?: StageKey;
  onBlocking?: OnBlocking;
  autoApprove?: boolean;
  reviewMode?: 'off' | 'record' | 'full';
}

export interface JobDetail {
  job: AutopilotJob;
  steps: AutopilotStep[];
  counts: Record<string, number>;
  /** 当前停在哪一步（等待人工时给出原因，前端可直接弹提示） */
  waiting: { step: AutopilotStep; reason: string } | null;
  pendingInterventions: number;
}

export interface StepResult {
  job: AutopilotJob;
  step: AutopilotStep | null;
  /** 这一步干了什么：advance / wait_human / skip / fail / finished */
  outcome: string;
  reason: string | null;
  finished: boolean;
}

const ACTIVE_STATUSES: readonly AutopilotJobStatus[] = ['queued', 'running', 'paused', 'blocked'];

/**
 * Autopilot 作业层（F8）。
 *
 * 职责边界：
 * - 排步：消费 F7 的补齐计划，不自己算顺序；
 * - 执行：调编排器跑阶段，按门禁结果决定"自动批准 / 停下等人"；
 * - 续跑：每步落库，重启后可从 cursor 继续。
 *
 * 不负责：生成内容（编排器 + Agent）、算计划（F7）、决定干预内容（人工经接口写入）。
 */
export class AutopilotService {
  /** 同一作业不允许两条循环并行，否则会重复执行同一步 */
  private readonly loops = new Set<string>();

  constructor(private readonly deps: AutopilotDeps) {}

  start(projectId: string, options: StartJobOptions = {}): JobDetail {
    const project = this.deps.projects.get(projectId);
    if (!project) throw notFound('项目不存在');

    const active = this.deps.jobs
      .listJobs(projectId)
      .find((job) => ACTIVE_STATUSES.includes(job.status));
    if (active) {
      throw conflict('JOB_ALREADY_ACTIVE', '该项目已有进行中的自动作业，请先完成或取消', {
        jobId: active.id,
        status: active.status,
      });
    }

    const plan = this.deps.anchoring.plan(projectId);
    assertPlanValid(plan.stages.map((stage) => stage.stageKey));
    const prepared = planToSteps(plan);
    if (prepared.steps.length === 0) {
      throw conflict('NOTHING_TO_DO', '补齐计划里没有需要执行的阶段', {
        reused: prepared.reused,
        blocked: prepared.skippedBlocked,
      });
    }

    const job = this.deps.jobs.createJob({
      projectId,
      entryMode: project.entryMode,
      anchorStage: project.anchorStage,
      targetStage: options.targetStage ?? plan.stages.at(-1)?.stageKey ?? 'deployment',
      onBlocking: options.onBlocking ?? 'pause',
      autoApprove: options.autoApprove ?? true,
      reviewMode: options.reviewMode ?? 'full',
      plan: prepared,
    });

    return this.detail(job.id);
  }

  /**
   * 后台跑完整条作业：路由层 `void run()` 后立即返回 202。
   * 每步都落库，因此进程挂了也能从 cursor 续上（§7.4）。
   */
  async run(jobId: string): Promise<JobDetail> {
    const job = this.mustGet(jobId);
    if (isTerminal(job.status)) return this.detail(jobId);
    if (this.loops.has(jobId)) {
      throw conflict('JOB_ALREADY_RUNNING', '该作业正在执行中');
    }

    this.loops.add(jobId);
    this.deps.jobs.updateJob(jobId, {
      status: 'running',
      startedAt: job.startedAt ?? new Date().toISOString(),
      blockedReason: null,
    });

    try {
      // 上限 50 步，防止异常情况下无限推进（正常 5 阶段作业远低于此）
      for (let index = 0; index < 50; index += 1) {
        const current = this.mustGet(jobId);
        if (current.status !== 'running') break;
        const result = await this.stepOnce(jobId);
        if (result.finished || result.job.status !== 'running') break;
      }
    } finally {
      this.loops.delete(jobId);
    }

    return this.detail(jobId);
  }

  /** 单步执行：给演示、调试和测试用，也让"人工点一下继续"成为可能 */
  async step(jobId: string): Promise<StepResult> {
    const job = this.mustGet(jobId);
    if (isTerminal(job.status)) {
      return { job, step: null, outcome: 'finished', reason: null, finished: true };
    }
    return this.stepOnce(jobId);
  }

  pause(jobId: string): JobDetail {
    const job = this.mustGet(jobId);
    if (isTerminal(job.status)) throw conflict('JOB_FINISHED', '作业已结束，不能暂停');
    this.deps.jobs.updateJob(jobId, { status: 'paused', blockedReason: '人工暂停' });
    return this.detail(jobId);
  }

  /** 续跑：从等待中的那一步或下一个 pending 步继续 */
  resume(jobId: string): JobDetail {
    const job = this.mustGet(jobId);
    if (isTerminal(job.status)) throw conflict('JOB_FINISHED', '作业已结束，不能继续');
    this.deps.jobs.updateJob(jobId, { status: 'running', blockedReason: null });
    return this.detail(jobId);
  }

  cancel(jobId: string): JobDetail {
    const job = this.mustGet(jobId);
    if (isTerminal(job.status)) throw conflict('JOB_FINISHED', '作业已结束，不能取消');
    this.deps.jobs.updateJob(jobId, {
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      blockedReason: '人工取消',
    });
    return this.detail(jobId);
  }

  /** 失败步骤复位后重试（是否值得重试由人判断） */
  retry(jobId: string): JobDetail {
    this.mustGet(jobId);
    for (const step of this.deps.jobs.listSteps(jobId)) {
      if (step.status === 'failed') {
        this.deps.jobs.updateStep(step.id, {
          status: 'pending',
          note: `人工重试（原失败：${step.note ?? '未知'}）`,
          finishedAt: null,
        });
      }
    }
    this.deps.jobs.updateJob(jobId, {
      status: 'running',
      error: null,
      blockedReason: null,
      finishedAt: null,
    });
    return this.detail(jobId);
  }

  detail(jobId: string): JobDetail {
    const job = this.mustGet(jobId);
    const steps = this.deps.jobs.listSteps(jobId);
    const waitingStep = steps.find((step) => step.status === 'waiting_human') ?? null;

    return {
      job,
      steps,
      counts: summarizeSteps(steps),
      waiting: waitingStep
        ? { step: waitingStep, reason: job.blockedReason ?? waitingStep.note ?? '等待人工处理' }
        : null,
      pendingInterventions: this.deps.interventions.list(job.projectId, 'pending').length,
    };
  }

  list(projectId: string): AutopilotJob[] {
    return this.deps.jobs.listJobs(projectId);
  }

  /** 进程启动时调用：把没跑完的作业捡回来（§7.4） */
  resumable(): AutopilotJob[] {
    return this.deps.jobs.listResumable();
  }

  // ---------- 内部 ----------

  private async stepOnce(jobId: string): Promise<StepResult> {
    const job = this.mustGet(jobId);

    if (job.status === 'queued' || job.status === 'paused' || job.status === 'blocked') {
      this.deps.jobs.updateJob(jobId, {
        status: 'running',
        startedAt: job.startedAt ?? new Date().toISOString(),
        blockedReason: null,
      });
    }

    // 先看有没有停在"待人工"的步骤：人工处理完后只需重新判断能否批准，不必重跑模型
    const waiting = this.deps.jobs.firstWaitingStep(jobId);
    if (waiting) {
      return this.settle(this.mustGet(jobId), waiting, true);
    }

    const next = this.deps.jobs.nextPendingStep(jobId);
    if (!next) {
      this.deps.jobs.updateJob(jobId, {
        status: 'done',
        finishedAt: new Date().toISOString(),
        blockedReason: null,
      });
      return {
        job: this.mustGet(jobId),
        step: null,
        outcome: 'finished',
        reason: '全部步骤已完成',
        finished: true,
      };
    }

    return this.execute(this.mustGet(jobId), next);
  }

  private async execute(job: AutopilotJob, step: AutopilotStep): Promise<StepResult> {
    this.deps.jobs.updateStep(step.id, {
      status: 'running',
      attempts: step.attempts + 1,
    });

    // force_skip：人工直接说"这阶段别做了"，作业层执行，不调模型
    const forced = this.deps.interventions
      .pendingFor(job.projectId, step.stageKey)
      .find((item) => item.kind === 'force_skip');
    if (forced) {
      this.deps.interventions.markApplied(forced.id);
      this.deps.jobs.updateStep(step.id, {
        status: 'skipped',
        note: '人工强制跳过',
        finishedAt: new Date().toISOString(),
      });
      this.deps.jobs.updateJob(job.id, { cursor: step.seq });
      return {
        job: this.mustGet(job.id),
        step: this.deps.jobs.getStep(step.id),
        outcome: 'skip',
        reason: '人工强制跳过该阶段',
        finished: false,
      };
    }

    try {
      const result = await this.runStageWithUpstreamRepair(job, step);
      this.deps.jobs.updateStep(step.id, { runId: result.runId });
    } catch (error) {
      return this.fail(job, step, error);
    }

    return this.settle(this.mustGet(job.id), step, false);
  }

  /**
   * 跑阶段；遇到"上游未批准"时先尝试把上游重新批准一次再重跑。
   *
   * 典型场景：人工确认需求升版 → 需求变成待批准 → 设计无法运行。
   * 这个升版是人工刚拍板的，批准它是机械动作，交给作业做比让人再点一次合理。
   * 批不动（有 high 问题 / 有阻塞问题）就如实失败，不硬闯门禁。
   */
  private async runStageWithUpstreamRepair(
    job: AutopilotJob,
    step: AutopilotStep,
  ): Promise<{ runId: string }> {
    const run = async () => {
      const result = await this.deps.orchestrator.runStage(job.projectId, step.stageKey, {
        reviewMode: job.reviewMode,
      });
      return { runId: result.run.id };
    };

    try {
      return await run();
    } catch (error) {
      const code = error instanceof AppError ? error.code : '';
      if (code !== 'UPSTREAM_NOT_APPROVED') throw error;

      const definition = getStageDefinition(step.stageKey);
      const repaired: StageKey[] = [];
      for (const upstream of definition?.requiredUpstream ?? []) {
        const stage = this.deps.stages.get(job.projectId, upstream);
        if (!stage || stage.status === 'approved') continue;
        try {
          this.deps.orchestrator.approveStage(job.projectId, upstream);
          repaired.push(upstream);
        } catch {
          // 上游自己也有门禁没过，交给上层报错
        }
      }
      if (repaired.length === 0) throw error;

      this.deps.jobs.updateStep(step.id, {
        note: `自动批准上游升版：${repaired.join('、')}`,
      });
      return await run();
    }
  }

  private async settle(
    job: AutopilotJob,
    step: AutopilotStep,
    afterHuman: boolean,
    allowRerun = true,
  ): Promise<StepResult> {
    const stageKey = step.stageKey;
    let detail = this.deps.orchestrator.getStageDetail(job.projectId, stageKey);

    const blocking = detail.openBlockingQuestions;
    const answerable = blocking.filter((question) => Boolean(question.defaultAnswer)).length;

    // assume 策略：用默认答案把阻塞问题答掉，然后重跑阶段让产物补齐（ADR Q3）
    let answered = 0;
    if (job.onBlocking === 'assume' && blocking.length > 0 && answerable === blocking.length) {
      for (const question of blocking) {
        this.deps.questions.answer(question.id, question.defaultAnswer as string);
        answered += 1;
      }
      detail = this.deps.orchestrator.getStageDetail(job.projectId, stageKey);
    }

    const outcome = decideStepOutcome({
      action: step.action,
      autoApprove: job.autoApprove,
      onBlocking: job.onBlocking,
      detail,
      answerableBlocking: answerable,
    });

    // 产物还不能批准，但阻塞问题已被答掉（人工答的或假设补的）：重跑一次再判，
    // 否则会卡在"问题没了但产物还是旧的"这种僵局里。
    const approvable = detail.stage.status === 'awaiting_approval' || detail.stage.status === 'approved';
    const humanFixed = afterHuman || answered > 0;
    if (allowRerun && humanFixed && !approvable && detail.openBlockingQuestions.length === 0) {
      try {
        const rerun = await this.runStageWithUpstreamRepair(job, step);
        this.deps.jobs.updateStep(step.id, { runId: rerun.runId });
      } catch (error) {
        return this.fail(job, step, error);
      }
      return this.settle(this.mustGet(job.id), step, afterHuman, false);
    }

    if (outcome.kind === 'wait_human') {
      this.deps.jobs.updateStep(step.id, {
        status: 'waiting_human',
        note: outcome.reason,
        finishedAt: null,
      });
      this.deps.jobs.updateJob(job.id, { status: 'blocked', blockedReason: outcome.reason });
      return {
        job: this.mustGet(job.id),
        step: this.deps.jobs.getStep(step.id),
        outcome: 'wait_human',
        reason: outcome.reason,
        finished: false,
      };
    }

    if (outcome.kind === 'skip') {
      this.deps.jobs.updateStep(step.id, {
        status: 'skipped',
        note: outcome.reason,
        finishedAt: new Date().toISOString(),
      });
      this.deps.jobs.updateJob(job.id, { cursor: step.seq });
      return {
        job: this.mustGet(job.id),
        step: this.deps.jobs.getStep(step.id),
        outcome: 'skip',
        reason: outcome.reason,
        finished: false,
      };
    }

    try {
      this.deps.orchestrator.approveStage(job.projectId, stageKey);
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'APPROVE_FAILED';
      const verdict = classifyApproveError(code);
      const reason = error instanceof Error ? error.message : String(error);

      // skip 策略下，非高风险门禁直接跳过该阶段，让作业继续走
      if (!verdict.autoApprovable && !verdict.needsHuman && job.onBlocking === 'skip') {
        this.deps.jobs.updateStep(step.id, {
          status: 'skipped',
          note: `${code}：${reason}`,
          finishedAt: new Date().toISOString(),
        });
        this.deps.jobs.updateJob(job.id, { cursor: step.seq });
        return {
          job: this.mustGet(job.id),
          step: this.deps.jobs.getStep(step.id),
          outcome: 'skip',
          reason,
          finished: false,
        };
      }

      this.deps.jobs.updateStep(step.id, {
        status: 'waiting_human',
        note: `${code}：${reason}`,
        finishedAt: null,
      });
      this.deps.jobs.updateJob(job.id, {
        status: 'blocked',
        blockedReason: verdict.autoApprovable ? reason : `${code}：${verdict.reason}`,
      });
      return {
        job: this.mustGet(job.id),
        step: this.deps.jobs.getStep(step.id),
        outcome: 'wait_human',
        reason,
        finished: false,
      };
    }

    this.deps.jobs.updateStep(step.id, {
      status: 'done',
      note: afterHuman ? '人工处理后自动批准' : '执行并自动批准',
      finishedAt: new Date().toISOString(),
    });
    this.deps.jobs.updateJob(job.id, { cursor: step.seq, status: 'running', blockedReason: null });

    return {
      job: this.mustGet(job.id),
      step: this.deps.jobs.getStep(step.id),
      outcome: 'advance',
      reason: null,
      finished: false,
    };
  }

  private fail(job: AutopilotJob, step: AutopilotStep, error: unknown): StepResult {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AppError ? error.code : 'STEP_FAILED';

    // 门禁类错误不是故障，是"等你处理"：标 blocked 让人看得懂该做什么
    if (isWaitableRunError(code)) {
      this.deps.jobs.updateStep(step.id, {
        status: 'waiting_human',
        note: `${code}：${message}`,
        finishedAt: null,
      });
      this.deps.jobs.updateJob(job.id, {
        status: 'blocked',
        blockedReason: `${code}：${message}`,
      });
      return {
        job: this.mustGet(job.id),
        step: this.deps.jobs.getStep(step.id),
        outcome: 'wait_human',
        reason: message,
        finished: false,
      };
    }

    this.deps.jobs.updateStep(step.id, {
      status: 'failed',
      note: `${code}：${message}`,
      finishedAt: new Date().toISOString(),
    });
    this.deps.jobs.updateJob(job.id, { status: 'failed', error: `${code}：${message}` });
    return {
      job: this.mustGet(job.id),
      step: this.deps.jobs.getStep(step.id),
      outcome: 'fail',
      reason: message,
      finished: false,
    };
  }

  private mustGet(jobId: string): AutopilotJob {
    const job = this.deps.jobs.getJob(jobId);
    if (!job) throw notFound(`作业不存在：${jobId}`);
    return job;
  }
}

/** 启动前自检：计划里不能出现未知阶段（锚点配错时早点报错） */
export function assertPlanValid(stageKeys: StageKey[]): void {
  for (const key of stageKeys) {
    if (!getStageDefinition(key)) {
      throw conflict('PLAN_INVALID', `补齐计划中出现未知阶段：${key}`);
    }
  }
}
