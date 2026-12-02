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
  /**
   * 列表带上各阶段状态与进度：前端卡片要画阶段点与进度条。
   * 这里直接查阶段表、不逐项目调 getProjectDetail，避免列表 N+1 重查询。
   */
  app.get('/api/projects', async () => {
    const items = ctx.projects.list().map((project) => {
      const stages = ctx.stages.listByProject(project.id);
      const approved = stages.filter((stage) => stage.status === 'approved').length;
      return {
        project,
        stages,
        progress: {
          approved,
          total: stages.length,
          percent: stages.length === 0 ? 0 : Math.round((approved / stages.length) * 100),
        },
      };
    });
    return { items };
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
    // 数据库行随外键级联删除，但上传的材料与导出代码在磁盘上，需要单独清
    try {
      ctx.materials.purge(id);
      ctx.codegen.purge(id);
    } catch (error) {
      request.log.warn({ err: error, id }, '项目已删除，但磁盘文件清理失败');
    }
    return reply.status(204).send();
  });
}
