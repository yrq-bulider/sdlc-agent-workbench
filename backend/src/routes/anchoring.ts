import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseBody, parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';
import { STAGE_KEYS } from '../domain/stages';

const ProjectParams = z.object({ id: z.string().min(1) });
const StageParams = z.object({ id: z.string().min(1), stage: z.string().min(1) });

const SetAnchorSchema = z.object({
  /** null 表示清除锚点，回到 scratch 顺序模式 */
  stageKey: z.enum(STAGE_KEYS).nullable(),
  reason: z.string().max(2000).optional(),
});

/**
 * 阶段锚定接口（F7 / ADR Q1）。
 *
 * 只暴露"看计划 / 设锚点 / 确认反推"三个动作，
 * 真正跑完上下游是 F8 Autopilot 的事，边界清晰才好单独测。
 */
export async function anchoringRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  /** 查看补齐计划：哪些阶段可复用、哪些要反推、哪些要顺序跑 */
  app.get('/api/projects/:id/plan', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return ctx.anchoring.plan(id);
  });

  /** 设置或清除锚点（切入点） */
  app.put('/api/projects/:id/anchor', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const body = parseBody(SetAnchorSchema, request.body);
    const result = ctx.anchoring.setAnchor(id, body.stageKey);
    return {
      project: result.project,
      plan: result.plan,
      ...(body.reason ? { reason: body.reason } : {}),
    };
  });

  /** 确认某阶段的反推产物（未确认不能批准该阶段） */
  app.post('/api/projects/:id/stages/:stage/confirm-inferred', async (request) => {
    const { id, stage } = parseParams(StageParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');
    return ctx.anchoring.confirmInferred(id, stage);
  });
}
