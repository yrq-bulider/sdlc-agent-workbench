import { z } from 'zod';
import { STAGE_KEYS } from './stages';

const StageKeySchema = z.enum(STAGE_KEYS);

const blockBase = {
  id: z.string().min(1),
  origin: z.enum(['agent', 'human']).optional(),
  locked: z.boolean().optional(),
};

export const HeadingBlockSchema = z.object({
  ...blockBase,
  type: z.literal('heading'),
  level: z.number().int().min(1).max(3),
  text: z.string().min(1),
});

export const ParagraphBlockSchema = z.object({
  ...blockBase,
  type: z.literal('paragraph'),
  text: z.string().min(1),
  sourceRefs: z.array(z.string()).optional(),
});

export const ListBlockSchema = z.object({
  ...blockBase,
  type: z.literal('list'),
  items: z.array(z.string().min(1)).min(1),
});

export const TableBlockSchema = z.object({
  ...blockBase,
  type: z.literal('table'),
  headers: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string())),
});

export const DiagramBlockSchema = z.object({
  ...blockBase,
  type: z.literal('diagram'),
  diagramKey: z.string().min(1),
});

export const RequirementBlockSchema = z.object({
  ...blockBase,
  type: z.literal('requirement'),
  reqId: z.string().min(1),
  text: z.string().min(1),
  priority: z.enum(['P0', 'P1', 'P2']),
});

export const TestCaseBlockSchema = z.object({
  ...blockBase,
  type: z.literal('testcase'),
  caseId: z.string().min(1),
  title: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1),
  expected: z.string().min(1),
});

export const CodeBlockSchema = z.object({
  ...blockBase,
  type: z.literal('code'),
  language: z.string().min(1),
  source: z.string(),
});

/**
 * 代码文件块（F9）：一个块 = 一个文件，路径相对工程根。
 * 用相对路径而不是绝对路径，是为了落盘时能做路径校验（禁止 .. 与盘符）。
 */
export const FileBlockSchema = z.object({
  ...blockBase,
  type: z.literal('file'),
  path: z.string().min(1).max(300),
  language: z.string().min(1),
  content: z.string(),
});

export const BlockSchema = z.discriminatedUnion('type', [
  HeadingBlockSchema,
  ParagraphBlockSchema,
  ListBlockSchema,
  TableBlockSchema,
  DiagramBlockSchema,
  RequirementBlockSchema,
  TestCaseBlockSchema,
  CodeBlockSchema,
  FileBlockSchema,
]);

export const ArtifactDraftSchema = z.object({
  key: z.string().min(1),
  type: z.string().min(1),
  title: z.string().min(1),
  blocks: z.array(BlockSchema).min(1),
  sourceRefs: z.array(z.string()).default([]),
});

export const DiagramDraftSchema = z.object({
  key: z.string().min(1),
  type: z.enum(['mermaid', 'plantuml']),
  title: z.string().min(1),
  source: z.string().min(1),
  sourceRefs: z.array(z.string()).default([]),
});

export const QuestionDraftSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  why: z.string().min(1),
  blocking: z.boolean().default(true),
  options: z.array(z.string()).default([]),
  defaultAnswer: z.string().optional(),
});

export const AssumptionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  impact: z.string().min(1),
  source: z.string().optional(),
});

export const TraceLinkSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  relation: z.enum(['derives_from', 'realizes', 'implements', 'verifies', 'depends_on']),
});

export const CheckItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  passed: z.boolean(),
  note: z.string().optional(),
});

export const ChangeRequestDraftSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  reason: z.string().optional(),
  suggestedScope: z.array(z.string()).default([]),
});

export const StageOutputSchema = z.object({
  stage: z.string().min(1),
  summary: z.string().min(1),
  artifacts: z.array(ArtifactDraftSchema).min(1),
  diagrams: z.array(DiagramDraftSchema).default([]),
  questions: z.array(QuestionDraftSchema).default([]),
  assumptions: z.array(AssumptionSchema).default([]),
  traceLinks: z.array(TraceLinkSchema).default([]),
  changeRequests: z.array(ChangeRequestDraftSchema).default([]),
  selfCheck: z.array(CheckItemSchema).default([]),
  sourceRefs: z.array(z.string()).default([]),
});

export const CreateProjectSchema = z.object({
  name: z.string().min(1).max(120),
  oneLiner: z.string().min(1).max(500),
  goals: z.array(z.string().min(1)).default([]),
  constraints: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    )
    .default({}),
  glossary: z.record(z.string(), z.string()).default({}),
  /** 切入点：从某个阶段开始（anchor），其余阶段由系统反推补齐 */
  anchorStage: StageKeySchema.nullish(),
});

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  oneLiner: z.string().min(1).max(500).optional(),
  goals: z.array(z.string().min(1)).optional(),
  constraints: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    )
    .optional(),
  glossary: z.record(z.string(), z.string()).optional(),
});

export const ReviewIssueSchema = z.object({
  severity: z.enum(['high', 'medium', 'low']),
  message: z.string().min(1),
  location: z.string().min(1),
  suggestion: z.string().min(1),
  evidence: z.array(z.string()).optional(),
});

/** 语义评审 Agent 的结构化输出（B1：确定性规则通过后才调用） */
export const SemanticReviewResponseSchema = z.object({
  issues: z.array(ReviewIssueSchema).default([]),
});

export const RunStageSchema = z.object({
  instruction: z.string().max(4000).optional(),
  changeRequestId: z.string().optional(),
  /** off=不记录；record=只记录评审对话（默认）；full=语义评审 + 返修回环 */
  reviewMode: z.enum(['off', 'record', 'full']).optional(),
  maxReviewRounds: z.number().int().min(1).max(5).optional(),
});

export const ApproveStageSchema = z.object({
  comment: z.string().max(2000).optional(),
});

export const AnswerQuestionSchema = z
  .object({
    answer: z.string().max(4000).optional(),
    useDefault: z.boolean().default(false),
  })
  .refine((value) => value.useDefault || Boolean(value.answer?.trim()), {
    message: 'answer 不能为空，或设置 useDefault=true',
  });

export const PatchArtifactSchema = z.object({
  blocks: z.array(BlockSchema).min(1),
  diagrams: z.array(DiagramDraftSchema).optional(),
  changeSummary: z.string().max(500).optional(),
});

export const CreateChangeRequestSchema = z.object({
  description: z.string().min(3).max(4000),
  reason: z.string().max(2000).optional(),
  affectedNodes: z.array(z.string().min(1)).optional(),
});

export type Block = z.infer<typeof BlockSchema>;
export type FileBlock = z.infer<typeof FileBlockSchema>;
export type ArtifactDraft = z.infer<typeof ArtifactDraftSchema>;
export type DiagramDraft = z.infer<typeof DiagramDraftSchema>;
export type QuestionDraft = z.infer<typeof QuestionDraftSchema>;
export type Assumption = z.infer<typeof AssumptionSchema>;
export type TraceLink = z.infer<typeof TraceLinkSchema>;
export type CheckItem = z.infer<typeof CheckItemSchema>;
export type ChangeRequestDraft = z.infer<typeof ChangeRequestDraftSchema>;
export type StageOutput = z.infer<typeof StageOutputSchema>;
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;
export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>;
