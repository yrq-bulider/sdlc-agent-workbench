import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { isStageKey } from '../domain/stages';
import {
  MATERIAL_SIZE_LIMIT,
  UploadMaterialSchema,
  inferKind,
  isTextLike,
} from '../domain/materials';
import { badRequest, notFound } from '../lib/errors';
import { parseBody, parseParams } from '../lib/validation';

const StageParams = z.object({ id: z.string().min(1), stage: z.string().min(1) });
const MaterialParams = z.object({ id: z.string().min(1) });

/**
 * 阶段材料上传：软件工程每个阶段都有输入，用户上传的时序图/草稿就是输入。
 * 上传不影响阶段状态，只进入下一轮生成的上下文。
 */
export async function materialRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/projects/:id/stages/:stage/materials', async (request, reply) => {
    const { id, stage } = parseParams(StageParams, request.params);
    if (!isStageKey(stage)) throw badRequest(`未知阶段：${stage}`);
    if (!ctx.projects.get(id)) throw notFound('项目不存在');

    const body = parseBody(UploadMaterialSchema, request.body ?? {});
    const mimeType = body.mimeType ?? 'application/octet-stream';
    const kind = inferKind(body.filename, mimeType, body.kind);

    let buffer: Buffer | null = null;
    let text = '';

    if (body.text !== undefined) {
      text = body.text;
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > MATERIAL_SIZE_LIMIT) {
        throw badRequest(`材料过大：${Math.round(byteLength / 1024)}KB，上限 ${MATERIAL_SIZE_LIMIT / 1024 / 1024}MB`);
      }
      if (!isTextLike(body.filename, mimeType)) {
        throw badRequest('该文件类型需要以 contentBase64 上传二进制内容');
      }
    } else {
      buffer = Buffer.from(body.contentBase64 ?? '', 'base64');
      if (buffer.byteLength === 0) throw badRequest('材料内容为空');
      if (buffer.byteLength > MATERIAL_SIZE_LIMIT) {
        throw badRequest(`材料过大：${Math.round(buffer.byteLength / 1024)}KB，上限 ${MATERIAL_SIZE_LIMIT / 1024 / 1024}MB`);
      }
      if (isTextLike(body.filename, mimeType)) {
        text = buffer.toString('utf8');
      }
    }

    const material = ctx.materials.create({
      projectId: id,
      stageKey: stage,
      kind,
      filename: body.filename,
      mimeType,
      buffer,
      text,
    });
    reply.code(201);
    return material;
  });

  app.get('/api/projects/:id/stages/:stage/materials', async (request) => {
    const { id, stage } = parseParams(StageParams, request.params);
    if (!isStageKey(stage)) throw badRequest(`未知阶段：${stage}`);
    return { items: ctx.materials.list(id, stage) };
  });

  app.get('/api/projects/:id/materials', async (request) => {
    const { id } = parseParams(z.object({ id: z.string().min(1) }), request.params);
    return { items: ctx.materials.list(id) };
  });

  app.get('/api/materials/:id', async (request) => {
    const { id } = parseParams(MaterialParams, request.params);
    const material = ctx.materials.get(id);
    if (!material) throw notFound('材料不存在');
    return material;
  });

/**
 * 可以安全地内联展示的类型。
 *
 * 材料是用户上传的，mimeType 也是客户端声明的：如果按声明值 `inline` 返回
 * text/html 或 image/svg+xml，浏览器会在本服务（以及前端代理）的源上执行脚本，
 * 变成存储型 XSS。所以这里只放行不会执行脚本的类型，其余一律 attachment，
 * 并补上 nosniff 与沙箱 CSP 作为第二道防线。
 */
const INLINE_SAFE_MIME = /^(image\/(png|jpe?g|gif|webp|bmp|avif)|text\/plain|application\/pdf)(;|$)/i;

/** 下载/预览原始文件：图片与纯文本内联，其余作为附件下载 */
app.get('/api/materials/:id/content', async (request, reply) => {
  const { id } = parseParams(MaterialParams, request.params);
  const file = ctx.materials.readFile(id);
  const disposition = INLINE_SAFE_MIME.test(file.mimeType) ? 'inline' : 'attachment';

  reply.header('Content-Type', file.mimeType);
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  reply.header(
    'Content-Disposition',
    `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
  );
  return reply.send(file.buffer);
});

  app.delete('/api/materials/:id', async (request) => {
    const { id } = parseParams(MaterialParams, request.params);
    ctx.materials.delete(id);
    return { deleted: true };
  });
}
