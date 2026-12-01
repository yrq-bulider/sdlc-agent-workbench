import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { ApproveStageSchema, RunStageSchema } from '../domain/schemas';
import { parseBody, parseParams } from '../lib/validation';

const StageParams = z.object({
  id: z.string().min(1),
  stage: z.string().min(1),
});

export async function stageRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/stages', async () => {
    return { items: ctx.orchestrator.getStageDefinitionList() };
  });

  app.get('/api/projects/:id/stages/:stage', async (request) => {
    const { id, stage } = parseParams(StageParams, request.params);
    return ctx.orchestrator.getStageDetail(id, stage);
  });

  app.post('/api/projects/:id/stages/:stage/run', async (request) => {
    const { id, stage } = parseParams(StageParams, request.params);
    const body = parseBody(RunStageSchema, request.body ?? {});
    const result = await ctx.orchestrator.runStage(id, stage, body);
    return {
      ...result,
      stageDetail: ctx.orchestrator.getStageDetail(id, stage),
    };
  });

  app.post('/api/projects/:id/stages/:stage/approve', async (request) => {
    const { id, stage } = parseParams(StageParams, request.params);
    parseBody(ApproveStageSchema, request.body ?? {});
    const result = ctx.orchestrator.approveStage(id, stage);
    return {
      ...result,
      stageDetail: ctx.orchestrator.getStageDetail(id, stage),
    };
  });
}
