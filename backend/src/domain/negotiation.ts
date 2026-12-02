import { z } from 'zod';
import type { StageKey } from './stages';

/**
 * 协商（negotiation）：下游阶段发现上游产物缺口时，不直接改上游文档，
 * 而是提出变更请求 → 上游 Agent 给出补充草案 → 人工确认后才升版（ADR C2）。
 * 设计见 docs/architecture/agent-collaboration.md 第 5 节。
 */

export type NegotiationDecision = 'accept' | 'counter' | 'clarify';

/** 需求补充动作：只允许增量修改，天然避免整篇重写覆盖人工编辑 */
export const RequirementOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_requirement'),
    reqId: z.string().min(1),
    text: z.string().min(1),
    priority: z.enum(['P0', 'P1', 'P2']).default('P1'),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal('update_requirement'),
    reqId: z.string().min(1),
    text: z.string().min(1).optional(),
    priority: z.enum(['P0', 'P1', 'P2']).optional(),
    reason: z.string().optional(),
  }),
]);

export type RequirementOperation = z.infer<typeof RequirementOperationSchema>;

/**
 * - accept：同意补充，给出 operations，确认后直接落版
 * - counter：同意方向但方案不同，给出替代 operations + 理由
 * - clarify：不同意或信息不足，不给 operations，抛出问题等人工补充
 */
export const NegotiationResponseSchema = z.object({
  decision: z.enum(['accept', 'counter', 'clarify']),
  summary: z.string().min(1),
  artifactKey: z.string().min(1).default('srs'),
  operations: z.array(RequirementOperationSchema).default([]),
  rationale: z.string().optional(),
  openQuestions: z.array(z.string().min(1)).default([]),
});

export type NegotiationResponse = z.infer<typeof NegotiationResponseSchema>;

/** change_requests.status 在协商场景下的取值 */
export type NegotiationStatus = 'proposed' | 'answered' | 'applied' | 'rejected';

export interface NegotiationTurn {
  threadId: string;
  changeRequestId: string;
  projectId: string;
  originStage: StageKey;
  targetStage: StageKey;
}
