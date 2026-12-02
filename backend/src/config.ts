import 'dotenv/config';
import path from 'node:path';

export type LlmMode = 'mock' | 'openai';

/**
 * 模型角色（ADR E1）：同一个流程里，不同职责对模型能力的要求不同。
 * - generate：生成阶段产物（量大、要求结构化输出稳定，便宜模型即可）
 * - review：语义评审（要求挑错能力，建议用更强模型，且必须与生成模型不同）
 * - arbitrate：仲裁（要读全文证据并做取舍，最强模型）
 * - negotiate：协商应答（改写上游需求，需要服从性与准确性）
 * - compress：上下文压缩（高频、低价值，用最便宜的模型）
 */
export type AgentRole = 'generate' | 'review' | 'arbitrate' | 'negotiate' | 'compress';

export const AGENT_ROLES: readonly AgentRole[] = [
  'generate',
  'review',
  'arbitrate',
  'negotiate',
  'compress',
] as const;

export interface RoleModelConfig {
  model: string;
  baseURL: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
}

export interface ModelRoutingConfig {
  generate: RoleModelConfig;
  review: RoleModelConfig;
  arbitrate: RoleModelConfig;
  negotiate: RoleModelConfig;
  compress: RoleModelConfig;
  /** 按阶段覆盖生成模型，键为阶段 key（如 requirements / design） */
  stageOverrides: Record<string, RoleModelConfig>;
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  dbPath: string;
  corsOrigin: string;
  llmMode: LlmMode;
  /** full 评审模式下默认的返修轮次上限（ADR B3） */
  reviewMaxRounds: number;
  /**
   * 旧版扁平配置，保留以兼容已有部署与文档；
   * 新代码一律通过 models（ModelRoutingConfig）取模型。
   */
  openai: {
    apiKey: string;
    baseURL: string;
    model: string;
    reviewModel: string;
    /** 仲裁模型（ADR D1：与生成模型分离，默认复用评审模型） */
    arbitrationModel: string;
    temperature: number;
    maxTokens: number;
  };
  /** 按角色的模型路由（F6） */
  models: ModelRoutingConfig;
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(parsed) ? parsed : fallback;
}

function str(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** 各角色的温度/输出上限默认值：评审与仲裁要稳定，压缩要短 */
const ROLE_DEFAULTS: Record<AgentRole, { temperature: number; maxTokens: number }> = {
  generate: { temperature: 0.3, maxTokens: 8000 },
  review: { temperature: 0.1, maxTokens: 2000 },
  arbitrate: { temperature: 0.1, maxTokens: 2000 },
  negotiate: { temperature: 0.2, maxTokens: 2000 },
  compress: { temperature: 0.2, maxTokens: 600 },
};

const ROLE_ENV: Record<AgentRole, string> = {
  generate: 'GENERATE',
  review: 'REVIEW',
  arbitrate: 'ARBITRATE',
  negotiate: 'NEGOTIATE',
  compress: 'COMPRESS',
};

/** 旧变量名兼容：升级前只配过 OPENAI_REVIEW_MODEL 的部署不该失效 */
function legacyModel(role: AgentRole): string | undefined {
  if (role === 'review') return str(process.env.OPENAI_REVIEW_MODEL);
  if (role === 'arbitrate') return str(process.env.OPENAI_ARBITRATION_MODEL);
  return undefined;
}

const STAGE_MODEL_PREFIX = 'LLM_STAGE_MODEL_';

function loadStageOverrides(base: RoleModelConfig): Record<string, RoleModelConfig> {
  const overrides: Record<string, RoleModelConfig> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith(STAGE_MODEL_PREFIX)) continue;
    const model = str(value);
    if (!model) continue;
    const stage = key.slice(STAGE_MODEL_PREFIX.length).trim().toLowerCase();
    if (!stage) continue;
    overrides[stage] = { ...base, model };
  }
  return overrides;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbPath = overrides.dbPath ?? process.env.DB_PATH ?? './data/app.db';
  const mode = (overrides.llmMode ?? process.env.LLM_MODE ?? 'mock') as LlmMode;

  const apiKey = process.env.OPENAI_API_KEY ?? '';
  const baseURL = process.env.OPENAI_BASE_URL ?? 'https://api.deepseek.com/v1';
  // deepseek-chat / deepseek-reasoner 已于 2026-07-24 下线，默认值用现役的 deepseek-flash
  const defaultModel = process.env.OPENAI_MODEL ?? 'deepseek-flash';
  const defaultTemperature = num(process.env.LLM_TEMPERATURE, ROLE_DEFAULTS.generate.temperature);
  const defaultMaxTokens = int(process.env.LLM_MAX_TOKENS, ROLE_DEFAULTS.generate.maxTokens);

  /** 解析顺序：角色专属变量 → 旧变量 → 全局默认 */
  const roleConfig = (role: AgentRole): RoleModelConfig => {
    const suffix = ROLE_ENV[role];
    const defaults = ROLE_DEFAULTS[role];
    return {
      model:
        str(process.env[`LLM_MODEL_${suffix}`]) ?? legacyModel(role) ?? defaultModel,
      baseURL: str(process.env[`LLM_BASE_URL_${suffix}`]) ?? baseURL,
      apiKey: str(process.env[`LLM_API_KEY_${suffix}`]) ?? apiKey,
      temperature: num(process.env[`LLM_TEMPERATURE_${suffix}`], defaults.temperature),
      maxTokens: int(process.env[`LLM_MAX_TOKENS_${suffix}`], defaults.maxTokens),
    };
  };

  const generate = roleConfig('generate');
  const models: ModelRoutingConfig = {
    generate,
    review: roleConfig('review'),
    arbitrate: roleConfig('arbitrate'),
    negotiate: roleConfig('negotiate'),
    compress: roleConfig('compress'),
    stageOverrides: loadStageOverrides(generate),
  };

  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: overrides.port ?? int(process.env.PORT, 3001),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    dbPath: dbPath === ':memory:' ? dbPath : path.resolve(process.cwd(), dbPath),
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? '*',
    llmMode: mode,
    reviewMaxRounds: overrides.reviewMaxRounds ?? int(process.env.REVIEW_MAX_ROUNDS, 2),
    openai: {
      apiKey,
      baseURL,
      model: defaultModel,
      reviewModel: models.review.model,
      arbitrationModel: models.arbitrate.model,
      temperature: defaultTemperature,
      maxTokens: defaultMaxTokens,
    },
    models,
  };
}
