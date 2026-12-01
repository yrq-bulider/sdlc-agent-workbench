import OpenAI from 'openai';
import type { AppConfig } from '../config';
import type { StageOutput } from '../domain/schemas';
import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';
import { AppError } from '../lib/errors';
import type { AgentResult, StageAgent } from './types';
import { normalizeStageOutput } from './normalize';
import { buildSystemPrompt, buildUserPrompt } from './playbooks';

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf('{');
    const end = withoutFence.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(withoutFence.slice(start, end + 1));
    }
    throw new Error('模型输出不是合法 JSON');
  }
}

export class LlmStageAgent implements StageAgent {
  private readonly client: OpenAI;

  constructor(private readonly config: AppConfig) {
    if (!config.openai.apiKey) {
      throw new AppError(
        503,
        'LLM_NOT_CONFIGURED',
        'LLM_MODE=openai，但没有配置 OPENAI_API_KEY',
      );
    }
    this.client = new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseURL,
    });
  }

  async run(definition: StageDefinition, input: StageInput): Promise<AgentResult> {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: buildSystemPrompt(definition) },
      { role: 'user', content: buildUserPrompt(input) },
    ];

    const request = {
      model: this.config.openai.model,
      messages,
      temperature: this.config.openai.temperature,
      max_tokens: this.config.openai.maxTokens,
      response_format: { type: 'json_object' as const },
    };

    let completion: OpenAI.Chat.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create(request);
    } catch (error) {
      // 有些 OpenAI 兼容服务不支持 response_format，去掉后重试一次。
      const fallbackRequest = {
        model: request.model,
        messages,
        temperature: request.temperature,
        max_tokens: request.max_tokens,
      };
      completion = await this.client.chat.completions.create(fallbackRequest);
    }

    const content = completion.choices[0]?.message?.content ?? '';
    if (!content.trim()) {
      throw new AppError(502, 'EMPTY_LLM_RESPONSE', '模型返回了空内容');
    }

    const parsed = parseJsonContent(content);
    const output: StageOutput = normalizeStageOutput(parsed, definition.key);

    return {
      output,
      model: completion.model || this.config.openai.model,
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    };
  }
}
