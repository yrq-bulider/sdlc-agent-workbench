import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import {
  CreateProjectSchema,
  UpdateProjectSchema,
} from '../domain/schemas';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const ProjectParams = z.object({ id: z.string().min(1) });

export async function projectRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/projects', async () => {
    return { items: ctx.projects.list() };
  });

  app.post('/api/projects', async (request, reply) => {
    const body = parseBody(CreateProjectSchema, request.body);
    const project = ctx.projects.create(body);
    const detail = ctx.orchestrator.getProjectDetail(project.id);
    return reply.status(201).send(detail);
  });

  app.get('/api/projects/:id', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return ctx.orchestrator.getProjectDetail(id);
  });

  app.patch('/api/projects/:id', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const body = parseBody(UpdateProjectSchema, request.body);
    const updated = ctx.projects.update(id, body);
    if (!updated) throw notFound('项目不存在');
    return ctx.orchestrator.getProjectDetail(id);
  });

  app.delete('/api/projects/:id', async (request, reply) => {
    const { id } = parseParams(ProjectParams, request.params);
    const deleted = ctx.projects.delete(id);
    if (!deleted) throw notFound('项目不存在');
    return reply.status(204).send();
  });
}
