import { z } from 'zod';

/**
 * 仲裁（arbitration）：评审方与生成方意见无法收敛时的第三方裁决。
 * 设计见 docs/architecture/agent-collaboration.md 第 6 节。
 *
 * 两条硬约束：
 * - D2：仲裁只出建议 + 理由，人工确认才生效（requiresHumanConfirm 恒为 true）。
 * - 验收契约：结论必须是固定枚举写在固定字段里，缺失或非法一律判失败转人工，
 *   不允许模型用"看起来都通过了"这类自由文本自行宣布通过。
 */

export const ARBITRATION_VERDICTS = [
  'uphold_review',
  'uphold_generation',
  'partial',
  'insufficient_evidence',
] as const;

export type ArbitrationVerdict = (typeof ARBITRATION_VERDICTS)[number];

export const VERDICT_LABELS: Record<ArbitrationVerdict, string> = {
  uphold_review: '支持评审方（要求返修）',
  uphold_generation: '支持生成方（可带风险放行）',
  partial: '部分采纳',
  insufficient_evidence: '证据不足（转人工）',
};

export const ArbitrationDecisionSchema = z.object({
  verdict: z.enum(ARBITRATION_VERDICTS),
  rationale: z.string().min(1).max(4000),
  /** 置信度 0~1；模型可能返回字符串，这里做强制转换 */
  confidence: z.coerce.number().min(0).max(1),
  acceptedIssues: z.array(z.string().min(1)).default([]),
  rejectedIssues: z.array(z.string().min(1)).default([]),
  recommendations: z.array(z.string().min(1)).default([]),
  /** 验收契约固定字面量：仲裁永不自动生效 */
  requiresHumanConfirm: z.literal(true),
});

export type ArbitrationDecision = z.infer<typeof ArbitrationDecisionSchema>;

export interface ArbitrationContract {
  passed: boolean;
  errors: string[];
}

/** 触发仲裁的理由，见 ADR D1 */
export type ArbitrationTrigger =
  | 'rounds_exhausted'
  | 'repeated_critique'
  | 'unresolved_high'
  | 'agent_failure'
  | 'manual';

export const TRIGGER_LABELS: Record<ArbitrationTrigger, string> = {
  rounds_exhausted: '返修轮次用尽',
  repeated_critique: '连续多轮批评同一问题',
  unresolved_high: '高优先级问题两轮未解决',
  agent_failure: 'Agent 调用失败',
  manual: '人工手动发起',
};

/**
 * 验收契约校验：结构 + 语义两层。
 * 结构由 Zod 保证；语义额外要求"部分采纳"必须同时给出接受与驳回清单，
 * 否则裁决无法落地成动作（不知道该改哪几条）。
 */
export function checkArbitrationContract(raw: unknown): {
  contract: ArbitrationContract;
  decision: ArbitrationDecision | null;
} {
  const parsed = ArbitrationDecisionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      contract: {
        passed: false,
        errors: parsed.error.issues.map((issue) => {
          const path = issue.path.join('.') || '(root)';
          return `${path}: ${issue.message}`;
        }),
      },
      decision: null,
    };
  }

  const decision = parsed.data;
  const errors: string[] = [];

  if (decision.verdict === 'partial') {
    if (decision.acceptedIssues.length === 0 || decision.rejectedIssues.length === 0) {
      errors.push('verdict=partial 时必须同时列出 acceptedIssues 与 rejectedIssues');
    }
  }
  if (decision.verdict === 'uphold_review' && decision.acceptedIssues.length === 0) {
    errors.push('verdict=uphold_review 时必须列出被支持的评审问题（acceptedIssues）');
  }
  if (decision.verdict === 'uphold_generation' && decision.rejectedIssues.length === 0) {
    errors.push('verdict=uphold_generation 时必须列出被驳回的评审问题（rejectedIssues）');
  }

  if (errors.length > 0) {
    return { contract: { passed: false, errors }, decision: null };
  }
  return { contract: { passed: true, errors: [] }, decision };
}

/** 问题条目在线程消息里的稳定标识，用于 acceptedIssues / rejectedIssues */
export function issueKey(issue: { severity: string; location: string }): string {
  return `${issue.severity}:${issue.location}`;
}
