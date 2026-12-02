import OpenAI from 'openai';
import type { AppConfig } from '../config';
import type { AgentMessage, DialogueThread } from '../domain/dialogue';
import type { ArbitrationTrigger } from '../domain/arbitration';
import { VERDICT_LABELS, issueKey } from '../domain/arbitration';
import type { ReviewIssueInput } from '../domain/types';
import { parseJsonContent } from './jsonContent';

/**
 * 仲裁 Agent。
 * 与评审 Agent 的区别：评审只找缺陷，仲裁要在"两方意见"之间做取舍并给理由。
 * 返回 raw（未校验的对象/字符串），验收契约由 ArbitrationService 统一校验，
 * 这样"结论必须可机器判定"这条规则不会被某个 Agent 实现绕过去。
 */
export interface ArbitrationRequest {
  thread: DialogueThread;
  /** 归类的触发理由（ADR D1） */
  triggers: ArbitrationTrigger[];
  /** 待裁决的问题条目 */
  issues: ReviewIssueInput[];
  /** 线程全量消息：仲裁需要完整证据链，是 10 条窗口机制的唯一例外 */
  messages: AgentMessage[];
  /** 升级时记录的原始原因（rounds_exhausted / revision_failed 等） */
  escalationReason: string | null;
}

export interface Arbitrator {
  readonly name: string;
  arbitrate(request: ArbitrationRequest): Promise<unknown>;
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}

/**
 * 离线仲裁：按问题严重度做确定性取舍，保证无 Key 时也能跑通
 * "升级 → 仲裁建议 → 人工确认 → 放行/返修"整条链路（ADR F1）。
 */
export class MockArbitrator implements Arbitrator {
  readonly name = 'mock-arbitrator';

  async arbitrate(request: ArbitrationRequest): Promise<unknown> {
    const high = request.issues.filter((issue) => issue.severity === 'high');
    const medium = request.issues.filter((issue) => issue.severity === 'medium');

    if (request.triggers.includes('agent_failure')) {
      return {
        verdict: 'insufficient_evidence',
        rationale: '返修或应答 Agent 调用失败，双方意见都不完整，无法判断谁成立。',
        confidence: 0.2,
        acceptedIssues: [],
        rejectedIssues: [],
        recommendations: ['检查模型配置与额度后重试', '或由人工直接裁决并记录理由'],
        requiresHumanConfirm: true,
      };
    }

    if (high.length > 0) {
      return {
        verdict: 'uphold_review',
        rationale: `仍有 ${high.length} 个高优先级问题（${high
          .map((issue) => issue.location)
          .join('、')}）未解决，评审意见成立，不应带缺陷放行。`,
        confidence: 0.78,
        acceptedIssues: [...high, ...medium].map(issueKey),
        rejectedIssues: [],
        recommendations: ['按评审意见继续返修后再提交', '若确认需求本身有误，应先走协商修改上游产物'],
        requiresHumanConfirm: true,
      };
    }

    if (request.triggers.includes('repeated_critique') && medium.length > 1) {
      return {
        verdict: 'partial',
        rationale: `连续多轮批评集中在 ${medium.length} 个中优先级问题上，其中第一条属实质缺陷，其余属表述与完整性改进，可延后处理。`,
        confidence: 0.55,
        acceptedIssues: [issueKey(medium[0] as ReviewIssueInput)],
        rejectedIssues: medium.slice(1).map(issueKey),
        recommendations: ['仅返修被采纳的问题条目', '其余问题记入技术债，后续迭代处理'],
        requiresHumanConfirm: true,
      };
    }

    if (medium.length > 0) {
      return {
        verdict: 'uphold_generation',
        rationale: `剩余 ${medium.length} 个问题均为中优先级，不构成门禁阻断；生成方主体内容已满足阶段要求。`,
        confidence: 0.6,
        acceptedIssues: [],
        rejectedIssues: medium.map(issueKey),
        recommendations: ['人工确认可接受剩余风险后批准', '在阶段备注中记录该风险项'],
        requiresHumanConfirm: true,
      };
    }

    return {
      verdict: 'insufficient_evidence',
      rationale: '线程中没有可裁决的问题条目，无法形成有效裁决。',
      confidence: 0.15,
      acceptedIssues: [],
      rejectedIssues: [],
      recommendations: ['由人工补充裁决结论'],
      requiresHumanConfirm: true,
    };
  }
}

function buildSystemPrompt(): string {
  return [
    '你是软件工程课程项目中的仲裁 Agent（arbitrator）。',
    '当评审方与生成方多轮无法收敛时，你阅读完整对话证据，给出第三方裁决建议。',
    '',
    '裁决取值只能是以下四个之一：',
    '- uphold_review：评审意见成立，生成方必须返修；',
    '- uphold_generation：评审意见不成立或风险可接受，允许带风险放行；',
    '- partial：部分问题成立，必须同时列出接受与驳回的问题；',
    '- insufficient_evidence：证据不足，转人工。',
    '',
    '规则：',
    '1. 只依据对话中出现的证据裁决，不要引入对话里没有的事实。',
    '2. 你的裁决只是建议，必须由人工确认，因此 requiresHumanConfirm 必须为 true。',
    '3. 不要因为"看起来差不多"就判通过；高优先级问题未解决时不得判 uphold_generation。',
    '',
    '只输出 JSON，字段固定：',
    '{"verdict":"uphold_review|uphold_generation|partial|insufficient_evidence",',
    '"rationale":"裁决理由","confidence":0.0,',
    '"acceptedIssues":["high:FR-001"],"rejectedIssues":["medium:NFR"],',
    '"recommendations":["下一步建议"],"requiresHumanConfirm":true}',
    '',
    '问题条目的标识格式为 "严重度:位置"，例如 "high:FR-001"。',
  ].join('\n');
}

function buildUserPrompt(request: ArbitrationRequest): string {
  return [
    '请裁决下面这条协作线程。',
    '',
    JSON.stringify(
      {
        subject: request.thread.subject,
        stage: request.thread.stageKey,
        threadType: request.thread.type,
        round: request.thread.round,
        maxRounds: request.thread.maxRounds,
        summaries: request.thread.summary,
        escalationReason: request.escalationReason,
        triggers: request.triggers.map((trigger) => ({ trigger })),
        issues: request.issues.map((issue) => ({
          key: issueKey(issue),
          severity: issue.severity,
          location: issue.location,
          message: issue.message,
          suggestion: issue.suggestion,
          evidence: issue.evidence ?? [],
        })),
        // 仲裁读全文：不做 10 条窗口裁剪，仅按单条长度截断保护 token
        dialogue: request.messages.map((message) => ({
          seq: message.seq,
          from: message.from,
          to: message.to,
          kind: message.kind,
          round: message.round,
          content: truncate(message.content, 600),
        })),
      },
      null,
      2,
    ),
  ].join('\n');
}

/** 真实模型仲裁：默认使用独立模型（可与评审模型不同，见 F6 路由） */
export class LlmArbitrator implements Arbitrator {
  readonly name = 'llm-arbitrator';
  private readonly client: OpenAI;

  constructor(private readonly config: AppConfig) {
    if (!config.openai.apiKey) {
      throw new Error('仲裁需要配置 OPENAI_API_KEY');
    }
    this.client = new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseURL,
    });
  }

  async arbitrate(request: ArbitrationRequest): Promise<unknown> {
    const base = {
      model: this.config.openai.arbitrationModel,
      messages: [
        { role: 'system' as const, content: buildSystemPrompt() },
        { role: 'user' as const, content: buildUserPrompt(request) },
      ],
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
    if (!content.trim()) {
      throw new Error('仲裁输出为空');
    }
    return parseJsonContent(content);
  }
}

/** 便于日志与消息文案引用 */
export function describeVerdict(verdict: keyof typeof VERDICT_LABELS): string {
  return VERDICT_LABELS[verdict];
}
