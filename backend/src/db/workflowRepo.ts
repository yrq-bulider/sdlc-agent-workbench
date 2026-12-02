import type { QuestionDraft, TraceLink } from '../domain/schemas';
import type { NegotiationResponse } from '../domain/negotiation';
import type { StageKey } from '../domain/stages';
import type {
  ChangeRequest,
  ImpactResult,
  Question,
  ReviewIssue,
  ReviewIssueInput,
  Run,
  TraceLinkRecord,
} from '../domain/types';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';

interface QuestionRow {
  id: string;
  code: string;
  project_id: string;
  stage_key: string;
  text: string;
  why: string;
  blocking: number;
  options_json: string;
  default_answer: string | null;
  answer: string | null;
  status: string;
  created_at: string;
  answered_at: string | null;
}

interface TraceRow {
  id: string;
  project_id: string;
  stage_key: string;
  from_node: string;
  to_node: string;
  relation: string;
  created_at: string;
}

interface RunRow {
  id: string;
  project_id: string;
  stage_key: string;
  agent: string;
  status: string;
  model: string;
  input_json: string;
  output_json: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  created_at: string;
  finished_at: string | null;
}

interface ReviewRow {
  id: string;
  project_id: string;
  stage_key: string;
  run_id: string;
  severity: string;
  message: string;
  location: string;
  suggestion: string;
  resolved: number;
  created_at: string;
}

interface ChangeRow {
  id: string;
  project_id: string;
  description: string;
  reason: string | null;
  impact_json: string | null;
  status: string;
  thread_id: string | null;
  source: string | null;
  origin_stage: string | null;
  response_json: string | null;
  created_at: string;
  updated_at: string;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    code: row.code,
    projectId: row.project_id,
    stageKey: row.stage_key as StageKey,
    text: row.text,
    why: row.why,
    blocking: Boolean(row.blocking),
    options: parseJson<string[]>(row.options_json, []),
    defaultAnswer: row.default_answer,
    answer: row.answer,
    status: row.status as Question['status'],
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  };
}

function mapRun(row: RunRow): Run {
  return {
    id: row.id,
    projectId: row.project_id,
    stageKey: row.stage_key as StageKey,
    agent: row.agent,
    status: row.status as Run['status'],
    model: row.model,
    input: parseJson<unknown>(row.input_json, {}),
    output: parseJson<unknown>(row.output_json, null),
    error: row.error,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

function mapReview(row: ReviewRow): ReviewIssue {
  return {
    id: row.id,
    projectId: row.project_id,
    stageKey: row.stage_key as StageKey,
    runId: row.run_id,
    severity: row.severity as ReviewIssue['severity'],
    message: row.message,
    location: row.location,
    suggestion: row.suggestion,
    resolved: Boolean(row.resolved),
    createdAt: row.created_at,
  };
}

function mapChange(row: ChangeRow): ChangeRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    description: row.description,
    reason: row.reason,
    impact: parseJson<ImpactResult | null>(row.impact_json, null),
    source: (row.source as ChangeRequest['source']) ?? 'manual',
    originStage: (row.origin_stage as StageKey | null) ?? null,
    threadId: row.thread_id,
    response: parseJson<NegotiationResponse | null>(row.response_json, null),
    status: row.status as ChangeRequest['status'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class QuestionRepo {
  constructor(private readonly db: Database) {}

  listByStage(projectId: string, stageKey: StageKey): Question[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM questions
         WHERE project_id = ? AND stage_key = ?
         ORDER BY created_at ASC`,
      )
      .all(projectId, stageKey) as unknown as QuestionRow[];
    return rows.map(mapQuestion);
  }

  getById(id: string): Question | null {
    const row = this.db.raw
      .prepare('SELECT * FROM questions WHERE id = ?')
      .get(id) as unknown as QuestionRow | undefined;
    return row ? mapQuestion(row) : null;
  }

  openBlocking(projectId: string, stageKey: StageKey): Question[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM questions
         WHERE project_id = ? AND stage_key = ? AND status = 'open' AND blocking = 1
         ORDER BY created_at ASC`,
      )
      .all(projectId, stageKey) as unknown as QuestionRow[];
    return rows.map(mapQuestion);
  }

  answeredByStage(projectId: string, stageKey: StageKey): Question[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM questions
         WHERE project_id = ? AND stage_key = ? AND status = 'answered'
         ORDER BY answered_at ASC`,
      )
      .all(projectId, stageKey) as unknown as QuestionRow[];
    return rows.map(mapQuestion);
  }

  upsertMany(
    projectId: string,
    stageKey: StageKey,
    drafts: QuestionDraft[],
  ): Question[] {
    const timestamp = nowIso();
    const result: Question[] = [];

    for (const draft of drafts) {
      const existing = this.db.raw
        .prepare(
          `SELECT * FROM questions WHERE project_id = ? AND stage_key = ? AND text = ?`,
        )
        .get(projectId, stageKey, draft.text) as unknown as QuestionRow | undefined;

      if (existing) {
        this.db.raw
          .prepare(
            `UPDATE questions
             SET why = ?, blocking = ?, options_json = ?, default_answer = ?
             WHERE id = ?`,
          )
          .run(
            draft.why,
            draft.blocking ? 1 : 0,
            JSON.stringify(draft.options),
            draft.defaultAnswer ?? null,
            existing.id,
          );
        const updated = this.getById(existing.id);
        if (updated) result.push(updated);
      } else {
        const id = newId();
        const code = draft.id || `Q-${stageKey.toUpperCase()}-${Date.now()}`;
        this.db.raw
          .prepare(
            `INSERT INTO questions
              (id, code, project_id, stage_key, text, why, blocking, options_json, default_answer, answer, status, created_at, answered_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'open', ?, NULL)`,
          )
          .run(
            id,
            code,
            projectId,
            stageKey,
            draft.text,
            draft.why,
            draft.blocking ? 1 : 0,
            JSON.stringify(draft.options),
            draft.defaultAnswer ?? null,
            timestamp,
          );
        const created = this.getById(id);
        if (created) result.push(created);
      }
    }

    return result;
  }

  answer(id: string, answer: string): Question | null {
    const existing = this.getById(id);
    if (!existing) return null;
    this.db.raw
      .prepare(
        `UPDATE questions
         SET answer = ?, status = 'answered', answered_at = ?
         WHERE id = ?`,
      )
      .run(answer, nowIso(), id);
    return this.getById(id);
  }
}

export class TraceRepo {
  constructor(private readonly db: Database) {}

  replaceForStage(projectId: string, stageKey: StageKey, links: TraceLink[]): void {
    this.db.raw
      .prepare('DELETE FROM trace_links WHERE project_id = ? AND stage_key = ?')
      .run(projectId, stageKey);

    const insert = this.db.raw.prepare(
      `INSERT OR IGNORE INTO trace_links
        (id, project_id, stage_key, from_node, to_node, relation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const timestamp = nowIso();
    for (const link of links) {
      insert.run(
        newId(),
        projectId,
        stageKey,
        link.from,
        link.to,
        link.relation,
        timestamp,
      );
    }
  }

  listByProject(projectId: string): TraceLinkRecord[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM trace_links WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as unknown as TraceRow[];
    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      stageKey: row.stage_key as StageKey,
      from: row.from_node,
      to: row.to_node,
      relation: row.relation as TraceLink['relation'],
      createdAt: row.created_at,
    }));
  }

  listByStage(projectId: string, stageKey: StageKey): TraceLinkRecord[] {
    return this.listByProject(projectId).filter((link) => link.stageKey === stageKey);
  }
}

export class RunRepo {
  constructor(private readonly db: Database) {}

  create(input: {
    projectId: string;
    stageKey: StageKey;
    agent: string;
    model: string;
    input: unknown;
  }): Run {
    const run: Run = {
      id: newId(),
      projectId: input.projectId,
      stageKey: input.stageKey,
      agent: input.agent,
      status: 'running',
      model: input.model,
      input: input.input,
      output: null,
      error: null,
      inputTokens: 0,
      outputTokens: 0,
      createdAt: nowIso(),
      finishedAt: null,
    };
    this.db.raw
      .prepare(
        `INSERT INTO runs
          (id, project_id, stage_key, agent, status, model, input_json, output_json, error, input_tokens, output_tokens, created_at, finished_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?, NULL, NULL, 0, 0, ?, NULL)`,
      )
      .run(
        run.id,
        run.projectId,
        run.stageKey,
        run.agent,
        run.model,
        JSON.stringify(run.input),
        run.createdAt,
      );
    return run;
  }

  finish(
    id: string,
    input: {
      output?: unknown;
      error?: string;
      inputTokens?: number;
      outputTokens?: number;
      /** 实际使用的模型（F6：路由后可能与创建时记录的不同，例如阶段覆盖） */
      model?: string;
    },
  ): Run | null {
    this.db.raw
      .prepare(
        `UPDATE runs
         SET status = ?, output_json = ?, error = ?, input_tokens = ?, output_tokens = ?,
             model = COALESCE(?, model), finished_at = ?
         WHERE id = ?`,
      )
      .run(
        input.error ? 'failed' : 'succeeded',
        input.output === undefined ? null : JSON.stringify(input.output),
        input.error ?? null,
        input.inputTokens ?? 0,
        input.outputTokens ?? 0,
        input.model ?? null,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  get(id: string): Run | null {
    const row = this.db.raw
      .prepare('SELECT * FROM runs WHERE id = ?')
      .get(id) as unknown as RunRow | undefined;
    return row ? mapRun(row) : null;
  }

  listByStage(projectId: string, stageKey: StageKey, limit = 20): Run[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM runs
         WHERE project_id = ? AND stage_key = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, stageKey, limit) as unknown as RunRow[];
    return rows.map(mapRun);
  }
}

export class ReviewRepo {
  constructor(private readonly db: Database) {}

  replaceForStage(
    projectId: string,
    stageKey: StageKey,
    runId: string,
    issues: ReviewIssueInput[],
  ): void {
    this.db.raw
      .prepare('DELETE FROM reviews WHERE project_id = ? AND stage_key = ?')
      .run(projectId, stageKey);
    const insert = this.db.raw.prepare(
      `INSERT INTO reviews
        (id, project_id, stage_key, run_id, severity, message, location, suggestion, resolved, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    const timestamp = nowIso();
    for (const issue of issues) {
      insert.run(
        newId(),
        projectId,
        stageKey,
        runId,
        issue.severity,
        issue.message,
        issue.location,
        issue.suggestion,
        timestamp,
      );
    }
  }

  listByStage(projectId: string, stageKey: StageKey): ReviewIssue[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM reviews
         WHERE project_id = ? AND stage_key = ?
         ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at ASC`,
      )
      .all(projectId, stageKey) as unknown as ReviewRow[];
    return rows.map(mapReview);
  }
}

export class ChangeRepo {
  constructor(private readonly db: Database) {}

  create(input: {
    projectId: string;
    description: string;
    reason?: string;
    impact: ImpactResult;
    source?: 'manual' | 'agent';
    originStage?: StageKey;
    threadId?: string;
    status?: ChangeRequest['status'];
  }): ChangeRequest {
    const timestamp = nowIso();
    const id = newId();
    this.db.raw
      .prepare(
        `INSERT INTO change_requests
          (id, project_id, description, reason, impact_json, status, thread_id, source, origin_stage, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.description,
        input.reason ?? null,
        JSON.stringify(input.impact),
        input.status ?? 'analyzed',
        input.threadId ?? null,
        input.source ?? 'manual',
        input.originStage ?? null,
        timestamp,
        timestamp,
      );
    return this.get(id) as ChangeRequest;
  }

  get(id: string): ChangeRequest | null {
    const row = this.db.raw
      .prepare('SELECT * FROM change_requests WHERE id = ?')
      .get(id) as unknown as ChangeRow | undefined;
    return row ? mapChange(row) : null;
  }

  listByProject(projectId: string): ChangeRequest[] {
    const rows = this.db.raw
      .prepare(
        'SELECT * FROM change_requests WHERE project_id = ? ORDER BY created_at DESC',
      )
      .all(projectId) as unknown as ChangeRow[];
    return rows.map(mapChange);
  }

  findByThread(threadId: string): ChangeRequest | null {
    const row = this.db.raw
      .prepare('SELECT * FROM change_requests WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(threadId) as unknown as ChangeRow | undefined;
    return row ? mapChange(row) : null;
  }

  /** 同源同类变更是否已存在（避免同一阶段重复跑时刷出一堆相同变更请求） */  findOpenByOrigin(
    projectId: string,
    originStage: StageKey,
    description: string,
  ): ChangeRequest | null {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM change_requests
         WHERE project_id = ? AND origin_stage = ? AND description = ?
           AND status IN ('proposed', 'answered')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(projectId, originStage, description) as unknown as ChangeRow | undefined;
    return row ? mapChange(row) : null;
  }

  /**
   * 同源同类变更的最近一条（含已结案）。
   * 自动作业会反复重跑同一阶段，只按 open 去重的话，
   * 一处已经拍过板的缺口每次重跑都会重新开一条协商，作业永远走不到批准。
   */
  findLatestByOrigin(
    projectId: string,
    originStage: StageKey,
    description: string,
  ): ChangeRequest | null {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM change_requests
         WHERE project_id = ? AND origin_stage = ? AND description = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(projectId, originStage, description) as unknown as ChangeRow | undefined;
    return row ? mapChange(row) : null;
  }

  updateImpact(id: string, impact: ImpactResult): ChangeRequest | null {
    this.db.raw
      .prepare(
        `UPDATE change_requests SET impact_json = ?, status = 'analyzed', updated_at = ? WHERE id = ?`,
      )
      .run(JSON.stringify(impact), nowIso(), id);
    return this.get(id);
  }

  /** 需求 Agent 给出补充草案：先入库，等人工确认（ADR C2 不允许自动升版） */
  setResponse(id: string, response: NegotiationResponse): ChangeRequest | null {
    this.db.raw
      .prepare(
        `UPDATE change_requests
         SET response_json = ?, status = 'answered', updated_at = ?
         WHERE id = ?`,
      )
      .run(JSON.stringify(response), nowIso(), id);
    return this.get(id);
  }

  setStatus(id: string, status: ChangeRequest['status']): ChangeRequest | null {
    this.db.raw
      .prepare('UPDATE change_requests SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, nowIso(), id);
    return this.get(id);
  }

  markApplied(id: string): ChangeRequest | null {
    return this.setStatus(id, 'applied');
  }
}
