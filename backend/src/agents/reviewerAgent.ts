import OpenAI from 'openai';
import type { AppConfig } from '../config';
import type { Block, StageOutput } from '../domain/schemas';
import type { StageKey } from '../domain/stages';
import type { ThreadContext } from '../domain/dialogue';
import type { ReviewIssueInput, StageInputUpstream } from '../domain/types';
import { SemanticReviewResponseSchema } from '../domain/schemas';
import { renderMarkdown } from '../services/markdown';
import { parseJsonContent } from './jsonContent';

/**
 * 语义评审 Agent（B1：确定性规则无 high 问题后才调用）。
 * 与生成 Agent 严格分离：只返回问题清单，不产出正文（Fagan 正式评审的"评审者不改稿"）。
 */
export interface SemanticReviewRequest {
  stageKey: StageKey;
  output: StageOutput;
  upstream: StageInputUpstream[];
  round: number;
  /** 线程摘要 + 最近 10 条消息，供评审看到上下文 */
  context: ThreadContext;
}

export interface SemanticReviewer {
  readonly name: string;
  review(request: SemanticReviewRequest): Promise<ReviewIssueInput[]>;
}

function blockText(block: Block): string {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return block.text;
    case 'list':
      return block.items.join(' ');
    case 'table':
      return [...block.headers, ...block.rows.flat()].join(' ');
    case 'requirement':
      return `${block.reqId} ${block.text}`;
    case 'testcase':
      return `${block.caseId} ${block.title} ${block.steps.join(' ')} ${block.expected}`;
    case 'code':
      return block.source;
    case 'diagram':
      return block.diagramKey;
    default:
      return '';
  }
}

export function artifactText(output: StageOutput): string {
  return output.artifacts
    .flatMap((artifact) => artifact.blocks.map(blockText))
    .join('\n');
}

/** 需要检查"非功能需求可验证性"的阶段 */
const NFR_STAGES: StageKey[] = ['requirements', 'design', 'test'];

/**
 * 离线语义评审：模拟"发现问题 → 返修 → 复审通过"的完整链路（ADR F1）。
 * 只做一条可确定性判定的检查，保证 mock 模式下测试与演示可复现。
 */
export class MockSemanticReviewer implements SemanticReviewer {
  readonly name = 'mock-semantic';

  async review(request: SemanticReviewRequest): Promise<ReviewIssueInput[]> {
    if (!NFR_STAGES.includes(request.stageKey)) return [];

    const text = artifactText(request.output);
    if (/验证方式|验证方法|验收方法/.test(text)) return [];

    return [
      {
        severity: 'medium',
        message: '语义一致性：文档没有说明非功能需求（性能/安全/可用性）如何验证',
        location: 'NFR',
        suggestion: '补充非功能需求的验证方式，例如响应时间测量方法、权限校验用例、故障重试验证',
        evidence: ['NFR-001', 'NFR-002', 'NFR-003'],
      },
    ];
  }
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[已截断]`;
}

function buildReviewSystemPrompt(): string {
  return [
    '你是软件工程课程项目中的独立评审 Agent（reviewer）。',
    '你的职责是找缺陷，不是重写文档：只输出问题清单，不输出修改后的正文。',
    '',
    '评审重点：',
    '1. 需求与设计的一致性：需求中承诺的能力，设计里是否有接口/模块/数据落点。',
    '2. 设计与测试的一致性：关键接口和异常路径是否有测试用例覆盖。',
    '3. 可验证性：非功能需求是否有可执行的验证方式。',
    '4. 追溯完整性：关键条目是否有稳定的 ID 和追溯关系。',
    '',
    '严重度定义：',
    '- high：会导致需求无法实现或无法验证，必须返修；',
    '- medium：一致性与完整性缺陷，应返修；',
    '- low：表述与规范问题，只记录不阻塞。',
    '',
    '只输出 JSON：{"issues":[{"severity":"high|medium|low","location":"条目ID","message":"问题","suggestion":"怎么改","evidence":["证据ID"]}]}。',
    '没有问题时输出 {"issues":[]}，不要为了凑数编造问题。',
  ].join('\n');
}

function buildReviewUserPrompt(request: SemanticReviewRequest): string {
  const artifacts = request.output.artifacts.map((artifact) => ({
    key: artifact.key,
    title: artifact.title,
    markdown: truncate(renderMarkdown(artifact.blocks, request.output.diagrams), 4000),
  }));

  const upstreamRequirements = [
    ...new Set(
      request.upstream.flatMap((artifact) => artifact.markdown.match(/\b(?:FR|NFR)-\d+\b/g) ?? []),
    ),
  ].sort();

  return [
    '请评审下面这份阶段产物。',
    '',
    JSON.stringify(
      {
        stage: request.stageKey,
        round: request.round,
        summary: request.output.summary,
        upstreamRequirements,
        artifacts,
        traceLinks: request.output.traceLinks,
        assumptions: request.output.assumptions,
        selfCheck: request.output.selfCheck,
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

/** 真实模型评审：使用独立评审模型（ADR B4） */
export class LlmSemanticReviewer implements SemanticReviewer {
  readonly name = 'llm-semantic';
  private readonly client: OpenAI;

  constructor(private readonly config: AppConfig) {
    if (!config.openai.apiKey) {
      throw new Error('语义评审需要配置 OPENAI_API_KEY');
    }
    if (config.openai.reviewModel === config.openai.model) {
      console.warn(
        '[reviewer] 评审模型与生成模型相同（%s），存在自洽性偏差风险（ADR B4），建议配置 OPENAI_REVIEW_MODEL。',
        config.openai.model,
      );
    }
    this.client = new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseURL,
    });
  }

  async review(request: SemanticReviewRequest): Promise<ReviewIssueInput[]> {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: buildReviewSystemPrompt() },
      { role: 'user', content: buildReviewUserPrompt(request) },
    ];

    const base = {
      model: this.config.openai.reviewModel,
      messages,
      temperature: 0.1,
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
    if (!content.trim()) return [];

    const parsed = SemanticReviewResponseSchema.parse(parseJsonContent(content));
    return parsed.issues.map((issue) => ({
      severity: issue.severity,
      message: issue.message,
      location: issue.location,
      suggestion: issue.suggestion,
      ...(issue.evidence ? { evidence: issue.evidence } : {}),
    }));
  }
}
