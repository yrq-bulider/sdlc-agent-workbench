import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { CreateChangeRequestSchema } from '../domain/schemas';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const ProjectParams = z.object({ id: z.string().min(1) });
const ChangeParams = z.object({ id: z.string().min(1) });

export async function changeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/projects/:id/change-requests', async (request, reply) => {
    const { id } = parseParams(ProjectParams, request.params);
    const body = parseBody(CreateChangeRequestSchema, request.body);
    const change = ctx.orchestrator.createChangeRequest(id, body);
    return reply.status(201).send(change);
  });

  app.get('/api/projects/:id/change-requests', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');
    return { items: ctx.changes.listByProject(id) };
  });

  app.get('/api/change-requests/:id', async (request) => {
    const { id } = parseParams(ChangeParams, request.params);
    const change = ctx.changes.get(id);
    if (!change) throw notFound('变更请求不存在');
    return change;
  });

  app.post('/api/change-requests/:id/apply', async (request) => {
    const { id } = parseParams(ChangeParams, request.params);
    return ctx.orchestrator.applyChangeRequest(id);
  });
}
