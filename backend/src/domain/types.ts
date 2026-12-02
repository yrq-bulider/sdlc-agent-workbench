import type { Block, DiagramDraft, QuestionDraft, TraceLink } from './schemas';
import type { NegotiationResponse } from './negotiation';
import type { StageKey, StageStatus } from './stages';

export interface Project {
  id: string;
  name: string;
  oneLiner: string;
  goals: string[];
  constraints: Record<string, unknown>;
  glossary: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface Stage {
  id: string;
  projectId: string;
  key: StageKey;
  title: string;
  status: StageStatus;
  order: number;
  approvedAt: string | null;
  updatedAt: string;
}

export type ArtifactStatus = 'draft' | 'approved';

export interface Artifact {
  id: string;
  projectId: string;
  stageKey: StageKey;
  key: string;
  type: string;
  title: string;
  status: ArtifactStatus;
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactVersion {
  id: string;
  artifactId: string;
  version: number;
  blocks: Block[];
  diagrams: DiagramDraft[];
  markdown: string;
  author: 'agent' | 'human';
  changeSummary: string;
  baseVersionId: string | null;
  createdAt: string;
}

export interface ArtifactDetail extends Artifact {
  currentVersion: ArtifactVersion | null;
  versions?: ArtifactVersion[];
}

export interface Question {
  id: string;
  code: string;
  projectId: string;
  stageKey: StageKey;
  text: string;
  why: string;
  blocking: boolean;
  options: string[];
  defaultAnswer: string | null;
  answer: string | null;
  status: 'open' | 'answered' | 'deferred';
  createdAt: string;
  answeredAt: string | null;
}

export interface TraceLinkRecord extends TraceLink {
  id: string;
  projectId: string;
  stageKey: StageKey;
  createdAt: string;
}

export interface Run {
  id: string;
  projectId: string;
  stageKey: StageKey;
  agent: string;
  status: 'running' | 'succeeded' | 'failed';
  model: string;
  input: unknown;
  output: unknown;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReviewIssue {
  id: string;
  projectId: string;
  stageKey: StageKey;
  runId: string;
  severity: 'high' | 'medium' | 'low';
  message: string;
  location: string;
  suggestion: string;
  resolved: boolean;
  createdAt: string;
}

export interface ChangeRequest {
  id: string;
  projectId: string;
  description: string;
  reason: string | null;
  impact: ImpactResult | null;
  /** manual=人工提出；agent=下游阶段在协商中提出 */
  source: 'manual' | 'agent';
  originStage: StageKey | null;
  /** 协商线程；人工变更请求没有线程 */
  threadId: string | null;
  /** 需求 Agent 给出的补充草案（确认前不落版） */
  response: NegotiationResponse | null;
  status: 'analyzed' | 'proposed' | 'answered' | 'applied' | 'rejected' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export interface ImpactResult {
  seeds: string[];
  nodes: string[];
  stages: StageKey[];
  summary: string;
}

export interface StageInputProject {
  id: string;
  name: string;
  oneLiner: string;
  goals: string[];
  constraints: Record<string, unknown>;
  glossary: Record<string, string>;
}

export interface StageInputUpstream {
  stageKey: StageKey;
  artifactKey: string;
  title: string;
  version: number;
  markdown: string;
}

export interface StageInputAnswer {
  questionId: string;
  code: string;
  text: string;
  answer: string;
}

/** 返修轮次的评审意见，见 agent-collaboration.md 4. 评审回环 */
export interface StageInputReview {
  round: number;
  /** 上一轮线程摘要，避免返修时丢失历史上下文 */
  summary?: string;
  issues: ReviewIssueInput[];
}

export interface StageInput {
  project: StageInputProject;
  upstream: StageInputUpstream[];
  human: {
    instruction?: string;
    answers: StageInputAnswer[];
  };
  stage: {
    key: StageKey;
    title: string;
    requiredSlots: string[];
    qualityChecks: string[];
    template: string;
  };
  changeRequest?: {
    id: string;
    description: string;
  };
  review?: StageInputReview;
}

export interface StageDetail {
  project: Project;
  stage: Stage;
  definition: {
    key: StageKey;
    title: string;
    description: string;
    requiredUpstream: StageKey[];
    requiredSlots: string[];
    qualityChecks: string[];
  };
  artifacts: ArtifactDetail[];
  questions: Question[];
  reviews: ReviewIssue[];
  traceLinks: TraceLinkRecord[];
  latestRun: Run | null;
  canRun: boolean;
  missingUpstream: StageKey[];
  openBlockingQuestions: Question[];
}

export interface TraceMatrixRow {
  requirement: string;
  designs: string[];
  tests: string[];
  covered: boolean;
}

export interface TraceGraph {
  nodes: Array<{ id: string; type: string }>;
  edges: TraceLinkRecord[];
  matrix: TraceMatrixRow[];
}

export interface ReviewIssueInput {
  severity: 'high' | 'medium' | 'low';
  message: string;
  location: string;
  suggestion: string;
  /** 语义评审给出的证据（需求 ID、接口 ID、块 ID 等），只进消息 payload，不入 reviews 表 */
  evidence?: string[];
}

export interface QuestionDraftInput extends QuestionDraft {
  status?: 'open' | 'answered' | 'deferred';
}
