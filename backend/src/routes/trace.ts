import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseParams } from '../lib/validation';

const ProjectParams = z.object({ id: z.string().min(1) });

export async function traceRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/projects/:id/trace', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return ctx.orchestrator.getTraceGraph(id);
  });

  app.get('/api/projects/:id/export', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return ctx.orchestrator.exportProject(id);
  });

  app.get('/api/projects/:id/export/markdown', async (request, reply) => {
    const { id } = parseParams(ProjectParams, request.params);
    const markdown = ctx.orchestrator.exportMarkdown(id);
    return reply.type('text/markdown; charset=utf-8').send(markdown);
  });
}
