import type { ArtifactDraft, Block, DiagramDraft } from '../domain/schemas';
import type {
  Artifact,
  ArtifactDetail,
  ArtifactStatus,
  ArtifactVersion,
} from '../domain/types';
import type { StageKey } from '../domain/stages';
import type { Database } from './database';
import { newId, nowIso } from '../lib/validation';
import { renderMarkdown } from '../services/markdown';

interface ArtifactRow {
  id: string;
  project_id: string;
  stage_key: string;
  key: string;
  type: string;
  title: string;
  status: string;
  current_version_id: string | null;
  inferred: number | null;
  inferred_confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  id: string;
  artifact_id: string;
  version: number;
  blocks_json: string;
  diagrams_json: string;
  markdown: string;
  author: string;
  change_summary: string;
  base_version_id: string | null;
  created_at: string;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapArtifact(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    projectId: row.project_id,
    stageKey: row.stage_key as StageKey,
    key: row.key,
    type: row.type,
    title: row.title,
    status: row.status as ArtifactStatus,
    currentVersionId: row.current_version_id,
    inferred: Number(row.inferred ?? 0) === 1,
    inferredConfirmedAt: row.inferred_confirmed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVersion(row: VersionRow): ArtifactVersion {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    version: row.version,
    blocks: parseJson<Block[]>(row.blocks_json, []),
    diagrams: parseJson<DiagramDraft[]>(row.diagrams_json, []),
    markdown: row.markdown,
    author: row.author === 'human' ? 'human' : 'agent',
    changeSummary: row.change_summary,
    baseVersionId: row.base_version_id,
    createdAt: row.created_at,
  };
}

function mergeHumanBlocks(
  previous: Block[],
  incoming: Block[],
): { blocks: Block[]; preserved: number } {
  const humanBlocks = previous.filter(
    (block) => block.origin === 'human' || block.locked === true,
  );
  if (humanBlocks.length === 0) {
    return { blocks: incoming, preserved: 0 };
  }

  const byId = new Map(humanBlocks.map((block) => [block.id, block]));
  const used = new Set<string>();
  const blocks = incoming.map((block, index) => {
    const human = byId.get(block.id) ?? humanBlocks[index];
    if (human && !used.has(human.id)) {
      used.add(human.id);
      return human;
    }
    return block;
  });

  for (const human of humanBlocks) {
    if (!used.has(human.id) && !blocks.some((block) => block.id === human.id)) {
      blocks.push(human);
      used.add(human.id);
    }
  }

  return { blocks, preserved: used.size };
}

export class ArtifactRepo {
  constructor(private readonly db: Database) {}

  listByStage(projectId: string, stageKey: StageKey): ArtifactDetail[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND stage_key = ?
         ORDER BY created_at ASC`,
      )
      .all(projectId, stageKey) as unknown as ArtifactRow[];
    return rows.map((row) => this.withCurrentVersion(mapArtifact(row)));
  }

  listAll(projectId: string): ArtifactDetail[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as unknown as ArtifactRow[];
    return rows.map((row) => this.withCurrentVersion(mapArtifact(row)));
  }

  getById(id: string): ArtifactDetail | null {
    const row = this.db.raw
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as unknown as ArtifactRow | undefined;
    if (!row) return null;
    return this.withCurrentVersion(mapArtifact(row));
  }

  versions(artifactId: string): ArtifactVersion[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC')
      .all(artifactId) as unknown as VersionRow[];
    return rows.map(mapVersion);
  }

  getVersion(artifactId: string, versionId: string): ArtifactVersion | null {
    const row = this.db.raw
      .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? AND id = ?')
      .get(artifactId, versionId) as unknown as VersionRow | undefined;
    return row ? mapVersion(row) : null;
  }

  countByStage(projectId: string, stageKey: StageKey): number {
    const row = this.db.raw
      .prepare(
        `SELECT COUNT(*) AS count FROM artifacts WHERE project_id = ? AND stage_key = ?`,
      )
      .get(projectId, stageKey) as unknown as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  saveDraft(
    projectId: string,
    stageKey: StageKey,
    draft: ArtifactDraft,
    diagrams: DiagramDraft[],
    changeSummary = 'AI 生成',
    options: { inferred?: boolean } = {},
  ): ArtifactDetail {
    const timestamp = nowIso();
    const inferred = options.inferred === true;
    const existingRow = this.db.raw
      .prepare(
        `SELECT * FROM artifacts WHERE project_id = ? AND stage_key = ? AND key = ?`,
      )
      .get(projectId, stageKey, draft.key) as unknown as ArtifactRow | undefined;

    let artifactId: string;
    let previousVersionId: string | null = null;
    let previousBlocks: Block[] = [];

    if (existingRow) {
      artifactId = existingRow.id;
      const previous = this.db.raw
        .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC LIMIT 1')
        .get(artifactId) as unknown as VersionRow | undefined;
      previousVersionId = previous?.id ?? null;
      previousBlocks = previous ? parseJson<Block[]>(previous.blocks_json, []) : [];
    } else {
      artifactId = newId();
      this.db.raw
        .prepare(
          `INSERT INTO artifacts
            (id, project_id, stage_key, key, type, title, status, current_version_id,
             inferred, inferred_confirmed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', NULL, ?, NULL, ?, ?)`,
        )
        .run(
          artifactId,
          projectId,
          stageKey,
          draft.key,
          draft.type,
          draft.title,
          inferred ? 1 : 0,
          timestamp,
          timestamp,
        );
    }

    const versionRow = this.db.raw
      .prepare(
        'SELECT COALESCE(MAX(version), 0) AS max_version FROM artifact_versions WHERE artifact_id = ?',
      )
      .get(artifactId) as unknown as { max_version: number };
    const nextVersion = Number(versionRow.max_version) + 1;
    const versionId = newId();
    const merged = mergeHumanBlocks(previousBlocks, draft.blocks);
    const markdown = renderMarkdown(merged.blocks, diagrams);
    const summary =
      merged.preserved > 0
        ? `${changeSummary}（保留 ${merged.preserved} 个人工块）`
        : changeSummary;

    this.db.raw
      .prepare(
        `INSERT INTO artifact_versions
          (id, artifact_id, version, blocks_json, diagrams_json, markdown, author, change_summary, base_version_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'agent', ?, ?, ?)`,
      )
      .run(
        versionId,
        artifactId,
        nextVersion,
        JSON.stringify(merged.blocks),
        JSON.stringify(diagrams),
        markdown,
        summary,
        previousVersionId,
        timestamp,
      );

    this.db.raw
      .prepare(
        `UPDATE artifacts
         SET type = ?, title = ?, status = 'draft', current_version_id = ?,
             inferred = ?, inferred_confirmed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        draft.type,
        draft.title,
        versionId,
        inferred ? 1 : 0,
        // 重新生成即作废上一次确认：内容变了，确认不能沿用
        null,
        timestamp,
        artifactId,
      );

    return this.getById(artifactId) as ArtifactDetail;
  }

  updateBlocks(
    artifactId: string,
    blocks: Block[],
    diagrams: DiagramDraft[],
    markdown: string,
    changeSummary: string,
  ): ArtifactDetail | null {
    const artifact = this.getById(artifactId);
    if (!artifact) return null;

    const timestamp = nowIso();
    const previousVersionId = artifact.currentVersion?.id ?? null;
    const nextVersion = (artifact.currentVersion?.version ?? 0) + 1;
    const versionId = newId();
    const humanBlocks: Block[] = blocks.map((block) => ({
      ...block,
      origin: 'human',
    }));

    this.db.raw
      .prepare(
        `INSERT INTO artifact_versions
          (id, artifact_id, version, blocks_json, diagrams_json, markdown, author, change_summary, base_version_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'human', ?, ?, ?)`,
      )
      .run(
        versionId,
        artifactId,
        nextVersion,
        JSON.stringify(humanBlocks),
        JSON.stringify(diagrams),
        markdown,
        changeSummary,
        previousVersionId,
        timestamp,
      );

    this.db.raw
      .prepare(
        `UPDATE artifacts
         SET status = 'draft', current_version_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(versionId, timestamp, artifactId);

    return this.getById(artifactId);
  }

  approveByStage(projectId: string, stageKey: StageKey): void {
    this.db.raw
      .prepare(
        `UPDATE artifacts SET status = 'approved', updated_at = ?
         WHERE project_id = ? AND stage_key = ?`,
      )
      .run(nowIso(), projectId, stageKey);
  }

  /**
   * 人工确认"反推产物"（ADR Q1）。
   * 只有确认过的反推产物才能作为下游依据，避免模型把编造的需求当成事实。
   */
  confirmInferred(projectId: string, stageKey: StageKey): ArtifactDetail[] {
    const timestamp = nowIso();
    this.db.raw
      .prepare(
        `UPDATE artifacts SET inferred_confirmed_at = ?, updated_at = ?
         WHERE project_id = ? AND stage_key = ? AND inferred = 1`,
      )
      .run(timestamp, timestamp, projectId, stageKey);
    return this.listByStage(projectId, stageKey);
  }

  private withCurrentVersion(artifact: Artifact): ArtifactDetail {
    if (!artifact.currentVersionId) {
      return { ...artifact, currentVersion: null };
    }
    const row = this.db.raw
      .prepare('SELECT * FROM artifact_versions WHERE id = ?')
      .get(artifact.currentVersionId) as unknown as VersionRow | undefined;
    return { ...artifact, currentVersion: row ? mapVersion(row) : null };
  }
}
