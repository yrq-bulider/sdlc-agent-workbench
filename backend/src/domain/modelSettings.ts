import { z } from 'zod';
import {
  AGENT_ROLES,
  type AgentRole,
  type AppConfig,
  type LlmMode,
  type ModelRoutingConfig,
  type RoleModelConfig,
} from '../config';
import { STAGE_KEYS, type StageKey } from './stages';
import { AppError } from '../lib/errors';

/**
 * 可视化模型设置（F13）。
 *
 * 环境变量只能启动时读一次，改模型要重启——这对"演示时现场换模型"很不友好。
 * 这里把配置抽成可持久化的状态：供应商（baseURL + Key）与角色分配分离，
 * 角色只引用供应商 id，因此同一个 Key 填一次就能被多个角色复用。
 *
 * 安全约定：apiKey 只写不读。对外一律回传 keyMask 与 keySet，明文不出库、不进日志。
 */

export interface ModelProvider {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
}

export interface RoleAssignment {
  providerId: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export interface StageAssignment {
  /** 不填则继承 generate 角色的供应商 */
  providerId?: string;
  model: string;
}

export interface ModelSettings {
  mode: LlmMode;
  providers: ModelProvider[];
  defaultProviderId: string;
  roles: Record<AgentRole, RoleAssignment>;
  stageOverrides: Partial<Record<StageKey, StageAssignment>>;
}

/* ------------------------------------------------------------------ */
/* 预置供应商：只是"填写助手"，用户仍可填任意 OpenAI 兼容地址          */
/* ------------------------------------------------------------------ */

export interface ProviderPreset {
  id: string;
  name: string;
  baseURL: string;
  /** 建议型号清单，仅作候选；实际可用型号以该厂商控制台为准 */
  models: string[];
  note?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    note: 'flash 便宜且支持图片与 JSON；pro 适合写代码与仲裁。deepseek-chat / reasoner 已下线。',
  },
  {
    id: 'qwen',
    name: '阿里云百炼 Qwen',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-max', 'qwen-plus', 'qwen-flash'],
    note: '型号名以百炼控制台为准，新版本可能带版本后缀。',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-5.3', 'glm-5.3-flash'],
    note: '适合作为评审模型，与 DeepSeek 生成形成异构，打破自洽性偏差。',
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    baseURL: 'https://api.moonshot.cn/v1',
    models: ['kimi-k3.1-pro'],
    note: '长文档理解好，适合需求与设计阶段。型号以控制台为准。',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    models: ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter（聚合多家）',
    baseURL: 'https://openrouter.ai/api/v1',
    models: [],
    note: '一个 Key 可调多家模型，模型名形如 anthropic/claude-sonnet-5.5。',
  },
  {
    id: 'custom',
    name: '自定义 / 本地',
    baseURL: 'http://127.0.0.1:8000/v1',
    models: [],
    note: 'vLLM、Ollama、LM Studio 等任何兼容 /v1/chat/completions 的服务。',
  },
];

/** Key 掩码：只暴露首尾各 4 位，长度不足时整体隐藏 */
export function maskKey(apiKey: string): string {
  if (!apiKey) return '';
  if (apiKey.length <= 8) return '••••••';
  return `${apiKey.slice(0, 4)}…${apiKey.slice(-4)}`;
}

export function findProvider(
  settings: ModelSettings,
  providerId: string | undefined,
): ModelProvider | undefined {
  if (!providerId) return undefined;
  return settings.providers.find((item) => item.id === providerId);
}

/* ------------------------------------------------------------------ */
/* 从环境变量生成初始设置：UI 第一次打开时看到的就是当前生效值        */
/* ------------------------------------------------------------------ */

export function settingsFromConfig(config: AppConfig): ModelSettings {
  const providers: ModelProvider[] = [];
  const providerOf = (
    baseURL: string,
    apiKey: string,
    idHint: string,
    label: string,
  ): string => {
    const existing = providers.find(
      (item) => item.baseURL === baseURL && item.apiKey === apiKey,
    );
    if (existing) return existing.id;
    const id = `env-${idHint}`;
    providers.push({ id, name: label, baseURL, apiKey });
    return id;
  };

  const defaultProviderId = providerOf(
    config.models.generate.baseURL,
    config.models.generate.apiKey,
    'default',
    '环境变量默认',
  );

  const roles = {} as Record<AgentRole, RoleAssignment>;
  for (const role of AGENT_ROLES) {
    const roleConfig = config.models[role];
    const providerId = providerOf(
      roleConfig.baseURL,
      roleConfig.apiKey,
      role,
      `环境变量 · ${role}`,
    );
    roles[role] = {
      providerId,
      model: roleConfig.model,
      temperature: roleConfig.temperature,
      maxTokens: roleConfig.maxTokens,
    };
  }

  const stageOverrides: Partial<Record<StageKey, StageAssignment>> = {};
  for (const [stage, override] of Object.entries(config.models.stageOverrides)) {
    if (!override) continue;
    stageOverrides[stage as StageKey] = {
      providerId: providerOf(
        override.baseURL,
        override.apiKey,
        `stage-${stage}`,
        `环境变量 · ${stage} 覆盖`,
      ),
      model: override.model,
    };
  }

  return {
    mode: config.llmMode,
    providers,
    defaultProviderId,
    roles,
    stageOverrides,
  };
}

/* ------------------------------------------------------------------ */
/* 设置 → 路由配置：RoleModelRouter 只认 ModelRoutingConfig            */
/* ------------------------------------------------------------------ */

export function routingFromSettings(settings: ModelSettings): ModelRoutingConfig {
  const pick = (providerId: string | undefined, fallbackModel: string) => {
    const provider = findProvider(settings, providerId);
    if (!provider) {
      throw new AppError(
        400,
        'PROVIDER_NOT_FOUND',
        `找不到供应商 ${providerId ?? '(空)'}，请先在供应商列表中添加`,
      );
    }
    return { provider, fallbackModel };
  };

  const toRoleConfig = (assignment: RoleAssignment): RoleModelConfig => {
    const { provider, fallbackModel } = pick(
      assignment.providerId || settings.defaultProviderId,
      assignment.model,
    );
    return {
      model: assignment.model || fallbackModel,
      baseURL: provider.baseURL,
      apiKey: provider.apiKey,
      temperature: assignment.temperature,
      maxTokens: assignment.maxTokens,
    };
  };

  const roles = {} as Record<AgentRole, RoleModelConfig>;
  for (const role of AGENT_ROLES) {
    const assignment = settings.roles[role];
    if (!assignment) {
      throw new AppError(400, 'ROLE_NOT_CONFIGURED', `角色 ${role} 缺少模型分配`);
    }
    roles[role] = toRoleConfig(assignment);
  }

  const stageOverrides: Record<string, RoleModelConfig> = {};
  for (const [stage, assignment] of Object.entries(settings.stageOverrides)) {
    if (!assignment || !assignment.model) continue;
    const { provider } = pick(
      assignment.providerId || settings.roles.generate.providerId,
      assignment.model,
    );
    stageOverrides[stage] = {
      ...roles.generate,
      model: assignment.model,
      baseURL: provider.baseURL,
      apiKey: provider.apiKey,
    };
  }

  return { ...roles, stageOverrides };
}

/* ------------------------------------------------------------------ */
/* 请求校验                                                            */
/* ------------------------------------------------------------------ */

const AssignmentSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1).max(120),
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().min(64).max(200_000),
});

const ProviderInputSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  baseURL: z.string().url().max(300),
  /** 不传表示保留原有 Key；传空串表示清除 */
  apiKey: z.string().max(512).optional(),
});

export const ModelSettingsInputSchema = z.object({
  mode: z.enum(['mock', 'openai']),
  providers: z.array(ProviderInputSchema).min(1).max(20),
  defaultProviderId: z.string().min(1),
  roles: z.object({
    generate: AssignmentSchema,
    review: AssignmentSchema,
    arbitrate: AssignmentSchema,
    negotiate: AssignmentSchema,
    compress: AssignmentSchema,
  }),
  // 只覆盖部分阶段：用 string key 再在 mergeSettings 里校验阶段合法性，
  // 否则 z.record(z.enum(...)) 会要求六个阶段全部出现
  stageOverrides: z
    .record(z.string(), z.object({
      providerId: z.string().min(1).optional(),
      model: z.string().min(1).max(120),
    }))
    .optional(),
});

export type ModelSettingsInput = z.infer<typeof ModelSettingsInputSchema>;

/**
 * 把请求体合并进现有设置：apiKey 缺省时沿用旧值，避免前端每次保存都要回显明文。
 */
export function mergeSettings(
  input: ModelSettingsInput,
  existing: ModelSettings,
): ModelSettings {
  const providers: ModelProvider[] = input.providers.map((item) => {
    const previous = existing.providers.find((old) => old.id === item.id);
    return {
      id: item.id,
      name: item.name,
      baseURL: item.baseURL.replace(/\/+$/, ''),
      apiKey: item.apiKey === undefined ? (previous?.apiKey ?? '') : item.apiKey.trim(),
    };
  });

  if (!providers.some((item) => item.id === input.defaultProviderId)) {
    throw new AppError(
      400,
      'DEFAULT_PROVIDER_NOT_FOUND',
      `默认供应商 ${input.defaultProviderId} 不在供应商列表中`,
    );
  }

  for (const [role, assignment] of Object.entries(input.roles)) {
    if (!providers.some((item) => item.id === assignment.providerId)) {
      throw new AppError(
        400,
        'PROVIDER_NOT_FOUND',
        `角色 ${role} 引用了不存在的供应商 ${assignment.providerId}`,
      );
    }
  }
  const stageOverrides: Partial<Record<StageKey, StageAssignment>> =
    (input.stageOverrides ?? {}) as Partial<Record<StageKey, StageAssignment>>;
  for (const [stage, assignment] of Object.entries(stageOverrides)) {
    if (!(STAGE_KEYS as readonly string[]).includes(stage)) {
      throw new AppError(400, 'UNKNOWN_STAGE', `未知阶段：${stage}`);
    }
    if (assignment?.providerId && !providers.some((item) => item.id === assignment.providerId)) {
      throw new AppError(
        400,
        'PROVIDER_NOT_FOUND',
        `阶段 ${stage} 引用了不存在的供应商 ${assignment.providerId}`,
      );
    }
  }

  return {
    mode: input.mode,
    providers,
    defaultProviderId: input.defaultProviderId,
    roles: input.roles,
    stageOverrides: stageOverrides as Partial<Record<StageKey, StageAssignment>>,
  };
}
