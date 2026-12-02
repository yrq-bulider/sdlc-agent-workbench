import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { parseParams } from '../lib/validation';
import { notFound } from '../lib/errors';

const ProjectParams = z.object({ id: z.string().min(1) });
const FileQuery = z.object({ path: z.string().min(1) });

/**
 * 代码产物接口（F9）。
 *
 * 只读为主：真正的生成发生在编码阶段（走编排器），
 * 这里给前端提供"看文件树 / 看单个文件 / 重新校验"三个动作。
 */
export async function codegenRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  /** 代码文件树（不含全文，避免一次吐出整个工程） */
  app.get('/api/projects/:id/code', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');

    const tree = ctx.codegen.readTree(id);
    if (!tree) {
      return { generated: false, dir: null, files: [], summary: null, tscAvailable: ctx.codegen.available };
    }

    return {
      generated: true,
      dir: tree.dir,
      summary: tree.summary,
      tscAvailable: ctx.codegen.available,
      files: tree.files.map((file) => ({
        path: file.path,
        language: file.language,
        lineCount: file.content.split(/\r?\n/).length,
      })),
    };
  });

  /** 单个文件内容 */
  app.get('/api/projects/:id/code/file', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const { path: filePath } = parseParams(FileQuery, request.query);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');

    const tree = ctx.codegen.readTree(id);
    const file = tree?.files.find((item) => item.path === filePath);
    if (!tree || !file) throw notFound('文件不存在');

    return { path: file.path, language: file.language, content: file.content };
  });

  /** 手动重新校验（不重新生成） */
  app.post('/api/projects/:id/code/recheck', async (request) => {
    const { id } = parseParams(ProjectParams, request.params);
    const project = ctx.projects.get(id);
    if (!project) throw notFound('项目不存在');

    const result = await ctx.codegen.recheck(id);
    return {
      typeChecked: result.typeChecked,
      durationMs: result.durationMs,
      pass: result.diagnostics.length === 0,
      issues: result.issues,
      summary: result.materialized.summary,
    };
  });
}
