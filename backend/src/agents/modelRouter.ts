import OpenAI from 'openai';
import type { AgentRole, AppConfig, LlmMode, ModelRoutingConfig, RoleModelConfig } from '../config';
import { AGENT_ROLES } from '../config';
import type { StageKey } from '../domain/stages';
import type { ModelSettings } from '../domain/modelSettings';
import { routingFromSettings } from '../domain/modelSettings';
import { AppError } from '../lib/errors';

export interface ResolveOptions {
  /** 仅 generate 角色支持按阶段覆盖（LLM_STAGE_MODEL_<STAGE>） */
  stageKey?: StageKey;
}

export interface ModelTarget {
  role: AgentRole;
  model: string;
  temperature: number;
  maxTokens: number;
  /** 供应商标签，从 baseURL 推导，用于日志与 /api/models 展示 */
  provider: string;
  baseURL: string;
  apiKey: string;
  client: OpenAI;
  /** 模型来自角色配置还是阶段覆盖 */
  source: 'role' | 'stage-override';
}

export interface RoleDescription {
  role: AgentRole;
  model: string;
  provider: string;
  baseURL: string;
  temperature: number;
  maxTokens: number;
  /** 是否已配置 API Key（没有 Key 的角色在 openai 模式下不可用） */
  configured: boolean;
}

export interface ModelRoutingDescription {
  mode: 'mock' | 'openai';
  roles: RoleDescription[];
  stageOverrides: Array<{ stage: string; model: string; provider: string }>;
  /** 启动即可见的风险提示，例如评审与生成同模型导致的自洽性偏差 */
  warnings: string[];
}

/**
 * 按角色路由模型（ADR E1）。
 * 上层只表达"我要什么角色"，不关心具体是哪家模型的哪个型号；
 * 换模型只改配置，不改 Agent 代码 —— 这是低耦合在模型层的落法。
 */
export interface ModelRouter {
  readonly mode: 'mock' | 'openai';
  /** 当前是否可以真正调用模型（openai 模式且生成角色有 Key） */
  readonly live: boolean;
  resolve(role: AgentRole, options?: ResolveOptions): ModelTarget;
  describe(): ModelRoutingDescription;
  /** 运行时替换路由（界面保存后即时生效，不必重启） */
  applySettings(settings: ModelSettings): void;
}

/** 从 baseURL 推导供应商名，未知域名退回主机名 */
export function providerOf(baseURL: string): string {
  let host: string;
  try {
    host = new URL(baseURL).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
  if (host.includes('deepseek')) return 'deepseek';
  if (host === 'api.openai.com') return 'openai';
  if (host.includes('dashscope')) return 'qwen';
  if (host.includes('moonshot')) return 'moonshot';
  if (host.includes('bigmodel')) return 'zhipu';
  if (host.includes('volces') || host.includes('volcengine')) return 'doubao';
  if (host.includes('generativelanguage')) return 'gemini';
  if (host.includes('anthropic')) return 'anthropic';
  if (host.includes('localhost') || host.includes('127.0.0.1')) return 'local';
  return host;
}

function maskKey(apiKey: string): string {
  if (!apiKey) return '(未配置)';
  if (apiKey.length <= 8) return '****';
  return `${apiKey.slice(0, 4)}…${apiKey.slice(-4)}`;
}

export interface RoleModelRouterOptions {
  /** 便于测试注入假客户端，生产环境不传 */
  clientFactory?: (config: { apiKey: string; baseURL: string }) => OpenAI;
}

export class RoleModelRouter implements ModelRouter {
  private readonly clients = new Map<string, OpenAI>();
  private readonly clientFactory: (config: { apiKey: string; baseURL: string }) => OpenAI;
  private routing: ModelRoutingConfig;
  private currentMode: LlmMode;

  constructor(
    private readonly config: AppConfig,
    options: RoleModelRouterOptions = {},
  ) {
    this.clientFactory =
      options.clientFactory ?? ((clientConfig) => new OpenAI(clientConfig));
    this.routing = config.models;
    this.currentMode = config.llmMode;
  }

  get mode(): 'mock' | 'openai' {
    return this.currentMode;
  }

  /**
   * 只有"想用真实模型"且"生成角色确实有 Key"才算可用。
   * 生成是主链路，它不可用时整个流程退回 mock，比半真半假更容易排查。
   */
  get live(): boolean {
    return this.currentMode === 'openai' && Boolean(this.routing.generate.apiKey);
  }

  applySettings(settings: ModelSettings): void {
    // 先转换（可能抛 PROVIDER_NOT_FOUND），校验通过后才改状态，避免改到一半
    const next = routingFromSettings(settings);
    this.routing = next;
    this.currentMode = settings.mode;
    // Key 可能被换掉，旧客户端留着没意义
    this.clients.clear();
  }

  resolve(role: AgentRole, options: ResolveOptions = {}): ModelTarget {
    const routing: ModelRoutingConfig = this.routing;
    const base: RoleModelConfig = routing[role];

    let settings = base;
    let source: ModelTarget['source'] = 'role';
    if (role === 'generate' && options.stageKey) {
      const override = routing.stageOverrides[options.stageKey];
      if (override) {
        settings = override;
        source = 'stage-override';
      }
    }

    if (!settings.apiKey) {
      throw new AppError(
        503,
        'LLM_NOT_CONFIGURED',
        `角色 ${role} 缺少 API Key：请配置 LLM_API_KEY_${role.toUpperCase()} 或 OPENAI_API_KEY`,
        { role, model: settings.model, baseURL: settings.baseURL },
      );
    }

    return {
      role,
      model: settings.model,
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      provider: providerOf(settings.baseURL),
      baseURL: settings.baseURL,
      apiKey: settings.apiKey,
      client: this.clientFor(settings),
      source,
    };
  }

  describe(): ModelRoutingDescription {
    const routing = this.routing;
    return {
      mode: this.currentMode,
      roles: AGENT_ROLES.map((role) => {
        const settings = routing[role];
        return {
          role,
          model: settings.model,
          provider: providerOf(settings.baseURL),
          baseURL: settings.baseURL,
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          configured: Boolean(settings.apiKey),
        };
      }),
      stageOverrides: Object.entries(routing.stageOverrides).map(([stage, settings]) => ({
        stage,
        model: settings.model,
        provider: providerOf(settings.baseURL),
      })),
      warnings: this.warnings(),
    };
  }

  /** 自洽性偏差检查（ADR B4）：评审/仲裁与生成同模型时，模型倾向于认可自己的产出 */
  warnings(): string[] {
    const routing = this.routing;
    const warnings: string[] = [];
    if (routing.review.model === routing.generate.model) {
      warnings.push(
        `评审模型与生成模型相同（${routing.generate.model}），存在自洽性偏差风险，建议配置 LLM_MODEL_REVIEW 使用不同模型。`,
      );
    }
    if (routing.arbitrate.model === routing.generate.model) {
      warnings.push(
        `仲裁模型与生成模型相同（${routing.generate.model}），裁决独立性不足，建议配置 LLM_MODEL_ARBITRATE。`,
      );
    }
    // 阶段覆盖也可能撞上评审模型，这同样属于"自己评自己"
    for (const [stage, settings] of Object.entries(routing.stageOverrides)) {
      if (settings.model === routing.review.model) {
        warnings.push(
          `阶段 ${stage} 的生成模型与评审模型相同（${settings.model}），该阶段的评审会失去独立性。`,
        );
      }
    }
    if (this.currentMode === 'openai') {
      for (const role of AGENT_ROLES) {
        if (!routing[role].apiKey) {
          warnings.push(
            `角色 ${role} 未配置 API Key（${maskKey(routing[role].apiKey)}），调用时会返回 503 LLM_NOT_CONFIGURED。`,
          );
        }
      }
    }
    return warnings;
  }

  private clientFor(settings: RoleModelConfig): OpenAI {
    const key = `${settings.baseURL}#${settings.apiKey}`;
    const cached = this.clients.get(key);
    if (cached) return cached;
    const client = this.clientFactory({
      apiKey: settings.apiKey,
      baseURL: settings.baseURL,
    });
    this.clients.set(key, client);
    return client;
  }
}
