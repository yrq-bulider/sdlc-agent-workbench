import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const ProjectParams = z.object({ id: z.string().min(1) });
const ThreadParams = z.object({ id: z.string().min(1) });
const DialogueQuery = z.object({
  stage: z.string().optional(),
  type: z.enum(['review', 'negotiation', 'arbitration']).optional(),
});

/** 只读对话接口：契约先定，前端二期直接对接（ADR E3） */
export async function dialogueRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/projects/:id/dialogue', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound(`项目不存在：${id}`);

    const query = DialogueQuery.parse(request.query ?? {});
    const threads = ctx.dialogue.listThreads(id, {
      ...(query.stage ? { stageKey: query.stage } : {}),
      ...(query.type ? { type: query.type } : {}),
    });

    return {
      projectId: id,
      // 与 /api/threads/:id 保持同一形状：thread 单独一层，附加统计并列
      items: threads.map((thread) => {
        const context = ctx.dialogueWindow.buildContext(thread.id);
        return {
          thread,
          messageCount: ctx.dialogue.listMessages(thread.id).length,
          compactedCount: context.compactedCount,
          windowSize: context.messages.length,
          lastMessage: context.messages.at(-1) ?? null,
        };
      }),
    };
  });

  app.get('/api/threads/:id', async (request) => {
    const { id } = parseParams(ThreadParams, request.params);
    const thread = ctx.dialogue.getThread(id);
    if (!thread) throw notFound(`对话线程不存在：${id}`);

    const context = ctx.dialogueWindow.buildContext(id);
    const all = ctx.dialogue.listMessages(id);

    return {
      thread,
      context: {
        summary: context.summary,
        summaryUntilSeq: context.summaryUntilSeq,
        compactedCount: context.compactedCount,
      },
      window: context.messages,
      messages: all,
    };
  });
}
