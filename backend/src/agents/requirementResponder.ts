import OpenAI from 'openai';
import type { AppConfig } from '../config';
import type { ThreadContext } from '../domain/dialogue';
import type { NegotiationResponse, RequirementOperation } from '../domain/negotiation';
import { NegotiationResponseSchema } from '../domain/negotiation';
import type { StageKey } from '../domain/stages';
import { parseJsonContent } from './jsonContent';

/**
 * 上游（需求）Agent 的协商应答者。
 * 与生成 Agent 分离：它只产出"补充草案"，不动上游文档正文；
 * 落版必须由人工确认（ADR C2），因此这里没有写库能力。
 */
export interface NegotiationRequest {
  changeRequest: {
    id: string;
    description: string;
    reason?: string;
    suggestedScope?: string[];
  };
  /** 提出变更的下游阶段，例如 design */
  originStage: StageKey;
  requirements: {
    artifactKey: string;
    title: string;
    version: number;
    markdown: string;
    requirementIds: string[];
  };
  /** 线程摘要 + 最近 10 条消息 */
  context: ThreadContext;
}

export interface RequirementResponder {
  readonly name: string;
  respond(request: NegotiationRequest): Promise<NegotiationResponse>;
}

function nextRequirementId(ids: string[], preferred?: string): string {
  if (preferred && /^(FR|NFR)-\d+$/.test(preferred) && !ids.includes(preferred)) {
    return preferred;
  }
  const numbers = ids
    .filter((id) => id.startsWith('FR-'))
    .map((id) => Number(id.slice(3)))
    .filter((value) => Number.isFinite(value));
  const next = (numbers.length > 0 ? Math.max(...numbers) : 0) + 1;
  return `FR-${String(next).padStart(3, '0')}`;
}

/**
 * 离线应答：按"补充一条需求"处理变更请求，结果可确定性断言。
 * 保证 mock 模式下也能跑出 提案 → 应答 → 人工确认 → 升版 的完整链路（ADR F1）。
 */
export class MockRequirementResponder implements RequirementResponder {
  readonly name = 'mock-responder';

  async respond(request: NegotiationRequest): Promise<NegotiationResponse> {
    const { changeRequest, requirements } = request;
    const preferred = changeRequest.suggestedScope?.[0];
    const operation: RequirementOperation = {
      op: 'add_requirement',
      reqId: nextRequirementId(requirements.requirementIds, preferred),
      text: changeRequest.description,
      priority: 'P1',
      reason: changeRequest.reason ?? `由 ${request.originStage} 阶段提出`,
    };

    return {
      decision: 'accept',
      summary: `同意补充：${changeRequest.description}`,
      artifactKey: requirements.artifactKey,
      operations: [operation],
      rationale: `该缺口来自 ${request.originStage} 阶段的实现约束，补充为独立需求后可被设计与测试追溯。`,
      openQuestions: [],
    };
  }
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[已截断]`;
}

function buildSystemPrompt(): string {
  return [
    '你是软件工程课程项目中的需求 Agent（requirements）。',
    '下游阶段（通常是设计）在实现时发现需求文档存在缺口，向你提出变更请求。',
    '你的职责是判断这个缺口是否真实存在，并给出最小必要的需求补充。',
    '',
    '规则：',
    '1. 只做增量补充或精确修改，不要重写整篇文档，不要改动已有需求的 ID。',
    '2. 新增需求必须给稳定 ID：功能需求用 FR-xxx，非功能需求用 NFR-xxx，且不与现有 ID 冲突。',
    '3. 如果变更请求与现有需求冲突、或信息不足无法判断，用 decision="clarify" 并给出 openQuestions，不要编造。',
    '4. 如果同意方向但方案不同，用 decision="counter"，在 rationale 里说明理由。',
    '',
    '只输出 JSON：',
    '{"decision":"accept|counter|clarify","summary":"一句话结论","artifactKey":"srs",',
    '"operations":[{"op":"add_requirement","reqId":"FR-007","text":"需求描述","priority":"P0|P1|P2","reason":"依据"}],',
    '"rationale":"判断理由","openQuestions":["待确认问题"]}',
  ].join('\n');
}

function buildUserPrompt(request: NegotiationRequest): string {
  return [
    '下面是变更请求和当前需求文档。请给出你的应答。',
    '',
    JSON.stringify(
      {
        changeRequest: request.changeRequest,
        originStage: request.originStage,
        requirements: {
          artifactKey: request.requirements.artifactKey,
          version: request.requirements.version,
          requirementIds: request.requirements.requirementIds,
          markdown: truncate(request.requirements.markdown, 6000),
        },
        threadSummary: request.context.summary,
        recentDialogue: request.context.messages.map((message) => ({
          from: message.from,
          kind: message.kind,
          content: message.content,
        })),
      },
      null,
      2,
    ),
  ].join('\n');
}

/** 真实模型应答（模型路由在 F6 统一收敛，这里先用生成模型） */
export class LlmRequirementResponder implements RequirementResponder {
  readonly name = 'llm-responder';
  private readonly client: OpenAI;

  constructor(private readonly config: AppConfig) {
    if (!config.openai.apiKey) {
      throw new Error('需求协商应答需要配置 OPENAI_API_KEY');
    }
    this.client = new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseURL,
    });
  }

  async respond(request: NegotiationRequest): Promise<NegotiationResponse> {
    const base = {
      model: this.config.openai.model,
      messages: [
        { role: 'system' as const, content: buildSystemPrompt() },
        { role: 'user' as const, content: buildUserPrompt(request) },
      ],
      temperature: 0.2,
      max_tokens: 2000,
    };

    let completion: OpenAI.Chat.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        ...base,
        response_format: { type: 'json_object' },
      });
    } catch {
      // 部分 OpenAI 兼容服务不支持 response_format
      completion = await this.client.chat.completions.create(base);
    }

    const content = completion.choices[0]?.message?.content ?? '';
    if (!content.trim()) {
      throw new Error('需求协商应答为空');
    }
    return NegotiationResponseSchema.parse(parseJsonContent(content));
  }
}
