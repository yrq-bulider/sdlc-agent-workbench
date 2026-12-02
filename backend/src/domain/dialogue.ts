import type { StageKey } from './stages';

/** 参与协作的角色标识，见 docs/architecture/agent-collaboration.md 2.1 */
export const AGENT_KEYS = [
  'initiation',
  'requirements',
  'design',
  'test',
  'implementation',
  'deployment',
  'reviewer',
  'arbitrator',
  'orchestrator',
  'human',
] as const;

export type AgentKey = (typeof AGENT_KEYS)[number];

export const MESSAGE_KINDS = [
  'proposal',
  'critique',
  'revision',
  'accept',
  'reject',
  'escalate',
  'summary',
  'directive',
  'verdict',
] as const;

export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const THREAD_TYPES = ['review', 'negotiation', 'arbitration'] as const;
export type ThreadType = (typeof THREAD_TYPES)[number];

export const THREAD_STATUSES = ['open', 'resolved', 'escalated', 'aborted'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export interface DialogueThread {
  id: string;
  projectId: string;
  stageKey: StageKey;
  /** 协商线程的被请求方（如设计要求需求补充时 = requirements）；评审线程为 null */
  targetStage: StageKey | null;
  type: ThreadType;
  status: ThreadStatus;
  round: number;
  maxRounds: number;
  subject: string;
  artifactId: string | null;
  summary: string;
  summaryUntilSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentMessage {
  id: string;
  projectId: string;
  threadId: string;
  stageKey: StageKey;
  runId: string | null;
  seq: number;
  from: AgentKey;
  to: AgentKey;
  kind: MessageKind;
  round: number;
  content: string;
  payload: Record<string, unknown>;
  tokenEstimate: number;
  inWindow: boolean;
  createdAt: string;
}

export interface AppendMessageInput {
  projectId: string;
  threadId: string;
  stageKey: StageKey;
  from: AgentKey;
  to: AgentKey;
  kind: MessageKind;
  content: string;
  payload?: Record<string, unknown>;
  runId?: string | null;
  round?: number;
}

/** 送给模型/前端的一段对话上下文 */
export interface ThreadContext {
  threadId: string;
  summary: string;
  summaryUntilSeq: number;
  messages: AgentMessage[];
  compactedCount: number;
}

export interface CompactResult {
  compacted: number;
  summaryUntilSeq: number;
  usedFallback: boolean;
}
