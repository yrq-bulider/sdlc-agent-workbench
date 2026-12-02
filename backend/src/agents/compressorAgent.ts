import type OpenAI from 'openai';
import type { AgentMessage } from '../domain/dialogue';
import {
  DeterministicCompressor,
  SUMMARY_MAX_CHARS,
  normalizeText,
  type CompressInput,
  type Compressor,
} from '../services/dialogueWindow';
import type { ModelRouter } from './modelRouter';

function buildSystemPrompt(limit: number): string {
  return [
    '你是多智能体协作记录的压缩器。把长对话压成一段可供后续模型直接使用的中文摘要。',
    '',
    `硬性要求：不超过 ${limit} 字；只陈述原文出现过的内容，不推断、不补充、不评价。`,
    '必须保留：谁向谁提出了什么、发现了哪些问题、最终结论或仍未决的分歧、当前轮次。',
    '丢弃：寒暄、重复表述、已经解决的中间过程细节。',
    '',
    '只输出摘要正文，不要 JSON，不要标题，不要"摘要："前缀。',
  ].join('\n');
}

function buildUserPrompt(input: CompressInput): string {
  return JSON.stringify(
    {
      previousSummary: input.previousSummary,
      messages: input.messages.map((message: AgentMessage) => ({
        seq: message.seq,
        from: message.from,
        to: message.to,
        kind: message.kind,
        round: message.round,
        content: message.content,
      })),
    },
    null,
    2,
  );
}

/**
 * 真实模型压缩（ADR E1 / F2 遗留项）。
 * 用最便宜的角色模型做高频压缩；失败时内部退回确定性压缩，
 * 保证主流程不会因为"省 token 的优化"而丢失上下文。
 */
export class LlmCompressor implements Compressor {
  readonly name = 'llm';
  private readonly fallback = new DeterministicCompressor();

  constructor(
    private readonly router: ModelRouter,
    private readonly limit: number = SUMMARY_MAX_CHARS,
  ) {}

  async compress(input: CompressInput): Promise<string> {
    const target = this.router.resolve('compress');
    const request = {
      model: target.model,
      messages: [
        { role: 'system' as const, content: buildSystemPrompt(this.limit) },
        { role: 'user' as const, content: buildUserPrompt(input) },
      ],
      temperature: target.temperature,
      max_tokens: Math.min(target.maxTokens, 600),
    };

    try {
      let completion: OpenAI.Chat.ChatCompletion;
      try {
        completion = await target.client.chat.completions.create(request);
      } catch {
        // 极少数兼容服务对 temperature/max_tokens 组合敏感，退化为最小请求重试一次
        completion = await target.client.chat.completions.create({
          model: target.model,
          messages: request.messages,
        });
      }

      const content = normalizeText(completion.choices[0]?.message?.content ?? '');
      if (!content) return this.fallback.compress(input);
      return content.length <= this.limit ? content : `${content.slice(0, this.limit - 1)}…`;
    } catch (error) {
      console.warn(
        '[compressor] 模型压缩失败，退回确定性压缩：%s',
        error instanceof Error ? error.message : String(error),
      );
      return this.fallback.compress(input);
    }
  }
}
