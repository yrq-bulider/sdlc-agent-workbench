import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { PatchArtifactSchema } from '../domain/schemas';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';
import { renderMarkdown } from '../services/markdown';

const ArtifactParams = z.object({ id: z.string().min(1) });
const ProjectParams = z.object({ id: z.string().min(1) });
const RestoreSchema = z.object({ versionId: z.string().min(1) });

export async function artifactRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/projects/:id/artifacts', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');
    return { items: ctx.artifacts.listAll(id) };
  });

  app.get('/api/artifacts/:id', async (request) => {
    const { id } = parseParams(ArtifactParams, request.params);
    const artifact = ctx.artifacts.getById(id);
    if (!artifact) throw notFound('产物不存在');
    return {
      ...artifact,
      versions: ctx.artifacts.versions(id),
    };
  });

  app.get('/api/artifacts/:id/versions', async (request) => {
    const { id } = parseParams(ArtifactParams, request.params);
    const artifact = ctx.artifacts.getById(id);
    if (!artifact) throw notFound('产物不存在');
    return { items: ctx.artifacts.versions(id) };
  });

  app.patch('/api/artifacts/:id', async (request) => {
    const { id } = parseParams(ArtifactParams, request.params);
    const body = parseBody(PatchArtifactSchema, request.body);
    const artifact = ctx.artifacts.getById(id);
    if (!artifact) throw notFound('产物不存在');

    const diagrams = body.diagrams ?? artifact.currentVersion?.diagrams ?? [];
    const markdown = renderMarkdown(body.blocks, diagrams);

    let updated = null;
    ctx.db.transaction(() => {
      updated = ctx.artifacts.updateBlocks(
        id,
        body.blocks,
        diagrams,
        markdown,
        body.changeSummary ?? '人工编辑',
      );
    });

    if (!updated) throw notFound('产物不存在');
    return updated;
  });

  app.post('/api/artifacts/:id/restore', async (request) => {
    const { id } = parseParams(ArtifactParams, request.params);
    const body = parseBody(RestoreSchema, request.body);
    const artifact = ctx.artifacts.getById(id);
    if (!artifact) throw notFound('产物不存在');
    const version = ctx.artifacts.getVersion(id, body.versionId);
    if (!version) throw notFound('版本不存在');

    let updated = null;
    ctx.db.transaction(() => {
      updated = ctx.artifacts.updateBlocks(
        id,
        version.blocks,
        version.diagrams,
        version.markdown,
        `恢复自 v${version.version}`,
      );
    });
    if (!updated) throw notFound('产物不存在');
    return updated;
  });
}
