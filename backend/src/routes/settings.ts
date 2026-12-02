import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import OpenAI from 'openai';
import type { AppContext } from '../context';
import {
  ModelSettingsInputSchema,
  PROVIDER_PRESETS,
  maskKey,
  mergeSettings,
  settingsFromConfig,
  type ModelSettings,
} from '../domain/modelSettings';
import { providerOf } from '../agents/modelRouter';
import { AppError, badRequest } from '../lib/errors';
import { parseBody } from '../lib/validation';

const SETTINGS_KEY = 'models';

/** 对外只暴露"有没有填 Key"和掩码，明文永不出接口 */
function redact(settings: ModelSettings) {
  return {
    mode: settings.mode,
    defaultProviderId: settings.defaultProviderId,
    roles: settings.roles,
    stageOverrides: settings.stageOverrides,
    providers: settings.providers.map(({ apiKey, ...rest }) => ({
      ...rest,
      keySet: Boolean(apiKey),
      keyMask: maskKey(apiKey),
    })),
  };
}

const TestSchema = z.object({
  providerId: z.string().min(1).optional(),
  baseURL: z.string().url().optional(),
  apiKey: z.string().max(512).optional(),
  model: z.string().min(1).max(120),
});

export async function settingsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  /** 读取当前设置：已存储的优先，否则把环境变量翻译成等价设置 */
  const current = (): ModelSettings =>
    ctx.settings.get<ModelSettings>(SETTINGS_KEY) ?? settingsFromConfig(ctx.config);

  app.get('/api/settings/models', async () => {
    const settings = current();
    const described = ctx.modelRouter.describe();
    return {
      settings: redact(settings),
      presets: PROVIDER_PRESETS,
      /** 实际生效的路由（含角色是否配置了 Key、以及自洽性告警） */
      effective: described,
      live: ctx.modelRouter.live,
      /** 配置来自界面保存还是环境变量 */
      source: ctx.settings.get<ModelSettings>(SETTINGS_KEY) ? 'saved' : 'env',
    };
  });

  app.put('/api/settings/models', async (request) => {
    const input = parseBody(ModelSettingsInputSchema, request.body ?? {});
    const merged = mergeSettings(input, current());

    // 先热应用再落库：应用失败（例如引用了不存在的供应商）就不写脏数据
    ctx.modelRouter.applySettings(merged);
    ctx.settings.set(SETTINGS_KEY, merged);

    return {
      settings: redact(merged),
      effective: ctx.modelRouter.describe(),
      live: ctx.modelRouter.live,
      source: 'saved' as const,
    };
  });

  /** 恢复为环境变量里的配置，并删除已保存的覆盖 */
  app.delete('/api/settings/models', async () => {
    ctx.settings.delete(SETTINGS_KEY);
    const fallback = settingsFromConfig(ctx.config);
    ctx.modelRouter.applySettings(fallback);
    return {
      settings: redact(fallback),
      effective: ctx.modelRouter.describe(),
      live: ctx.modelRouter.live,
      source: 'env' as const,
    };
  });

  /**
   * 连通性测试：真实发一次最小请求，把"Key 错 / 地址错 / 模型名错"区分开。
   * 只花几个 token，但比保存后跑到一半才发现问题省事得多。
   */
  app.post('/api/settings/models/test', async (request) => {
    const body = parseBody(TestSchema, request.body ?? {});
    const settings = current();

    const storedProvider = body.providerId
      ? settings.providers.find((item) => item.id === body.providerId)
      : undefined;
    if (body.providerId && !storedProvider) {
      throw badRequest(`找不到供应商 ${body.providerId}`);
    }

    const baseURL = (body.baseURL ?? storedProvider?.baseURL ?? '').replace(/\/+$/, '');
    const apiKey = body.apiKey?.trim() || storedProvider?.apiKey || '';
    if (!baseURL) throw badRequest('缺少 baseURL');
    if (!apiKey) throw new AppError(400, 'API_KEY_REQUIRED', '缺少 API Key，请先填写');

    const client = new OpenAI({ apiKey, baseURL });
    const startedAt = Date.now();
    try {
      const completion = await client.chat.completions.create(
        {
          model: body.model,
          messages: [{ role: 'user', content: '回复 OK 两个字母即可。' }],
          max_tokens: 16,
          temperature: 0,
        },
        { timeout: 20_000 },
      );
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        provider: providerOf(baseURL),
        model: completion.model || body.model,
        reply: completion.choices[0]?.message?.content?.trim().slice(0, 80) ?? '',
        usage: {
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
        },
      };
    } catch (error) {
      // 这类错误要让用户看懂，不能吞成 500
      const detail = error as { status?: number; message?: string; code?: string };
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        provider: providerOf(baseURL),
        model: body.model,
        status: detail.status ?? null,
        code: detail.code ?? null,
        message: detail.message ?? '调用失败',
      };
    }
  });
}
