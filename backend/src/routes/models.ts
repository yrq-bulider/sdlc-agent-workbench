import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { AGENT_ROLES, type AgentRole } from '../config';
import { notFound } from '../lib/errors';

/**
 * 只读的模型路由视图（F6）。
 * 前端工作台（二期）用它显示"这一步是谁在跑、用的哪个模型"，
 * 也方便演示时解释"为什么评审能独立于生成"。
 */
export async function modelRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/models', async () => {
    const described = ctx.modelRouter.describe();
    return {
      ...described,
      // 只暴露"是否配置过 Key"，不回传 Key 本身
      roles: described.roles.map(({ configured, ...role }) => ({
        ...role,
        apiKeyConfigured: configured,
      })),
    };
  });

  app.get<{ Params: { role: string } }>('/api/models/:role', async (request) => {
    const role = request.params.role as AgentRole;
    if (!AGENT_ROLES.includes(role)) {
      throw notFound(`未知模型角色：${request.params.role}`);
    }
    const described = ctx.modelRouter.describe();
    const target = described.roles.find((item) => item.role === role);
    if (!target) throw notFound(`未知模型角色：${role}`);
    return {
      mode: described.mode,
      role: target.role,
      model: target.model,
      provider: target.provider,
      baseURL: target.baseURL,
      temperature: target.temperature,
      maxTokens: target.maxTokens,
      apiKeyConfigured: target.configured,
      stageOverrides:
        role === 'generate'
          ? described.stageOverrides.filter((item) => item.stage)
          : [],
      warnings: described.warnings,
    };
  });
}
