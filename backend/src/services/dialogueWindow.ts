import type {
  AgentMessage,
  AppendMessageInput,
  CompactResult,
  ThreadContext,
} from '../domain/dialogue';
import type { DialogueRepo } from '../db/dialogueRepo';
import { notFound } from '../lib/errors';

/** 摘要字数上限，见 agent-collaboration.md 3.2 */
export const SUMMARY_MAX_CHARS = 200;

/** 窗口保留的消息条数，见 ADR A2 */
export const DEFAULT_WINDOW_SIZE = 10;

export interface CompressInput {
  previousSummary: string;
  messages: AgentMessage[];
}

export interface Compressor {
  readonly name: string;
  compress(input: CompressInput): Promise<string>;
}

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function truncate(text: string, limit: number): string {
  const normalized = normalizeText(text);
  if (normalized.length <= limit) return normalized;
  if (limit <= 1) return normalized.slice(0, limit);
  return `${normalized.slice(0, limit - 1)}…`;
}

/**
 * 确定性压缩：不调用模型，保证 mock 模式与 CI 下可测。
 * 接真实模型后由 MultiModelCompressor 替换，接口不变。
 */
export class DeterministicCompressor implements Compressor {
  readonly name = 'deterministic';

  async compress({ previousSummary, messages }: CompressInput): Promise<string> {
    const head = previousSummary ? truncate(previousSummary, 90) : '';
    const body = messages
      .map((message) => `${message.from}→${message.to}/${message.kind}: ${truncate(message.content, 36)}`)
      .join('；');
    if (!head) return truncate(body, SUMMARY_MAX_CHARS);
    const budget = SUMMARY_MAX_CHARS - head.length - 1;
    return budget <= 10 ? head : `${head}｜${truncate(body, budget)}`;
  }
}

/**
 * 对话窗口：负责写消息、维持最近 N 条窗口、把超窗消息压成摘要。
 * 对应文档第 3 节的组装公式。
 */
export class DialogueWindow {
  constructor(
    private readonly repo: DialogueRepo,
    private readonly compressor: Compressor = new DeterministicCompressor(),
    private readonly windowSize: number = DEFAULT_WINDOW_SIZE,
  ) {}

  async append(input: AppendMessageInput): Promise<{ message: AgentMessage; compacted: CompactResult | null }> {
    const message = this.repo.appendMessage(input);
    const compacted = await this.compact(input.threadId);
    return { message, compacted };
  }

  /** 幂等：以 summary_until_seq 为水位线，重复执行不会重复压缩 */
  async compact(threadId: string): Promise<CompactResult | null> {
    const thread = this.repo.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);

    const total = this.repo.countInWindow(threadId);
    if (total <= this.windowSize) return null;

    const overflow = this.repo.listOverflowMessages(threadId, total - this.windowSize);
    if (overflow.length === 0) return null;

    let summary: string;
    let usedFallback = false;
    try {
      summary = await this.compressor.compress({
        previousSummary: thread.summary,
        messages: overflow,
      });
    } catch {
      usedFallback = true;
      const dropped = `[${overflow.length} 条历史消息因压缩失败已丢弃]`;
      summary = truncate(thread.summary ? `${thread.summary}｜${dropped}` : dropped, SUMMARY_MAX_CHARS);
    }

    const lastSeq = overflow[overflow.length - 1]?.seq ?? thread.summaryUntilSeq;
    this.repo.markOutOfWindow(overflow.map((message) => message.id));
    this.repo.updateThread(threadId, { summary, summaryUntilSeq: lastSeq });

    // 压缩点留痕，回放时显示"此处压缩了 N 条"
    const marker = this.repo.appendMessage({
      projectId: thread.projectId,
      threadId,
      stageKey: thread.stageKey,
      from: 'orchestrator',
      to: 'orchestrator',
      kind: 'summary',
      content: `已压缩 ${overflow.length} 条历史消息（至 #${lastSeq}）`,
      payload: { compacted: overflow.length, untilSeq: lastSeq, usedFallback, compressor: this.compressor.name },
    });
    this.repo.markOutOfWindow([marker.id]);

    return { compacted: overflow.length, summaryUntilSeq: lastSeq, usedFallback };
  }

  /** 组装送给模型或前端的上下文：摘要 + 窗口内消息 */
  buildContext(threadId: string): ThreadContext {
    const thread = this.repo.getThread(threadId);
    if (!thread) throw notFound(`对话线程不存在：${threadId}`);
    return {
      threadId,
      summary: thread.summary,
      summaryUntilSeq: thread.summaryUntilSeq,
      messages: this.repo.listWindowMessages(threadId, this.windowSize),
      compactedCount: this.repo.countCompacted(threadId),
    };
  }
}
