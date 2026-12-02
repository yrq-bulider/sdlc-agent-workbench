import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseBody, parseParams } from '../lib/validation';

const ProjectParams = z.object({ id: z.string().min(1) });
const ThreadParams = z.object({ id: z.string().min(1) });
const ChangeParams = z.object({ id: z.string().min(1) });

const ConfirmSchema = z.object({
  accept: z.boolean(),
  comment: z.string().max(2000).optional(),
});

const ResolveSchema = z.object({
  verdict: z.string().min(1).max(2000),
  comment: z.string().max(2000).optional(),
});

/** 协商与裁决接口：设计↔需求协商、升级仲裁的人工裁决 */
export async function negotiationRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/projects/:id/negotiations', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return { items: ctx.orchestrator.listNegotiations(id) };
  });

  /** 让上游 Agent 应答协商：只产出补充草案，不改文档 */
  app.post('/api/threads/:id/respond', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    return ctx.orchestrator.respondNegotiation(id);
  });

  /** 人工确认/拒绝：采纳才升版并标记下游 stale */
  app.post('/api/change-requests/:id/confirm', async (request) => {
    const { id } = parseParams(ChangeParams, request.params);
    const body = parseBody(ConfirmSchema, request.body);
    return ctx.orchestrator.confirmNegotiation(id, body);
  });

  /** 人工裁决升级仲裁的线程 */
  app.post('/api/threads/:id/resolve', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    const body = parseBody(ResolveSchema, request.body);
    return { thread: ctx.orchestrator.resolveThread(id, body) };
  });
}
