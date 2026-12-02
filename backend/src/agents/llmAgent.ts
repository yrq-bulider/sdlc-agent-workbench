import type OpenAI from 'openai';
import type { StageOutput } from '../domain/schemas';
import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';
import { AppError } from '../lib/errors';
import type { AgentResult, StageAgent } from './types';
import { normalizeStageOutput } from './normalize';
import { buildSystemPrompt, buildUserPrompt } from './playbooks';
import { parseJsonContent } from './jsonContent';
import type { ModelRouter } from './modelRouter';

export class LlmStageAgent implements StageAgent {
  constructor(private readonly router: ModelRouter) {}

  async run(definition: StageDefinition, input: StageInput): Promise<AgentResult> {
    // 生成模型可按阶段覆盖（LLM_STAGE_MODEL_<STAGE>），例如设计阶段换更强的模型
    const target = this.router.resolve('generate', { stageKey: definition.key });

    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: buildSystemPrompt(definition) },
      { role: 'user', content: buildUserPrompt(input) },
    ];

    const request = {
      model: target.model,
      messages,
      temperature: target.temperature,
      max_tokens: target.maxTokens,
      response_format: { type: 'json_object' as const },
    };

    let completion: OpenAI.Chat.ChatCompletion;
    try {
      completion = await target.client.chat.completions.create(request);
    } catch {
      // 有些 OpenAI 兼容服务不支持 response_format，去掉后重试一次。
      const fallbackRequest = {
        model: request.model,
        messages,
        temperature: request.temperature,
        max_tokens: request.max_tokens,
      };
      completion = await target.client.chat.completions.create(fallbackRequest);
    }

    const content = completion.choices[0]?.message?.content ?? '';
    if (!content.trim()) {
      throw new AppError(502, 'EMPTY_LLM_RESPONSE', '模型返回了空内容');
    }

    const parsed = parseJsonContent(content);
    const output: StageOutput = normalizeStageOutput(parsed, definition.key);

    return {
      output,
      model: completion.model || target.model,
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    };
  }
}
