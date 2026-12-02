import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseBody, parseParams } from '../lib/validation';
import { STAGE_KEYS } from '../domain/stages';

/** 后台驱动执行循环；异常只记日志，作业状态由循环自己落库 */
function kick(request: FastifyRequest, ctx: AppContext, jobId: string): void {
  void ctx.autopilot.run(jobId).catch((error: unknown) => {
    request.log.error({ err: error, jobId }, '[autopilot] 作业执行异常');
  });
}

const ProjectParams = z.object({ id: z.string().min(1) });
const JobParams = z.object({ jobId: z.string().min(1) });

const StartJobSchema = z.object({
  targetStage: z.enum(STAGE_KEYS).optional(),
  /** pause：阻塞即停；assume：有默认答案就用；skip：跳过该阶段 */
  onBlocking: z.enum(['pause', 'assume', 'skip']).optional(),
  /** 默认 true；关掉后每步都要人工批准（适合演示"人始终在环上"） */
  autoApprove: z.boolean().optional(),
  reviewMode: z.enum(['off', 'record', 'full']).optional(),
});

/**
 * Autopilot 作业接口（F8）。
 *
 * 两种驱动方式都保留：
 * - `POST /autopilot/:id/run`：后台一口气跑，适合演示"高度自动化"；
 * - `POST /autopilot/:id/step`：一次一步，适合讲解与排障。
 */
export async function autopilotRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  /** 创建作业：消费 F7 补齐计划，落库计划与步骤，状态 queued */
  app.post('/api/projects/:id/autopilot', async (request, reply) => {
    const { id } = parseParams(ProjectParams, request.params);
    const body = parseBody(StartJobSchema, request.body ?? {});
    const detail = ctx.autopilot.start(id, body);
    return reply.status(201).send(detail);
  });

  app.get('/api/projects/:id/autopilot', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    return { items: ctx.autopilot.list(id) };
  });

  app.get('/api/autopilot/:jobId', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    return ctx.autopilot.detail(jobId);
  });

  /** 后台执行；立即返回 202，进度靠 GET 详情轮询 */
  app.post('/api/autopilot/:jobId/run', async (request, reply) => {
    const { jobId } = parseParams(JobParams, request.params);
    const detail = ctx.autopilot.detail(jobId);
    kick(request, ctx, jobId);
    return reply.status(202).send(detail);
  });

  /** 单步执行（同步等待一步结束） */
  app.post('/api/autopilot/:jobId/step', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    const result = await ctx.autopilot.step(jobId);
    return { ...result, detail: ctx.autopilot.detail(jobId) };
  });

  app.post('/api/autopilot/:jobId/pause', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    return ctx.autopilot.pause(jobId);
  });

  /**
   * 续跑：把人工处理完的作业重新推起来。
   *
   * 这里必须真的驱动执行循环 —— 只把状态改成 running 会让前端一直显示"运行中"，
   * 而没有任何执行流在跑（旧实现的坑）。run() 自身有 running 去重，重复点击安全。
   */
  app.post('/api/autopilot/:jobId/resume', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    const detail = ctx.autopilot.resume(jobId);
    kick(request, ctx, jobId);
    return detail;
  });

  app.post('/api/autopilot/:jobId/cancel', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    return ctx.autopilot.cancel(jobId);
  });

  /** 失败步骤复位后继续跑：同样要重新驱动循环 */
  app.post('/api/autopilot/:jobId/retry', async (request) => {
    const { jobId } = parseParams(JobParams, request.params);
    const detail = ctx.autopilot.retry(jobId);
    kick(request, ctx, jobId);
    return detail;
  });

  /** 进程重启后有哪些作业没跑完（§7.4） */
  app.get('/api/autopilot/recoverable', async () => {
    return { items: ctx.autopilot.resumable() };
  });

  /** 一键把没跑完的作业捡回来继续（后台执行，立即返回清单） */
  app.post('/api/autopilot/recover', async (request, reply) => {
    const jobs = ctx.autopilot.resumable();
    for (const job of jobs) kick(request, ctx, job.id);
    return reply.status(202).send({ resumed: jobs.map((job) => job.id) });
  });
}
