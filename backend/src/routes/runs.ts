import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const RunParams = z.object({ id: z.string().min(1) });

export async function runRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/runs/:id', async (request) => {
    const { id } = parseParams(RunParams, request.params);
    const run = ctx.runs.get(id);
    if (!run) throw notFound('运行记录不存在');
    return run;
  });
}
