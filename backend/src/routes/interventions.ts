import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';
import { STAGE_KEYS } from '../domain/stages';

const ProjectParams = z.object({ id: z.string().min(1) });
const InterventionParams = z.object({ interventionId: z.string().min(1) });

const StageKey = z.enum(STAGE_KEYS);

const CreateInterventionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('directive'),
    text: z.string().min(1).max(2000),
    stageKey: StageKey.optional(),
    jobId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('add_constraint'),
    key: z.string().min(1).max(60),
    value: z.union([z.string(), z.number(), z.boolean()]),
    stageKey: StageKey.optional(),
    jobId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('force_skip'),
    stageKey: StageKey,
    jobId: z.string().optional(),
  }),
]);

const ListQuery = z.object({ status: z.enum(['pending', 'applied', 'rejected']).optional() });

/**
 * 干预邮箱（F8 / §8）。
 *
 * 人工随时可以投递，但**只在阶段边界生效**——不打断正在进行的模型调用。
 * 这是"人始终在环上"与"可复现"之间的折中。
 */
export async function interventionRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/projects/:id/interventions', async (request, reply) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');

    const body = parseBody(CreateInterventionSchema, request.body);
    const payload =
      body.kind === 'directive'
        ? { text: body.text }
        : body.kind === 'add_constraint'
          ? { key: body.key, value: body.value }
          : {};

    const intervention = ctx.interventions.create({
      projectId: id,
      jobId: body.jobId ?? null,
      stageKey: body.stageKey ?? null,
      kind: body.kind,
      payload,
    });
    return reply.status(201).send(intervention);
  });

  app.get('/api/projects/:id/interventions', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const query = parseBody(ListQuery, request.query ?? {});
    const items = ctx.interventions.list(id, query.status);
    return {
      items,
      counts: {
        pending: items.filter((item) => item.status === 'pending').length,
        applied: items.filter((item) => item.status === 'applied').length,
        rejected: items.filter((item) => item.status === 'rejected').length,
      },
    };
  });

  /** 撤回：还没消费的干预可以拒绝掉 */
  app.post('/api/interventions/:interventionId/reject', async (request) => {
    const { interventionId } = parseParams(InterventionParams, request.params);
    const intervention = ctx.interventions.reject(interventionId);
    if (!intervention) throw notFound(`干预不存在：${interventionId}`);
    return intervention;
  });
}
