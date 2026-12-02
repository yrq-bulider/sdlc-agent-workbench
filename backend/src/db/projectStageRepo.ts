import type { CreateProjectInput, UpdateProjectInput } from '../domain/schemas';
import { STAGE_DEFINITIONS, type StageKey, type StageStatus } from '../domain/stages';
import type { Project, Stage } from '../domain/types';
import type { EntryMode } from '../domain/types';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';

interface ProjectRow {
  id: string;
  name: string;
  one_liner: string;
  goals_json: string;
  constraints_json: string;
  glossary_json: string;
  entry_mode: string | null;
  anchor_stage: string | null;
  created_at: string;
  updated_at: string;
}

interface StageRow {
  id: string;
  project_id: string;
  key: string;
  title: string;
  status: string;
  order_index: number;
  approved_at: string | null;
  updated_at: string;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    oneLiner: row.one_liner,
    goals: parseJson<string[]>(row.goals_json, []),
    constraints: parseJson<Record<string, unknown>>(row.constraints_json, {}),
    glossary: parseJson<Record<string, string>>(row.glossary_json, {}),
    entryMode: (row.entry_mode as Project['entryMode']) ?? 'scratch',
    anchorStage: (row.anchor_stage as StageKey | null) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStage(row: StageRow): Stage {
  return {
    id: row.id,
    projectId: row.project_id,
    key: row.key as StageKey,
    title: row.title,
    status: row.status as StageStatus,
    order: row.order_index,
    approvedAt: row.approved_at,
    updatedAt: row.updated_at,
  };
}

export class ProjectRepo {
  constructor(private readonly db: Database) {}

  create(input: CreateProjectInput): Project {
    const timestamp = nowIso();
    const anchorStage = input.anchorStage ?? null;
    const project: Project = {
      id: newId(),
      name: input.name,
      oneLiner: input.oneLiner,
      goals: input.goals,
      constraints: input.constraints,
      glossary: input.glossary,
      entryMode: anchorStage ? 'anchor' : 'scratch',
      anchorStage,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO projects
            (id, name, one_liner, goals_json, constraints_json, glossary_json,
             entry_mode, anchor_stage, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          project.name,
          project.oneLiner,
          JSON.stringify(project.goals),
          JSON.stringify(project.constraints),
          JSON.stringify(project.glossary),
          project.entryMode,
          project.anchorStage,
          project.createdAt,
          project.updatedAt,
        );

      for (const definition of STAGE_DEFINITIONS) {
        this.db.raw
          .prepare(
            `INSERT INTO stages
              (id, project_id, key, title, status, order_index, approved_at, updated_at)
             VALUES (?, ?, ?, ?, 'not_started', ?, NULL, ?)`,
          )
          .run(newId(), project.id, definition.key, definition.title, definition.order, timestamp);
      }
    });

    return project;
  }

  list(): Project[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM projects ORDER BY created_at DESC')
      .all() as unknown as ProjectRow[];
    return rows.map(mapProject);
  }

  get(id: string): Project | null {
    const row = this.db.raw
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as unknown as ProjectRow | undefined;
    return row ? mapProject(row) : null;
  }

  update(id: string, input: UpdateProjectInput): Project | null {
    const current = this.get(id);
    if (!current) return null;

    const next: Project = {
      ...current,
      ...input,
      goals: input.goals ?? current.goals,
      constraints: input.constraints ?? current.constraints,
      glossary: input.glossary ?? current.glossary,
      updatedAt: nowIso(),
    };

    this.db.raw
      .prepare(
        `UPDATE projects
         SET name = ?, one_liner = ?, goals_json = ?, constraints_json = ?, glossary_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.name,
        next.oneLiner,
        JSON.stringify(next.goals),
        JSON.stringify(next.constraints),
        JSON.stringify(next.glossary),
        next.updatedAt,
        id,
      );

    return next;
  }

  /** 设置锚点（entryMode=anchor）或清除锚点（scratch） */
  setAnchor(id: string, anchorStage: StageKey | null, entryMode: EntryMode): Project | null {
    this.db.raw
      .prepare(
        'UPDATE projects SET anchor_stage = ?, entry_mode = ?, updated_at = ? WHERE id = ?',
      )
      .run(anchorStage, entryMode, nowIso(), id);
    return this.get(id);
  }

  delete(id: string): boolean {
    const result = this.db.raw.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}

export class StageRepo {
  constructor(private readonly db: Database) {}

  listByProject(projectId: string): Stage[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM stages WHERE project_id = ? ORDER BY order_index ASC')
      .all(projectId) as unknown as StageRow[];
    return rows.map(mapStage);
  }

  get(projectId: string, key: string): Stage | null {
    const row = this.db.raw
      .prepare('SELECT * FROM stages WHERE project_id = ? AND key = ?')
      .get(projectId, key) as unknown as StageRow | undefined;
    return row ? mapStage(row) : null;
  }

  updateStatus(projectId: string, key: string, status: StageStatus): Stage | null {
    this.db.raw
      .prepare('UPDATE stages SET status = ?, updated_at = ? WHERE project_id = ? AND key = ?')
      .run(status, nowIso(), projectId, key);
    return this.get(projectId, key);
  }

  approve(projectId: string, key: string): Stage | null {
    const timestamp = nowIso();
    this.db.raw
      .prepare(
        `UPDATE stages
         SET status = 'approved', approved_at = ?, updated_at = ?
         WHERE project_id = ? AND key = ?`,
      )
      .run(timestamp, timestamp, projectId, key);
    return this.get(projectId, key);
  }

  markStale(projectId: string, keys: StageKey[]): Stage[] {
    const changed: Stage[] = [];
    for (const key of keys) {
      this.db.raw
        .prepare(
          `UPDATE stages
           SET status = 'stale', updated_at = ?
           WHERE project_id = ? AND key = ?
             AND status <> 'not_started'
             AND EXISTS (
               SELECT 1 FROM artifacts a
               WHERE a.project_id = stages.project_id AND a.stage_key = stages.key
             )`,
        )
        .run(nowIso(), projectId, key);
      const stage = this.get(projectId, key);
      if (stage) changed.push(stage);
    }
    return changed;
  }

  markDownstreamStale(projectId: string, fromKey: StageKey): Stage[] {
    const current = this.get(projectId, fromKey);
    if (!current) return [];

    const downstream = this.listByProject(projectId).filter(
      (stage) => stage.order > current.order && stage.status !== 'not_started',
    );
    return this.markStale(
      projectId,
      downstream.map((stage) => stage.key),
    );
  }
}
