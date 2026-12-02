import type {
  AutopilotJob,
  AutopilotJobStatus,
  AutopilotStep,
  AutopilotStepAction,
  AutopilotStepStatus,
  Intervention,
  InterventionKind,
  InterventionStatus,
  OnBlocking,
  PlanToStepsResult,
} from '../domain/autopilot';
import type { StageKey } from '../domain/stages';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';

interface JobRow {
  id: string;
  project_id: string;
  entry_mode: string;
  anchor_stage: string | null;
  target_stage: string;
  status: string;
  on_blocking: string;
  auto_approve: number | null;
  review_mode: string | null;
  blocked_reason: string | null;
  plan_json: string;
  cursor: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface StepRow {
  id: string;
  job_id: string;
  seq: number;
  stage_key: string;
  action: string;
  status: string;
  run_id: string | null;
  attempts: number;
  note: string | null;
  created_at: string;
  finished_at: string | null;
}

interface InterventionRow {
  id: string;
  project_id: string;
  job_id: string | null;
  stage_key: string | null;
  kind: string;
  payload_json: string;
  status: string;
  applied_at: string | null;
  created_at: string;
}

function parsePlan(value: string): AutopilotJob['plan'] {
  try {
    const parsed = JSON.parse(value) as AutopilotJob['plan'];
    return {
      steps: parsed.steps ?? [],
      skippedBlocked: parsed.skippedBlocked ?? [],
      reused: parsed.reused ?? [],
      plannedAt: parsed.plannedAt ?? '',
      anchorStage: parsed.anchorStage ?? null,
    };
  } catch {
    return { steps: [], skippedBlocked: [], reused: [], plannedAt: '', anchorStage: null };
  }
}

function mapJob(row: JobRow): AutopilotJob {
  return {
    id: row.id,
    projectId: row.project_id,
    entryMode: row.entry_mode,
    anchorStage: (row.anchor_stage as StageKey | null) ?? null,
    targetStage: row.target_stage as StageKey,
    status: row.status as AutopilotJobStatus,
    onBlocking: row.on_blocking as OnBlocking,
    autoApprove: Number(row.auto_approve ?? 1) === 1,
    reviewMode: (row.review_mode as AutopilotJob['reviewMode']) ?? 'full',
    blockedReason: row.blocked_reason,
    plan: parsePlan(row.plan_json),
    cursor: row.cursor,
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function mapStep(row: StepRow): AutopilotStep {
  return {
    id: row.id,
    jobId: row.job_id,
    seq: row.seq,
    stageKey: row.stage_key as StageKey,
    action: row.action as AutopilotStepAction,
    status: row.status as AutopilotStepStatus,
    runId: row.run_id,
    attempts: row.attempts,
    note: row.note,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

function mapIntervention(row: InterventionRow): Intervention {
  return {
    id: row.id,
    projectId: row.project_id,
    jobId: row.job_id,
    stageKey: (row.stage_key as StageKey | null) ?? null,
    kind: row.kind as InterventionKind,
    payload: (() => {
      try {
        return JSON.parse(row.payload_json);
      } catch {
        return {};
      }
    })(),
    status: row.status as InterventionStatus,
    appliedAt: row.applied_at,
    createdAt: row.created_at,
  };
}

export interface CreateJobInput {
  projectId: string;
  entryMode: string;
  anchorStage: StageKey | null;
  targetStage: StageKey;
  onBlocking: OnBlocking;
  autoApprove: boolean;
  reviewMode: AutopilotJob['reviewMode'];
  plan: PlanToStepsResult;
}

export class AutopilotRepo {
  constructor(private readonly db: Database) {}

  createJob(input: CreateJobInput): AutopilotJob {
    const timestamp = nowIso();
    const jobId = newId();
    const planPayload = {
      ...input.plan,
      plannedAt: timestamp,
      anchorStage: input.anchorStage,
    };
    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO autopilot_jobs
            (id, project_id, entry_mode, anchor_stage, target_stage, status, on_blocking,
             auto_approve, review_mode, blocked_reason, plan_json, cursor, error,
             created_at, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, NULL, ?, 0, NULL, ?, NULL, NULL)`,
        )
        .run(
          jobId,
          input.projectId,
          input.entryMode,
          input.anchorStage,
          input.targetStage,
          input.onBlocking,
          input.autoApprove ? 1 : 0,
          input.reviewMode,
          JSON.stringify(planPayload),
          timestamp,
        );

      const insertStep = this.db.raw.prepare(
        `INSERT INTO autopilot_steps
          (id, job_id, seq, stage_key, action, status, run_id, attempts, note, created_at, finished_at)
         VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, ?, ?, NULL)`,
      );
      for (const step of input.plan.steps) {
        insertStep.run(
          newId(),
          jobId,
          step.seq,
          step.stageKey,
          step.action,
          step.reason,
          timestamp,
        );
      }
    });

    return this.getJob(jobId) as AutopilotJob;
  }

  getJob(id: string): AutopilotJob | null {
    const row = this.db.raw
      .prepare('SELECT * FROM autopilot_jobs WHERE id = ?')
      .get(id) as unknown as JobRow | undefined;
    return row ? mapJob(row) : null;
  }

  listJobs(projectId: string): AutopilotJob[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM autopilot_jobs WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as unknown as JobRow[];
    return rows.map(mapJob);
  }

  /** 可续跑的作业：进程重启后据此恢复（§7.4） */
  listResumable(): AutopilotJob[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM autopilot_jobs
         WHERE status IN ('queued', 'running', 'paused', 'blocked')
         ORDER BY created_at ASC`,
      )
      .all() as unknown as JobRow[];
    return rows.map(mapJob);
  }

  updateJob(
    id: string,
    patch: {
      status?: AutopilotJobStatus;
      cursor?: number;
      error?: string | null;
      blockedReason?: string | null;
      startedAt?: string | null;
      finishedAt?: string | null;
    },
  ): AutopilotJob | null {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      values.push(patch.status);
    }
    if (patch.cursor !== undefined) {
      sets.push('cursor = ?');
      values.push(patch.cursor);
    }
    if (patch.error !== undefined) {
      sets.push('error = ?');
      values.push(patch.error);
    }
    if (patch.blockedReason !== undefined) {
      sets.push('blocked_reason = ?');
      values.push(patch.blockedReason);
    }
    if (patch.startedAt !== undefined) {
      sets.push('started_at = ?');
      values.push(patch.startedAt);
    }
    if (patch.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      values.push(patch.finishedAt);
    }
    if (sets.length > 0) {
      this.db.raw
        .prepare(`UPDATE autopilot_jobs SET ${sets.join(', ')} WHERE id = ?`)
        .run(...values, id);
    }
    return this.getJob(id);
  }

  listSteps(jobId: string): AutopilotStep[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM autopilot_steps WHERE job_id = ? ORDER BY seq ASC')
      .all(jobId) as unknown as StepRow[];
    return rows.map(mapStep);
  }

  getStep(id: string): AutopilotStep | null {
    const row = this.db.raw
      .prepare('SELECT * FROM autopilot_steps WHERE id = ?')
      .get(id) as unknown as StepRow | undefined;
    return row ? mapStep(row) : null;
  }

  /** 下一个待执行步骤（按 seq 顺序，跳过已结束的） */
  nextPendingStep(jobId: string): AutopilotStep | null {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM autopilot_steps
         WHERE job_id = ? AND status = 'pending'
         ORDER BY seq ASC LIMIT 1`,
      )
      .get(jobId) as unknown as StepRow | undefined;
    return row ? mapStep(row) : null;
  }

  /** 停在待人工确认的步骤（resume 时优先看它） */
  firstWaitingStep(jobId: string): AutopilotStep | null {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM autopilot_steps
         WHERE job_id = ? AND status = 'waiting_human'
         ORDER BY seq ASC LIMIT 1`,
      )
      .get(jobId) as unknown as StepRow | undefined;
    return row ? mapStep(row) : null;
  }

  updateStep(
    id: string,
    patch: {
      status?: AutopilotStepStatus;
      runId?: string | null;
      attempts?: number;
      note?: string | null;
      finishedAt?: string | null;
    },
  ): AutopilotStep | null {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      values.push(patch.status);
    }
    if (patch.runId !== undefined) {
      sets.push('run_id = ?');
      values.push(patch.runId);
    }
    if (patch.attempts !== undefined) {
      sets.push('attempts = ?');
      values.push(patch.attempts);
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      values.push(patch.note);
    }
    if (patch.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      values.push(patch.finishedAt);
    }
    if (sets.length > 0) {
      this.db.raw
        .prepare(`UPDATE autopilot_steps SET ${sets.join(', ')} WHERE id = ?`)
        .run(...values, id);
    }
    return this.getStep(id);
  }
}

export interface CreateInterventionInput {
  projectId: string;
  jobId?: string | null;
  stageKey?: StageKey | null;
  kind: InterventionKind;
  payload: Intervention['payload'];
}

export class InterventionRepo {
  constructor(private readonly db: Database) {}

  create(input: CreateInterventionInput): Intervention {
    const id = newId();
    this.db.raw
      .prepare(
        `INSERT INTO interventions
          (id, project_id, job_id, stage_key, kind, payload_json, status, applied_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.jobId ?? null,
        input.stageKey ?? null,
        input.kind,
        JSON.stringify(input.payload ?? {}),
        nowIso(),
      );
    return this.get(id) as Intervention;
  }

  get(id: string): Intervention | null {
    const row = this.db.raw
      .prepare('SELECT * FROM interventions WHERE id = ?')
      .get(id) as unknown as InterventionRow | undefined;
    return row ? mapIntervention(row) : null;
  }

  list(projectId: string, status?: InterventionStatus): Intervention[] {
    const rows = status
      ? (this.db.raw
          .prepare(
            `SELECT * FROM interventions WHERE project_id = ? AND status = ?
             ORDER BY created_at ASC`,
          )
          .all(projectId, status) as unknown as InterventionRow[])
      : (this.db.raw
          .prepare('SELECT * FROM interventions WHERE project_id = ? ORDER BY created_at ASC')
          .all(projectId) as unknown as InterventionRow[]);
    return rows.map(mapIntervention);
  }

  /**
   * 取某个阶段该消费的待处理干预：
   * 未绑定阶段的（全局）对本阶段之前的全部阶段生效，绑定了阶段的只对自身生效。
   */
  pendingFor(projectId: string, stageKey: StageKey): Intervention[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM interventions
         WHERE project_id = ? AND status = 'pending'
           AND (stage_key IS NULL OR stage_key = ?)
         ORDER BY created_at ASC`,
      )
      .all(projectId, stageKey) as unknown as InterventionRow[];
    return rows.map(mapIntervention);
  }

  markApplied(id: string): Intervention | null {
    this.db.raw
      .prepare(`UPDATE interventions SET status = 'applied', applied_at = ? WHERE id = ?`)
      .run(nowIso(), id);
    return this.get(id);
  }

  reject(id: string): Intervention | null {
    this.db.raw.prepare(`UPDATE interventions SET status = 'rejected' WHERE id = ?`).run(id);
    return this.get(id);
  }
}
