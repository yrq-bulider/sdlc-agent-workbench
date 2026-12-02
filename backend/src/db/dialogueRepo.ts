import type {
  AgentKey,
  AgentMessage,
  AppendMessageInput,
  DialogueThread,
  MessageKind,
  ThreadStatus,
  ThreadType,
} from '../domain/dialogue';
import type { StageKey } from '../domain/stages';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';

interface ThreadRow {
  id: string;
  project_id: string;
  stage_key: string;
  target_stage: string | null;
  type: string;
  status: string;
  round: number;
  max_rounds: number;
  subject: string;
  artifact_id: string | null;
  summary: string;
  summary_until_seq: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  project_id: string;
  thread_id: string;
  stage_key: string;
  run_id: string | null;
  seq: number;
  from_agent: string;
  to_agent: string;
  kind: string;
  round: number;
  content: string;
  payload_json: string;
  token_estimate: number;
  in_window: number;
  created_at: string;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapThread(row: ThreadRow): DialogueThread {
  return {
    id: row.id,
    projectId: row.project_id,
    stageKey: row.stage_key as StageKey,
    targetStage: (row.target_stage as StageKey | null) ?? null,
    type: row.type as ThreadType,
    status: row.status as ThreadStatus,
    round: Number(row.round),
    maxRounds: Number(row.max_rounds),
    subject: row.subject,
    artifactId: row.artifact_id,
    summary: row.summary,
    summaryUntilSeq: Number(row.summary_until_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: MessageRow): AgentMessage {
  return {
    id: row.id,
    projectId: row.project_id,
    threadId: row.thread_id,
    stageKey: row.stage_key as StageKey,
    runId: row.run_id,
    seq: Number(row.seq),
    from: row.from_agent as AgentKey,
    to: row.to_agent as AgentKey,
    kind: row.kind as MessageKind,
    round: Number(row.round),
    content: row.content,
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    tokenEstimate: Number(row.token_estimate),
    inWindow: Boolean(row.in_window),
    createdAt: row.created_at,
  };
}

/** 粗估 token：中文约 1 字 1 token，拉丁字符约 4 字 1 token */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const rest = text.length - cjk;
  return Math.ceil(cjk + rest / 4);
}

export class DialogueRepo {
  constructor(private readonly db: Database) {}

  createThread(input: {
    projectId: string;
    stageKey: StageKey;
    targetStage?: StageKey | null;
    type: ThreadType;
    subject?: string;
    artifactId?: string | null;
    maxRounds?: number;
  }): DialogueThread {
    const timestamp = nowIso();
    const id = newId();
    this.db.raw
      .prepare(
        `INSERT INTO dialogue_threads
          (id, project_id, stage_key, target_stage, type, status, round, max_rounds, subject, artifact_id, summary, summary_until_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?, ?, '', 0, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.stageKey,
        input.targetStage ?? null,
        input.type,
        input.maxRounds ?? 2,
        input.subject ?? '',
        input.artifactId ?? null,
        timestamp,
        timestamp,
      );
    return this.getThread(id) as DialogueThread;
  }

  getThread(id: string): DialogueThread | null {
    const row = this.db.raw
      .prepare('SELECT * FROM dialogue_threads WHERE id = ?')
      .get(id) as unknown as ThreadRow | undefined;
    return row ? mapThread(row) : null;
  }

  listThreads(projectId: string, filter: { stageKey?: string; type?: string } = {}): DialogueThread[] {
    const conditions = ['project_id = ?'];
    const params: string[] = [projectId];
    if (filter.stageKey) {
      conditions.push('stage_key = ?');
      params.push(filter.stageKey);
    }
    if (filter.type) {
      conditions.push('type = ?');
      params.push(filter.type);
    }
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM dialogue_threads
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at ASC`,
      )
      .all(...params) as unknown as ThreadRow[];
    return rows.map(mapThread);
  }

  /** 按类型/状态/被请求方过滤，供门禁与协商列表使用 */
  findThreads(
    projectId: string,
    filter: {
      type?: ThreadType;
      status?: ThreadStatus;
      targetStage?: StageKey;
      stageKey?: StageKey;
    } = {},
  ): DialogueThread[] {
    const conditions = ['project_id = ?'];
    const params: string[] = [projectId];
    if (filter.type) {
      conditions.push('type = ?');
      params.push(filter.type);
    }
    if (filter.status) {
      conditions.push('status = ?');
      params.push(filter.status);
    }
    if (filter.targetStage) {
      conditions.push('target_stage = ?');
      params.push(filter.targetStage);
    }
    if (filter.stageKey) {
      conditions.push('stage_key = ?');
      params.push(filter.stageKey);
    }
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM dialogue_threads
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at ASC`,
      )
      .all(...params) as unknown as ThreadRow[];
    return rows.map(mapThread);
  }

  /**
   * 升级仲裁的线程是否已被**人工**裁决（ADR D2：AI 裁决不自动生效）。
   * 仲裁 Agent 的 verdict 只是建议，不计入；必须是人发出的 verdict/accept，
   * 且时间点在最后一次 escalate 之后。
   */
  hasResolution(threadId: string): boolean {
    const row = this.db.raw
      .prepare(
        `SELECT COUNT(*) AS total FROM agent_messages
         WHERE thread_id = ?
           AND from_agent = 'human'
           AND kind IN ('verdict', 'accept')
           AND seq > COALESCE((
             SELECT MAX(seq) FROM agent_messages WHERE thread_id = ? AND kind = 'escalate'
           ), 0)`,
      )
      .get(threadId, threadId) as unknown as { total: number };
    return Number(row.total) > 0;
  }

  /** 取线程里最后一条满足条件的消息（用于定位 escalate / 仲裁建议） */
  lastMessage(
    threadId: string,
    filter: { kind?: MessageKind; from?: AgentKey } = {},
  ): AgentMessage | null {
    const conditions = ['thread_id = ?'];
    const params: string[] = [threadId];
    if (filter.kind) {
      conditions.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.from) {
      conditions.push('from_agent = ?');
      params.push(filter.from);
    }
    const row = this.db.raw
      .prepare(
        `SELECT * FROM agent_messages
         WHERE ${conditions.join(' AND ')}
         ORDER BY seq DESC
         LIMIT 1`,
      )
      .get(...params) as unknown as MessageRow | undefined;
    return row ? mapMessage(row) : null;
  }

  updateThread(
    id: string,
    patch: {
      status?: ThreadStatus;
      round?: number;
      summary?: string;
      summaryUntilSeq?: number;
    },
  ): DialogueThread | null {
    const existing = this.getThread(id);
    if (!existing) return null;
    this.db.raw
      .prepare(
        `UPDATE dialogue_threads
         SET status = ?, round = ?, summary = ?, summary_until_seq = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        patch.round ?? existing.round,
        patch.summary ?? existing.summary,
        patch.summaryUntilSeq ?? existing.summaryUntilSeq,
        nowIso(),
        id,
      );
    return this.getThread(id);
  }

  appendMessage(input: AppendMessageInput): AgentMessage {
    const timestamp = nowIso();
    const id = newId();
    const payload = input.payload ?? {};
    const content = input.content ?? '';
    const tokenEstimate = estimateTokens(content) + estimateTokens(JSON.stringify(payload));

    // 同一事务内取 seq 并写入，避免并发下 seq 冲突
    return this.db.transaction(() => {
      const row = this.db.raw
        .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM agent_messages WHERE thread_id = ?')
        .get(input.threadId) as unknown as { max_seq: number };
      const seq = Number(row.max_seq) + 1;
      this.db.raw
        .prepare(
          `INSERT INTO agent_messages
            (id, project_id, thread_id, stage_key, run_id, seq, from_agent, to_agent, kind, round, content, payload_json, token_estimate, in_window, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          id,
          input.projectId,
          input.threadId,
          input.stageKey,
          input.runId ?? null,
          seq,
          input.from,
          input.to,
          input.kind,
          input.round ?? 1,
          content,
          JSON.stringify(payload),
          tokenEstimate,
          timestamp,
        );
      return this.getMessage(id) as AgentMessage;
    });
  }

  getMessage(id: string): AgentMessage | null {
    const row = this.db.raw
      .prepare('SELECT * FROM agent_messages WHERE id = ?')
      .get(id) as unknown as MessageRow | undefined;
    return row ? mapMessage(row) : null;
  }

  listMessages(threadId: string): AgentMessage[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM agent_messages WHERE thread_id = ? ORDER BY seq ASC')
      .all(threadId) as unknown as MessageRow[];
    return rows.map(mapMessage);
  }

  /** 窗口内消息：按 seq 升序，最多 limit 条（取最近的） */
  listWindowMessages(threadId: string, limit: number): AgentMessage[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM agent_messages
         WHERE thread_id = ? AND in_window = 1
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(threadId, limit) as unknown as MessageRow[];
    return rows.map(mapMessage).reverse();
  }

  countInWindow(threadId: string): number {
    const row = this.db.raw
      .prepare(
        'SELECT COUNT(*) AS total FROM agent_messages WHERE thread_id = ? AND in_window = 1',
      )
      .get(threadId) as unknown as { total: number };
    return Number(row.total);
  }

  /** 已被压缩进摘要的消息条数（不含 summary 占位行） */
  countCompacted(threadId: string): number {
    const row = this.db.raw
      .prepare(
        `SELECT COUNT(*) AS total FROM agent_messages
         WHERE thread_id = ? AND in_window = 0 AND kind <> 'summary'`,
      )
      .get(threadId) as unknown as { total: number };
    return Number(row.total);
  }

  /** 取窗口外溢出的最旧消息（按 seq 升序） */
  listOverflowMessages(threadId: string, overflow: number): AgentMessage[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM agent_messages
         WHERE thread_id = ? AND in_window = 1
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(threadId, overflow) as unknown as MessageRow[];
    return rows.map(mapMessage);
  }

  markOutOfWindow(ids: string[]): void {
    if (ids.length === 0) return;
    const statement = this.db.raw.prepare(
      'UPDATE agent_messages SET in_window = 0 WHERE id = ?',
    );
    for (const id of ids) statement.run(id);
  }

  listByProject(projectId: string, stageKey?: string): AgentMessage[] {
    const rows = stageKey
      ? (this.db.raw
          .prepare(
            `SELECT * FROM agent_messages
             WHERE project_id = ? AND stage_key = ?
             ORDER BY created_at ASC, seq ASC`,
          )
          .all(projectId, stageKey) as unknown as MessageRow[])
      : (this.db.raw
          .prepare(
            `SELECT * FROM agent_messages
             WHERE project_id = ?
             ORDER BY created_at ASC, seq ASC`,
          )
          .all(projectId) as unknown as MessageRow[]);
    return rows.map(mapMessage);
  }
}
