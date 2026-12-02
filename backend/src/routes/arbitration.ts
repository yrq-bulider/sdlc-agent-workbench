import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const ProjectParams = z.object({ id: z.string().min(1) });
const ThreadParams = z.object({ id: z.string().min(1) });

const ConfirmArbitrationSchema = z
  .object({
    accept: z.boolean(),
    comment: z.string().max(2000).optional(),
    verdict: z.string().max(2000).optional(),
  })
  .refine((value) => value.accept || Boolean(value.verdict?.trim()), {
    message: 'accept=false 时必须提供 verdict',
  });

/** 仲裁接口：请求仲裁建议、人工确认、按项目列出待裁决线程 */
export async function arbitrationRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  /** 项目内所有升级待裁决的线程（含触发理由） */
  app.get('/api/projects/:id/arbitrations', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');

    const threads = ctx.dialogue.findThreads(id, { status: 'escalated' });
    return {
      items: threads.map((thread) => ({
        thread,
        ...ctx.arbitration.inspect(thread.id),
      })),
    };
  });

  /** 查看某条线程的触发情况与已有仲裁建议 */
  app.get('/api/threads/:id/arbitration', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    const thread = ctx.dialogue.getThread(id);
    if (!thread) throw notFound(`对话线程不存在：${id}`);
    return { thread, ...ctx.arbitration.inspect(id) };
  });

  /** 请求仲裁 Agent 出建议（只写消息，不改状态） */
  app.post('/api/threads/:id/arbitrate', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    return ctx.arbitration.request(id);
  });

  /** 人工确认或覆写仲裁建议（ADR D2：只有这一步能让线程 resolved） */
  app.post('/api/threads/:id/arbitration/confirm', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    const body = parseBody(ConfirmArbitrationSchema, request.body);
    return ctx.arbitration.confirm(id, body);
  });
}
