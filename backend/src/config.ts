import 'dotenv/config';
import path from 'node:path';

export type LlmMode = 'mock' | 'openai';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  dbPath: string;
  corsOrigin: string;
  llmMode: LlmMode;
  /** full 评审模式下默认的返修轮次上限（ADR B3） */
  reviewMaxRounds: number;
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
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbPath = overrides.dbPath ?? process.env.DB_PATH ?? './data/app.db';
  const mode = (overrides.llmMode ?? process.env.LLM_MODE ?? 'mock') as LlmMode;

  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: overrides.port ?? int(process.env.PORT, 3001),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    dbPath: dbPath === ':memory:' ? dbPath : path.resolve(process.cwd(), dbPath),
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? '*',
    llmMode: mode,
    reviewMaxRounds: overrides.reviewMaxRounds ?? int(process.env.REVIEW_MAX_ROUNDS, 2),
    openai: {
      apiKey: process.env.OPENAI_API_KEY ?? '',
      baseURL: process.env.OPENAI_BASE_URL ?? 'https://api.deepseek.com/v1',
      model: process.env.OPENAI_MODEL ?? 'deepseek-chat',
      reviewModel: process.env.OPENAI_REVIEW_MODEL ?? process.env.OPENAI_MODEL ?? 'deepseek-chat',
      arbitrationModel:
        process.env.OPENAI_ARBITRATION_MODEL ??
        process.env.OPENAI_REVIEW_MODEL ??
        process.env.OPENAI_MODEL ??
        'deepseek-chat',
      temperature: Number(process.env.LLM_TEMPERATURE ?? 0.3),
      maxTokens: int(process.env.LLM_MAX_TOKENS, 8000),
    },
  };
}
