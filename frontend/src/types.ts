// 类型与 docs/frontend/api-contract.md 第 4 节保持一致

export type StageKey =
  | 'initiation' | 'requirements' | 'design'
  | 'test' | 'implementation' | 'deployment'

export type StageStatus =
  | 'not_started' | 'ready' | 'running' | 'awaiting_answers'
  | 'awaiting_approval' | 'approved' | 'stale' | 'failed'

export interface Project {
  id: string
  name: string
  oneLiner: string
  goals: string[]
  constraints: Record<string, unknown>
  glossary: Record<string, string>
  entryMode: 'scratch' | 'anchor' | 'intervention'
  anchorStage: StageKey | null
  createdAt: string
  updatedAt: string
}

export interface Stage {
  id: string
  projectId: string
  key: StageKey
  title: string
  status: StageStatus
  order: number
  approvedAt: string | null
  updatedAt: string
}

export type Block =
  | { id: string; type: 'heading'; level: 1 | 2 | 3; text: string }
  | { id: string; type: 'paragraph'; text: string }
  | { id: string; type: 'list'; items: string[] }
  | { id: string; type: 'table'; headers: string[]; rows: string[][] }
  | { id: string; type: 'diagram'; diagramKey: string }
  | { id: string; type: 'requirement'; reqId: string; text: string; priority: 'P0' | 'P1' | 'P2' }
  | { id: string; type: 'testcase'; caseId: string; title: string; steps: string[]; expected: string }
  | { id: string; type: 'code'; language: string; source: string }
  | { id: string; type: 'file'; path: string; language: string; content: string }

export interface DiagramDraft {
  key: string
  type: 'mermaid' | 'plantuml'
  title: string
  source: string
  sourceRefs: string[]
}

export interface ArtifactVersion {
  id: string
  artifactId: string
  version: number
  blocks: Block[]
  diagrams: DiagramDraft[]
  markdown: string
  author: 'agent' | 'human'
  changeSummary: string
  baseVersionId: string | null
  createdAt: string
}

export interface ArtifactDetail {
  id: string
  projectId: string
  stageKey: StageKey
  key: string
  type: string
  title: string
  status: 'draft' | 'approved'
  currentVersionId: string | null
  inferred: boolean
  inferredConfirmedAt: string | null
  createdAt: string
  updatedAt: string
  currentVersion: ArtifactVersion | null
  versions?: ArtifactVersion[]
}

export interface Question {
  id: string
  code: string
  projectId: string
  stageKey: StageKey
  text: string
  why: string
  blocking: boolean
  options: string[]
  defaultAnswer: string | null
  answer: string | null
  status: 'open' | 'answered' | 'deferred'
  createdAt: string
  answeredAt: string | null
}

export interface ReviewIssue {
  id: string
  projectId: string
  stageKey: StageKey
  runId: string
  severity: 'high' | 'medium' | 'low'
  message: string
  location: string
  suggestion: string
  resolved: boolean
  createdAt: string
}

export interface TraceLinkRecord {
  id: string
  projectId: string
  stageKey: StageKey
  from: string
  to: string
  relation: 'derives_from' | 'realizes' | 'implements' | 'verifies' | 'depends_on'
  createdAt: string
}

export interface TraceGraph {
  nodes: Array<{ id: string; type: string }>
  edges: TraceLinkRecord[]
  matrix: Array<{ requirement: string; designs: string[]; tests: string[]; covered: boolean }>
}

export interface Run {
  id: string
  projectId: string
  stageKey: StageKey
  agentKey: string
  model: string
  status: 'success' | 'failed'
  input: Record<string, unknown>
  output: Record<string, unknown> | null
  error: string | null
  durationMs: number
  createdAt: string
}

export interface StageDefinition {
  key: StageKey
  title: string
  description: string
  requiredUpstream: StageKey[]
  requiredSlots: string[]
  qualityChecks: string[]
}

export type MaterialKind = 'diagram' | 'image' | 'document' | 'code' | 'data'

/** 阶段材料：用户为该阶段上传的时序图 / 草稿 / 接口文档，作为生成依据 */
export interface StageMaterial {
  id: string
  projectId: string
  stageKey: StageKey
  kind: MaterialKind
  filename: string
  mimeType: string
  size: number
  /** 是否提取到文本（图片在无 OCR 时为 false） */
  hasText: boolean
  excerpt: string
  createdAt: string
}

export interface StageMaterialDetail extends StageMaterial {
  text: string
}

export interface StageDetail {
  project: Project
  stage: Stage
  definition: StageDefinition
  artifacts: ArtifactDetail[]
  questions: Question[]
  reviews: ReviewIssue[]
  traceLinks: TraceLinkRecord[]
  latestRun: Run | null
  canRun: boolean
  missingUpstream: StageKey[]
  reverseInference: boolean
  pendingInferredCount: number
  openNegotiations: number
  openBlockingQuestions: Question[]
  /** 本阶段已上传的材料 */
  materials: StageMaterial[]
}

export interface DialogueThread {
  id: string
  projectId: string
  stageKey: StageKey
  targetStage: StageKey | null
  type: 'review' | 'negotiation' | 'arbitration'
  status: 'open' | 'resolved' | 'escalated' | 'aborted'
  round: number
  maxRounds: number
  subject: string
  artifactId: string | null
  summary: string
  summaryUntilSeq: number
  createdAt: string
  updatedAt: string
}

export type AgentKey =
  | 'initiation' | 'requirements' | 'design' | 'test' | 'implementation' | 'deployment'
  | 'reviewer' | 'arbitrator' | 'orchestrator' | 'human'

export interface AgentMessage {
  id: string
  projectId: string
  threadId: string
  stageKey: StageKey
  runId: string | null
  seq: number
  from: AgentKey
  to: AgentKey
  kind: 'proposal' | 'critique' | 'revision' | 'accept'
    | 'reject' | 'escalate' | 'summary' | 'directive' | 'verdict'
  round: number
  content: string
  payload: Record<string, unknown>
  tokenEstimate: number
  inWindow: boolean
  createdAt: string
}

export interface ThreadSummary {
  thread: DialogueThread
  messageCount: number
  windowSize: number
  lastMessage: AgentMessage | null
}

export interface ThreadDetail {
  thread: DialogueThread
  context: { summary: string; summaryUntilSeq: number; compactedCount: number }
  window: AgentMessage[]
  messages: AgentMessage[]
}

/** 需求增量动作：后端只允许增量修改需求，避免整篇重写覆盖人工编辑 */
export type RequirementOperation =
  | { op: 'add_requirement'; reqId: string; text: string; priority: 'P0' | 'P1' | 'P2'; reason?: string }
  | { op: 'update_requirement'; reqId: string; text?: string; priority?: 'P0' | 'P1' | 'P2'; reason?: string }

export interface NegotiationResponse {
  decision: 'accept' | 'counter' | 'clarify'
  summary: string
  /** 目标产物 key，默认 srs */
  artifactKey: string
  operations: RequirementOperation[]
  /** 判断理由（后端字段名 rationale） */
  rationale?: string
  /** 上游给不出结论时的待确认问题 */
  openQuestions: string[]
}

export interface ChangeRequest {
  id: string
  projectId: string
  description: string
  reason: string | null
  impact: { seeds: string[]; nodes: string[]; stages: StageKey[]; summary: string } | null
  source: 'manual' | 'agent'
  originStage: StageKey | null
  threadId: string | null
  response: NegotiationResponse | null
  status: 'analyzed' | 'proposed' | 'answered' | 'applied' | 'rejected' | 'cancelled'
  createdAt: string
  updatedAt: string
}

export interface NegotiationItem {
  thread: DialogueThread
  change: ChangeRequest
}

/** POST /api/threads/:id/arbitrate 的返回：请求建议本身不改变线程状态 */
export interface ArbitrationResult {
  thread: DialogueThread
  scan: ArbitrationScan
  decision: ArbitrationPayload | null
  contract: { passed: boolean; errors: string[] }
  arbitrator: string
}

export interface ArbitrationScan {
  escalated: boolean
  triggers: string[]
  issues: Array<{ severity: string; location: string; message: string }>
  escalationReason: string | null
  critiqueRounds: number
  messageCount: number
}

export interface ArbitrationItem {
  thread: DialogueThread
  scan: ArbitrationScan
  /** kind=verdict 的仲裁消息；payload 内含 verdict / rationale / confidence / issues 清单 */
  arbitration: AgentMessage | null
  resolved: boolean
}

/** 仲裁建议消息的 payload 形状（后端 decision + 证据一起写入） */
export interface ArbitrationPayload {
  verdict: string
  rationale: string
  confidence: number
  acceptedIssues: string[]
  rejectedIssues: string[]
  recommendations: string[]
  requiresHumanConfirm: true
  triggers: string[]
  escalationReason: string | null
  issues: string[]
  evidence: { messages: number; critiques: number; readFullThread: boolean }
  arbitrator: string
}

export interface CompletionPlan {
  projectId: string
  entryMode: 'scratch' | 'anchor' | 'intervention'
  anchorStage: StageKey | null
  stages: Array<{
    stageKey: StageKey
    title: string
    order: number
    status: StageStatus
    direction: 'upstream' | 'anchor' | 'downstream' | 'main'
    action: 'reuse' | 'infer' | 'run' | 'blocked'
    reason: string
    artifactCount: number
    inferredPending: boolean
  }>
  next: StageKey | null
  counts: { reuse: number; infer: number; run: number; blocked: number }
  requiresConfirmation: Array<{ stageKey: StageKey; reason: string }>
  blockers: string[]
  notes: string[]
}

export interface AutopilotJob {
  id: string
  projectId: string
  entryMode: string
  anchorStage: StageKey | null
  targetStage: StageKey
  status: 'queued' | 'running' | 'paused' | 'blocked' | 'done' | 'failed' | 'cancelled'
  onBlocking: 'pause' | 'assume' | 'skip'
  autoApprove: boolean
  reviewMode: 'off' | 'record' | 'full'
  blockedReason: string | null
  cursor: number
  error: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface AutopilotStep {
  id: string
  jobId: string
  seq: number
  stageKey: StageKey
  action: 'infer' | 'forward'
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'waiting_human'
  runId: string | null
  attempts: number
  note: string | null
}

export interface AutopilotDetail {
  job: AutopilotJob
  steps: AutopilotStep[]
  counts: Record<AutopilotStep['status'], number>
  waiting: { step: AutopilotStep; reason: string } | null
  pendingInterventions: number
}

export interface Intervention {
  id: string
  projectId: string
  kind: 'directive' | 'add_constraint' | 'force_skip'
  payload: Record<string, unknown>
  status: 'pending' | 'applied' | 'rejected'
  stageKey: StageKey | null
  createdAt: string
  appliedAt: string | null
}

export interface CodeTree {
  generated: boolean
  dir: string | null
  tscAvailable: boolean
  summary: { fileCount: number; lineCount: number; languages: string[]; entryCandidates: string[] } | null
  files: Array<{ path: string; language: string; lineCount: number }>
}

export interface CodeFile {
  path: string
  language: string
  content: string
}

export interface RecheckResult {
  pass: boolean
  diagnostics: Array<{ file: string; line: number | null; code: string; message: string }>
  issues: ReviewIssue[]
}

export interface ProjectDetail {
  project: Project
  stages: Stage[]
  progress: { approved: number; total: number; percent: number }
}

export interface ProjectListItem {
  project: Project
  stages: Stage[]
  progress: { approved: number; total: number; percent: number }
}

export interface Health {
  status: string
  mode: string
  models: Record<string, string>
  time: string
}

export interface ApiError {
  code: string
  message: string
  details?: Record<string, unknown>
}

export const STAGE_ORDER: StageKey[] = [
  'initiation', 'requirements', 'design', 'test', 'implementation', 'deployment',
]

export const STAGE_TITLES: Record<StageKey, string> = {
  initiation: '立项与可行性',
  requirements: '需求分析',
  design: '设计',
  test: '测试',
  implementation: '编码实现',
  deployment: '部署与维护',
}

export const STAGE_STATUS_LABELS: Record<StageStatus, string> = {
  not_started: '未开始',
  ready: '就绪',
  running: '运行中',
  awaiting_answers: '待回答',
  awaiting_approval: '待批准',
  approved: '已批准',
  stale: '已过期',
  failed: '失败',
}

/* ---------- 模型设置（F13） ---------- */

export type AgentRole = 'generate' | 'review' | 'arbitrate' | 'negotiate' | 'compress'

export const AGENT_ROLE_META: Record<AgentRole, { title: string; desc: string }> = {
  generate: { title: '生成产物', desc: '按阶段产出文档与代码，量大，要求 JSON 稳定、能长输出' },
  review: { title: '语义评审', desc: '挑产物里的问题，必须与生成用不同模型，否则会自我认可' },
  arbitrate: { title: '仲裁裁决', desc: '读全文证据做取舍，调用频次低但要求最强推理与长上下文' },
  negotiate: { title: '需求协商', desc: '把设计要求改写成需求增量，要求严格服从字段契约' },
  compress: { title: '上下文压缩', desc: '把长对话压成摘要，高频低价值，越便宜越好' },
}

export interface ModelProviderView {
  id: string
  name: string
  baseURL: string
  keySet: boolean
  keyMask: string
}

export interface RoleAssignment {
  providerId: string
  model: string
  temperature: number
  maxTokens: number
}

export interface StageAssignment {
  providerId?: string
  model: string
}

export interface ModelSettingsView {
  mode: 'mock' | 'openai'
  defaultProviderId: string
  roles: Record<AgentRole, RoleAssignment>
  stageOverrides: Partial<Record<StageKey, StageAssignment>>
  providers: ModelProviderView[]
}

export interface ProviderPreset {
  id: string
  name: string
  baseURL: string
  models: string[]
  note?: string
}

export interface RoleDescription {
  role: AgentRole
  model: string
  provider: string
  baseURL: string
  temperature: number
  maxTokens: number
  configured: boolean
}

export interface ModelSettingsResponse {
  settings: ModelSettingsView
  presets: ProviderPreset[]
  effective: {
    mode: 'mock' | 'openai'
    roles: RoleDescription[]
    stageOverrides: Array<{ stage: string; model: string; provider: string }>
    warnings: string[]
  }
  live: boolean
  source: 'env' | 'saved'
}

export interface ModelTestResult {
  ok: boolean
  latencyMs: number
  provider: string
  model: string
  reply?: string
  usage?: { inputTokens: number; outputTokens: number }
  status?: number | null
  code?: string | null
  message?: string
}

/** 保存时的入参：apiKey 缺省表示"沿用原值"，空串表示"清除" */
export interface ModelSettingsInput {
  mode: 'mock' | 'openai'
  providers: Array<{ id: string; name: string; baseURL: string; apiKey?: string }>
  defaultProviderId: string
  roles: Record<AgentRole, RoleAssignment>
  stageOverrides: Record<string, { providerId?: string; model: string }>
}
