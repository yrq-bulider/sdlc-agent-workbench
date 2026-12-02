import type { Block, DiagramDraft, QuestionDraft, TraceLink } from './schemas';
import type { NegotiationResponse } from './negotiation';
import type { StageMaterial } from './materials';
import type { StageKey, StageStatus } from './stages';

/**
 * 项目切入方式（ADR Q1）：
 * - scratch：从立项开始顺序推进
 * - anchor：指定锚点阶段，上游反推、下游补齐
 * - intervention：运行中人工插入干预（F8 落地）
 */
export type EntryMode = 'scratch' | 'anchor' | 'intervention';

export interface Project {
  id: string;
  name: string;
  oneLiner: string;
  goals: string[];
  constraints: Record<string, unknown>;
  glossary: Record<string, string>;
  entryMode: EntryMode;
  /** 锚点阶段：entryMode=anchor 时有效 */
  anchorStage: StageKey | null;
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
  /** 由下游产物反推得到（锚点模式的向上补齐），必须人工确认后才能作为下游依据 */
  inferred: boolean;
  inferredConfirmedAt: string | null;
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

/** 反推轮次：上游产物由锚点阶段产物（或项目简报）反推得到，必须标注依据与假设 */
export interface StageInputInference {
  mode: 'reverse';
  /** 用户指定的锚点阶段 */
  anchorStage: StageKey;
  /** 反推依据：锚点已有产物，或仅有项目简报 */
  basis: 'anchor-artifacts' | 'project-brief';
  sources: StageInputUpstream[];
}

/** 阶段材料：用户上传的时序图/草稿，作为本阶段生成的输入依据 */
export interface StageInputMaterial {
  filename: string;
  kind: string;
  text: string;
}

export interface StageInput {
  project: StageInputProject;
  upstream: StageInputUpstream[];
  human: {
    instruction?: string;
    answers: StageInputAnswer[];
  };
  /** 用户上传的阶段材料，缺省表示没有上传 */
  materials?: StageInputMaterial[];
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
  inference?: StageInputInference;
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
  /** 本阶段是否处于"由锚点反推"状态（锚点模式的上游阶段） */
  reverseInference: boolean;
  /** 未人工确认的反推产物数量，>0 时不能批准 */
  pendingInferredCount: number;
  /** 本阶段发起、尚未闭环的需求协商数量（自动作业遇到它必须停下等人） */
  openNegotiations: number;
  openBlockingQuestions: Question[];
  /** 用户为本阶段上传的材料，运行时作为生成依据 */
  materials: StageMaterial[];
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
