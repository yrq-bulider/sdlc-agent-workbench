# 前端对接契约（v1）

> 面向：负责前端工作台设计与实现的同学 / 另一个模型。
> 对应后端状态：`main` 分支，F1–F9 全部完成（六阶段 + 锚定 + Autopilot + 编码落盘校验）。
> 后端只有 HTTP JSON 接口，**没有 SSE / WebSocket，没有鉴权**，前端不需要登录页。

---

## 1. 运行约定

| 项 | 值 |
|---|---|
| 基地址 | `http://127.0.0.1:3001` |
| 跨域 | 默认 `CORS_ORIGIN=*`（允许任意来源），生产可配逗号分隔白名单 |
| 内容类型 | 一律 `application/json`，唯一例外是 Markdown 导出（`text/markdown`） |
| 鉴权 | 无。单人项目，本地运行 |
| 分页 | 无。所有列表一次性返回，前端自行虚拟滚动 |
| 时间格式 | ISO 8601 字符串（`2026-12-02T04:07:43.000Z`），前端本地化 |
| 主键 | UUID 字符串 |

启动后端：

```bash
cd backend && npm install && npm run dev     # 默认 LLM_MODE=mock，不调外部模型也能跑通全流程
```

健康检查（前端启动时探活）：

```jsonc
// GET /api/health
{ "status": "ok", "mode": "mock", "models": { "generate": "mock", "review": "mock", "arbitrate": "mock" }, "time": "..." }
```

`mode` 为 `mock` 时界面上建议加一条"演示模式：产物由规则生成，非真实模型输出"的横幅——否则用户会以为模型能力就是这样。

---

## 2. 错误信封

所有非 2xx 响应结构统一：

```jsonc
{
  "error": {
    "code": "UPSTREAM_NOT_APPROVED",   // 机器可读，前端按这个分支
    "message": "上游阶段尚未批准，不能批准本阶段",  // 可直接展示
    "details": { "missingUpstream": ["test"] }      // 可选，结构化补充
  }
}
```

前端处理原则：**先看 `code`、再看 `message`**。`message` 是中文人话，可直接 Toast；但按钮禁用/引导跳转必须靠 `code` 或字段判断，不要匹配文案。

完整错误码见 `backend/README.md` 的「错误码」表，前端至少要为这几个做专门引导：

| code | 前端该做什么 |
|---|---|
| `UPSTREAM_NOT_APPROVED` | 高亮 `details.missingUpstream` 里的阶段，给"去上游"链接 |
| `UNRESOLVED_REVIEW_ISSUES` | 滚到评审问题列表，按 `high` 排序 |
| `PENDING_NEGOTIATION` | 跳到协商列表，提示"先让需求 Agent 应答并确认" |
| `ESCALATED_UNRESOLVED` | 跳到仲裁卡片，提示"AI 建议不算裁决，需要你点确认" |
| `INFERRED_NEEDS_CONFIRM` | 跳到该阶段产物，显示"由下游反推，需人工确认"按钮 |
| `ANCHOR_CONFLICT` | 提示"锚点下游已批准，改锚点会让下游失去依据" |
| `CODE_NOT_GENERATED` | 引导先跑编码阶段 |
| `TSC_NOT_AVAILABLE` | 提示装 typescript，功能降级但界面不要报错崩 |

---

## 3. 核心概念（决定 UI 结构，先读这段）

1. **六个阶段，顺序推进**：`initiation → requirements → design → test → implementation → deployment`。阶段是**看板的列**，不是标签页。
2. **产物是"块"的数组**，不是一段 Markdown。块有类型（标题/段落/列表/表格/图表/需求/用例/代码/文件），前端按类型渲染成不同组件，这是界面能做得比"文档预览"好看的根本原因。
3. **三条协作线程**：评审（`review`）、协商（`negotiation`）、仲裁（`arbitration`）。它们是"多智能体在对话"的可视化素材，消息 `kind` 有 9 种，界面用不同气泡样式区分即可。
4. **两种推进方式**：手动（`run` + `approve`）与自动作业（Autopilot）。自动作业遇阻会停在 `blocked` 等人，所以界面必须能显示"现在卡在哪、卡的原因、要我去做什么"。
5. **切入点（锚点）**：用户可以只做一个阶段，系统反推上游、顺序补齐下游。反推产物带 `inferred` 标记，**必须人工确认后才能批准**——界面要给这个确认动作留位置。

---

## 4. 数据类型（可直接复制到前端 `types.ts`）

```ts
export type StageKey =
  | 'initiation' | 'requirements' | 'design'
  | 'test' | 'implementation' | 'deployment';

export type StageStatus =
  | 'not_started' | 'ready' | 'running' | 'awaiting_answers'
  | 'awaiting_approval' | 'approved' | 'stale' | 'failed';

export interface Project {
  id: string;
  name: string;
  oneLiner: string;
  goals: string[];
  constraints: Record<string, unknown>;
  glossary: Record<string, string>;
  entryMode: 'scratch' | 'anchor' | 'intervention';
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
```

### 4.1 块模型（渲染的核心）

```ts
export type Block =
  | { id: string; type: 'heading'; level: 1 | 2 | 3; text: string }
  | { id: string; type: 'paragraph'; text: string }
  | { id: string; type: 'list'; items: string[] }
  | { id: string; type: 'table'; headers: string[]; rows: string[][] }
  | { id: string; type: 'diagram'; diagramKey: string }
  | { id: string; type: 'requirement'; reqId: string; text: string; priority: 'P0' | 'P1' | 'P2' }
  | { id: string; type: 'testcase'; caseId: string; title: string; steps: string[]; expected: string }
  | { id: string; type: 'code'; language: string; source: string }
  | { id: string; type: 'file'; path: string; language: string; content: string };
```

`diagram` 块只是引用，真正的内容在同层 `diagrams` 数组里：

```ts
export interface DiagramDraft {
  key: string;
  type: 'mermaid' | 'plantuml';
  title: string;
  source: string;          // Mermaid / PlantUML 源码
  sourceRefs: string[];
}
```

> Mermaid 建议用 `mermaid` 包渲染，PlantUML 用图片服务或直接降级为代码块。渲染失败时**必须**降级显示源码，不能白屏。

### 4.2 产物

```ts
export interface ArtifactVersion {
  id: string; artifactId: string; version: number;
  blocks: Block[]; diagrams: DiagramDraft[]; markdown: string;
  author: 'agent' | 'human';
  changeSummary: string;
  baseVersionId: string | null;
  createdAt: string;
}

export interface ArtifactDetail {
  id: string; projectId: string; stageKey: StageKey;
  key: string; type: string; title: string;
  status: 'draft' | 'approved';
  currentVersionId: string | null;
  inferred: boolean;                    // 由下游反推得到
  inferredConfirmedAt: string | null;   // null = 还没人工确认
  createdAt: string; updatedAt: string;
  currentVersion: ArtifactVersion | null;
  versions?: ArtifactVersion[];
}
```

### 4.3 阶段详情（前端最常请求的一个接口）

```ts
export interface StageDetail {
  project: Project;
  stage: Stage;
  definition: {
    key: StageKey; title: string; description: string;
    requiredUpstream: StageKey[];
    requiredSlots: string[];     // 本阶段必须覆盖的主题，可做"完成度"清单
    qualityChecks: string[];     // 质量检查项
  };
  artifacts: ArtifactDetail[];
  questions: Question[];
  reviews: ReviewIssue[];
  traceLinks: TraceLinkRecord[];
  latestRun: Run | null;
  canRun: boolean;               // 上游是否就绪
  missingUpstream: StageKey[];
  reverseInference: boolean;     // 本阶段处于锚点上游、产物是反推的
  pendingInferredCount: number;  // >0 时不能批准
  openNegotiations: number;      // 本阶段发起、尚未闭环的协商数
  openBlockingQuestions: Question[];
  materials: StageMaterial[];     // 本阶段已上传的材料（只带摘要，不带全文）
}

/** 阶段材料：软件工程每个阶段的"输入"载体 */
export interface StageMaterial {
  id: string;
  projectId: string;
  stageKey: StageKey;
  kind: 'diagram' | 'image' | 'document' | 'code' | 'data';
  filename: string;
  mimeType: string;
  size: number;
  hasText: boolean;   // 图片等无文本材料为 false，仍会作为"已提供的依据"进入上下文
  excerpt: string;    // 前 200 字，列表展示用
  createdAt: string;
}
```

**这 5 个字段就是按钮禁用逻辑的全部依据**，不需要前端自己推门禁规则：`canRun`、`pendingInferredCount`、`openBlockingQuestions.length`、`openNegotiations`、`reviews.filter(high && !resolved)`。

### 4.4 问题 / 评审 / 追溯

```ts
export interface Question {
  id: string; code: string; projectId: string; stageKey: StageKey;
  text: string; why: string;
  blocking: boolean;
  options: string[];             // 可为空数组
  defaultAnswer: string | null;
  answer: string | null;
  status: 'open' | 'answered' | 'deferred';
  createdAt: string; answeredAt: string | null;
}

export interface ReviewIssue {
  id: string; projectId: string; stageKey: StageKey; runId: string;
  severity: 'high' | 'medium' | 'low';
  message: string; location: string; suggestion: string;
  resolved: boolean;
  createdAt: string;
}

export interface TraceLinkRecord {
  id: string; projectId: string; stageKey: StageKey;
  from: string; to: string;
  relation: 'derives_from' | 'realizes' | 'implements' | 'verifies' | 'depends_on';
  createdAt: string;
}

export interface TraceGraph {
  nodes: Array<{ id: string; type: string }>;
  edges: TraceLinkRecord[];
  matrix: Array<{ requirement: string; designs: string[]; tests: string[]; covered: boolean }>;
}
```

### 4.5 对话线程（多智能体"互相说话"的可视化）

```ts
export interface DialogueThread {
  id: string; projectId: string; stageKey: StageKey;
  targetStage: StageKey | null;      // 协商线程的被请求方
  type: 'review' | 'negotiation' | 'arbitration';
  status: 'open' | 'resolved' | 'escalated' | 'aborted';
  round: number; maxRounds: number;
  subject: string;
  artifactId: string | null;
  summary: string;                   // 滚动摘要（10 条窗口之外的压缩结果）
  summaryUntilSeq: number;
  createdAt: string; updatedAt: string;
}

export interface AgentMessage {
  id: string; projectId: string; threadId: string; stageKey: StageKey;
  runId: string | null;
  seq: number;                       // 线程内自增，用来排序
  from: AgentKey; to: AgentKey;
  kind: 'proposal' | 'critique' | 'revision' | 'accept'
      | 'reject' | 'escalate' | 'summary' | 'directive' | 'verdict';
  round: number;
  content: string;
  payload: Record<string, unknown>;
  tokenEstimate: number;
  inWindow: boolean;                 // false = 已滑出 10 条窗口，被摘要覆盖
  createdAt: string;
}

export type AgentKey =
  | 'initiation' | 'requirements' | 'design' | 'test' | 'implementation' | 'deployment'
  | 'reviewer' | 'arbitrator' | 'orchestrator' | 'human';
```

`GET /api/threads/:id` 返回三份数据，界面上要区别对待：

```ts
{
  thread: DialogueThread,
  context: { summary: string; summaryUntilSeq: number; compactedCount: number },
  window: AgentMessage[],   // 送给模型的那 10 条
  messages: AgentMessage[]  // 全量，按 seq 升序
}
```

> 建议：默认渲染 `messages`，但在 `summaryUntilSeq` 位置插入一条折叠条「上方 N 条已压缩为摘要」，展开显示 `context.summary`。这个细节能把"上下文窗口"这个抽象机制变成用户看得见的东西。

### 4.6 协商与仲裁

```ts
export interface ChangeRequest {
  id: string; projectId: string;
  description: string; reason: string | null;
  impact: { seeds: string[]; nodes: string[]; stages: StageKey[]; summary: string } | null;
  source: 'manual' | 'agent';
  originStage: StageKey | null;
  threadId: string | null;           // 人工变更请求没有线程
  response: NegotiationResponse | null;  // 草案，确认前不落版
  status: 'analyzed' | 'proposed' | 'answered' | 'applied' | 'rejected' | 'cancelled';
  createdAt: string; updatedAt: string;
}

export type RequirementOperation =
  | { op: 'add_requirement'; reqId: string; text: string; priority: 'P0'|'P1'|'P2'; reason?: string }
  | { op: 'update_requirement'; reqId: string; text?: string; priority?: 'P0'|'P1'|'P2'; reason?: string };

export interface NegotiationResponse {
  decision: 'accept' | 'counter' | 'clarify';
  summary: string;                    // 一句话说明补了什么
  artifactKey: string;                // 目标产物，默认 srs
  operations: RequirementOperation[]; // 只允许需求增量修改，不整篇重写
  rationale?: string;
  openQuestions: string[];            // decision=clarify 时上游抛回的问题
}
```

仲裁结论**永远只是建议**：`requiresHumanConfirm` 恒为 `true`。界面上不能用"采纳建议"一个按钮草草了事，必须提供"确认"和"覆写（填自己的 verdict）"两条路，否则会误导用户以为 AI 已经有决定权。

### 4.7 补齐计划与自动作业

```ts
export interface CompletionPlan {
  projectId: string;
  entryMode: 'scratch' | 'anchor' | 'intervention';
  anchorStage: StageKey | null;
  stages: Array<{
    stageKey: StageKey;
    title: string;
    order: number;
    status: StageStatus;
    direction: 'upstream' | 'anchor' | 'downstream' | 'main';
    action: 'reuse' | 'infer' | 'run' | 'blocked';
    reason: string;              // 人话理由，可直接展示（答辩时很好用）
    artifactCount: number;
    inferredPending: boolean;    // 反推产物还没确认
  }>;
  next: StageKey | null;
  counts: { reuse: number; infer: number; run: number; blocked: number };
  requiresConfirmation: Array<{ stageKey: StageKey; reason: string }>;
  blockers: string[];            // 阻塞原因（字符串，直接展示）
  notes: string[];
}

export interface AutopilotJob {
  id: string; projectId: string;
  entryMode: string; anchorStage: StageKey | null;
  targetStage: StageKey;
  status: 'queued' | 'running' | 'paused' | 'blocked' | 'done' | 'failed' | 'cancelled';
  onBlocking: 'pause' | 'assume' | 'skip';
  autoApprove: boolean;
  reviewMode: 'off' | 'record' | 'full';
  blockedReason: string | null;
  cursor: number;
  error: string | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
}

export interface AutopilotStep {
  id: string; jobId: string;
  seq: number; stageKey: StageKey;
  action: 'infer' | 'forward';        // infer = 反推上游，forward = 正常推进
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'waiting_human';
  runId: string | null; attempts: number;
  note: string | null;
}

// GET /api/autopilot/:jobId
{
  job: AutopilotJob,
  steps: AutopilotStep[],
  counts: Record<AutopilotStep['status'], number>,
  waiting: { step: AutopilotStep; reason: string } | null,  // 卡在哪、为什么
  pendingInterventions: number
}
```

### 4.8 代码产物

```ts
// GET /api/projects/:id/code
{
  generated: boolean;
  dir: string | null;
  tscAvailable: boolean;
  summary: { fileCount: number; lineCount: number; languages: string[]; entryCandidates: string[] } | null;
  files: Array<{ path: string; language: string; lineCount: number }>;   // 不含全文
}

// GET /api/projects/:id/code/file?path=src/index.ts
{ path: string; language: string; content: string }
```

文件树按路径字符串自行组装成树（`path.split('/')`），后端不返回嵌套结构。

---

## 5. 状态机（界面上"为什么这个按钮是灰的"的唯一解释）

### 5.1 阶段

| 状态 | 含义 | 可以做什么 |
|---|---|---|
| `not_started` | 从未运行 | `run`（需上游已批准） |
| `ready` | 上游就绪待运行 | `run` |
| `running` | 正在生成 | 只读，按钮 loading |
| `awaiting_answers` | 有 blocking 问题没答 | 回答问题 → 自动进入可重跑 |
| `awaiting_approval` | 有产物待批准 | `approve` |
| `approved` | 已批准，可作下游依据 | 可重新 `run`（会置下游 `stale`） |
| `stale` | 上游升版，本阶段产物过期 | 重新 `run` |
| `failed` | 运行失败 | `run` 重试，看 `latestRun.error` |

### 5.2 作业

`queued → running → (done | failed | cancelled | paused | blocked)`。`blocked` 是**正常状态**，不是错误——它表示"等你处理某事"，`waiting.reason` 会告诉你等什么。

### 5.3 线程

`open → resolved`（达成一致）/ `escalated`（升级仲裁）/ `aborted`（人工终止）。

---

## 6. 接口清单

### 6.1 项目与阶段

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects` | 项目列表 `{items: [{project, stages, progress}]}`（和详情同构，列表卡片要画六点进度，缺 stages 就得再打 N 次请求） |
| POST | `/api/projects` | 创建项目，body `{name, oneLiner, goals?, constraints?, glossary?, anchorStage?}`；自动建 6 个阶段 |
| GET | `/api/projects/:id` | 项目详情 + `stages[]` + `progress.percent` |
| PATCH | `/api/projects/:id` | 改简报 |
| DELETE | `/api/projects/:id` | 级联删除 |
| GET | `/api/projects/:id/stages/:stage` | **阶段详情**（见 4.3） |
| POST | `/api/projects/:id/stages/:stage/run` | 运行，body `{instruction?, reviewMode?, maxReviewRounds?}` |
| POST | `/api/projects/:id/stages/:stage/approve` | 批准 |
| GET | `/api/projects/:id/artifacts` | 全部产物（`{items: ArtifactDetail[]}`） |
| GET | `/api/artifacts/:id` | 产物 + 当前版本 + `versions` 历史 |
| GET | `/api/artifacts/:id/versions` | 版本历史列表 |
| PATCH | `/api/artifacts/:id` | 人工保存新版本，body `{blocks, diagrams?, changeSummary?}`（`blocks` 至少 1 个） |
| POST | `/api/artifacts/:id/restore` | 恢复旧版本，body `{versionId}` |

### 6.2 问答

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/questions/:id/answer` | 回答，body `{answer}`；`answer` 为空且无默认值报 `ANSWER_REQUIRED` |

> 问题没有独立的列表接口：它随阶段详情 `detail.questions` 一起返回（含已回答的历史问题）。回答完 `blocking` 问题后，需要重新 `run` 该阶段，答案才会被吸收进生成上下文。

### 6.3 追溯与导出

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/trace` | `TraceGraph`：节点、边、需求覆盖矩阵 |
| GET | `/api/projects/:id/export` | JSON 文档包（按阶段分组，含 `markdown`） |
| GET | `/api/projects/:id/export/markdown` | `text/markdown` 全文 |

### 6.4 变更

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/projects/:id/change-requests` | 手动提变更，body `{description, reason?, affectedNodes?}`，返回影响分析 |
| GET | `/api/projects/:id/change-requests` | 变更列表 |
| GET | `/api/change-requests/:id` | 单个变更（含 `response` 草案与 `impact`） |
| POST | `/api/change-requests/:id/apply` | 应用变更（置下游 `stale`） |

### 6.5 对话

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/dialogue?stage=&type=` | 线程列表 `{items: [{thread, messageCount, compactedCount, windowSize, lastMessage}]}`，与详情接口同为 `{thread, ...}` 嵌套，禁止平铺 |
| GET | `/api/threads/:id` | 线程 + 摘要 + 窗口 + 全量消息 |

### 6.6 协商

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/negotiations` | 列表：`{thread, change}` |
| POST | `/api/threads/:id/respond` | 让上游 Agent 应答，生成 `response` 草案（**不落版**） |
| POST | `/api/change-requests/:id/confirm` | 人工确认，body `{accept: true, comment?}`；确认后才升版并置下游 `stale` |
| POST | `/api/threads/:id/resolve` | 人工裁决线程，body `{verdict, comment?}`；用于拒绝升版或给不带建议的线程定论 |

### 6.7 仲裁

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/arbitrations` | 待裁决线程 + 触发理由 + 已有建议 |
| GET | `/api/threads/:id/arbitration` | 单个线程的仲裁记录与建议 |
| POST | `/api/threads/:id/arbitrate` | 请求 AI 建议（返回建议，线程仍为 `escalated`） |
| POST | `/api/threads/:id/arbitration/confirm` | 人工确认/覆写，body `{accept, comment?, verdict?}`；**只有这一步能让线程 `resolved`** |

### 6.8 阶段材料（每个阶段的上传入口）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/projects/:id/stages/:stage/materials` | 上传，body `{filename, mimeType?, text?, contentBase64?, kind?}`；`text` 与 `contentBase64` **二选一**，单文件上限 4MB |
| GET | `/api/projects/:id/stages/:stage/materials` | 本阶段材料列表 `{items: StageMaterial[]}` |
| GET | `/api/projects/:id/materials` | 项目全部材料 |
| GET | `/api/materials/:id` | 单份材料详情（含 `text` 全文） |
| GET | `/api/materials/:id/content` | 原始文件：图片直接返二进制，文本返原文，`Content-Disposition: inline` |
| DELETE | `/api/materials/:id` | 删除材料并清理落盘文件 |

约定：文本类（`.md/.mmd/.puml/.json/.sql` 及代码后缀）由服务端解码为文本进入生成上下文；图片只记元数据，`hasText=false` 但仍作为「已提供的输入依据」告知智能体。材料**不改变阶段状态**，只影响下一轮 `run` 的 `input.materials`，因此运行记录里能查到这次产物用了哪些材料。

### 6.9 锚定

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/plan` | `CompletionPlan` |
| PUT | `/api/projects/:id/anchor` | body `{stageKey: StageKey \| null}`；`null` 清除锚点 |
| POST | `/api/projects/:id/stages/:stage/confirm-inferred` | 确认反推产物 |

### 6.10 自动作业与干预

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/projects/:id/autopilot` | 建作业，body `{onBlocking?, autoApprove?, reviewMode?, targetStage?}` → **201** |
| GET | `/api/projects/:id/autopilot` | 作业列表 |
| GET | `/api/autopilot/:jobId` | 作业详情（见 4.7） |
| POST | `/api/autopilot/:jobId/run` | 后台执行 → **202**，之后轮询详情 |
| POST | `/api/autopilot/:jobId/step` | 同步跑一步，返回 `{outcome: 'advance'\|'wait_human'\|'skip'\|'fail'\|'finished'}` |
| POST | `/api/autopilot/:jobId/pause` · `resume` · `cancel` · `retry` | 拨动状态机 |
| GET | `/api/autopilot/recoverable` | 未跑完的作业（重启后） |
| POST | `/api/autopilot/recover` | 一键续跑 |
| POST | `/api/projects/:id/interventions` | 投递干预：`{kind:'directive', text}` / `{kind:'add_constraint', key, value}` / `{kind:'force_skip', stageKey}` |
| GET | `/api/projects/:id/interventions?status=` | 干预列表（`pending`/`applied`/`rejected`） |

### 6.11 代码

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/code` | 文件树（元信息） |
| GET | `/api/projects/:id/code/file?path=` | 单文件全文 |
| POST | `/api/projects/:id/code/recheck` | 只重跑 `tsc`，返回 `{pass, diagnostics[], issues[]}` |

### 6.12 模型设置（可视化配置）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/settings/models` | 当前设置（Key 已脱敏）、预置供应商、实际生效路由、`source`（`env` / `saved`） |
| PUT | `/api/settings/models` | 保存并**立即热生效**，无需重启后端 |
| DELETE | `/api/settings/models` | 删除界面覆盖，退回环境变量配置 |
| POST | `/api/settings/models/test` | 真实发一次最小请求，区分 Key 错 / 地址错 / 模型名错 |

保存体：

```jsonc
{
  "mode": "openai",                 // mock | openai
  "providers": [                    // 供应商 = baseURL + Key，角色只引用 id
    { "id": "p-1", "name": "DeepSeek", "baseURL": "https://api.deepseek.com/v1", "apiKey": "sk-..." }
  ],
  "defaultProviderId": "p-1",
  "roles": {                        // 五个角色必须全给
    "generate":  { "providerId": "p-1", "model": "deepseek-flash", "temperature": 0.3, "maxTokens": 16000 },
    "review":    { "providerId": "p-2", "model": "glm-5.3", "temperature": 0.1, "maxTokens": 2000 },
    "arbitrate": { "providerId": "p-1", "model": "deepseek-v4-pro", "temperature": 0.1, "maxTokens": 16000 },
    "negotiate": { "providerId": "p-1", "model": "deepseek-flash", "temperature": 0.2, "maxTokens": 2000 },
    "compress":  { "providerId": "p-1", "model": "deepseek-flash", "temperature": 0.2, "maxTokens": 600 }
  },
  "stageOverrides": { "implementation": { "model": "deepseek-v4-pro" } }  // providerId 省略则继承 generate
}
```

关键约定：

- **Key 只写不读**：`apiKey` 缺省表示"沿用原 Key"，空串表示"清除"；响应一律只给 `keySet` + `keyMask`，明文不出接口、不进日志。
- `stageOverrides` 允许只给部分阶段；引用不存在的 provider 或未知阶段返回 400（`PROVIDER_NOT_FOUND` / `DEFAULT_PROVIDER_NOT_FOUND` / `UNKNOWN_STAGE`），且**校验失败不改动已生效配置**。
- 保存时先热应用再落库，`GET /api/health` 的 `mode` 与 `GET /api/models` 会立刻反映新值。

### 6.13 其他

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/models` | 角色 → 模型映射、是否配 Key、阶段覆盖、告警（Key 不回传） |
| GET | `/api/runs/:id` | 单次运行记录（含 `input` 快照，可做"这次给了模型什么"抽屉） |

---

## 7. 三条典型流程（照这个顺序做联调，最快跑通）

### A. 从零做一个项目（顺序模式）

```
POST /api/projects                      → 6 个阶段，全部 not_started
POST .../stages/initiation/run          → 产物 + 可能的问题
POST .../stages/initiation/approve
POST .../stages/requirements/run
POST .../stages/requirements/approve
... 依次到 deployment
GET  .../export/markdown                → 拿到全文
```

### B. 只做一个阶段（锚点模式）

```
POST /api/projects {anchorStage: 'design'}   → entryMode=anchor
GET  /api/projects/:id/plan                  → design 上游全部 infer
POST .../stages/initiation/run               → 反推立项
POST .../stages/initiation/confirm-inferred  → 必须确认
POST .../stages/initiation/approve
（requirements 同理）
POST .../stages/design/run                   → 锚点阶段正常生成
```

### C. 全自动跑完（Autopilot）

```
POST /api/projects/:id/autopilot {onBlocking:'pause', autoApprove:true, reviewMode:'full'}
POST /api/autopilot/:jobId/run                → 202
轮询 GET /api/autopilot/:jobId                → 800ms 一次
  status=blocked → 读 waiting.reason，按原因去处理
     · 反推待确认 → POST .../confirm-inferred
     · 协商未闭环 → POST /api/threads/:id/respond + POST /api/change-requests/:id/confirm
     · 评审遗留   → 修产物或清问题
  处理完 POST /api/autopilot/:jobId/resume
POST /api/autopilot/:jobId/run                → 继续跑到 done
```

---

## 8. 页面与组件映射（建议结构，可按设计调整）

```
/                        项目列表（卡片：名称、进度环、阶段状态点、最后更新时间）
/projects/new            创建项目（含"切入点"选择器：顺序 / 只做某阶段）
/projects/:id            工作台（主界面）
   ├─ 顶部：项目简报、进度、Autopilot 控制条、干预邮箱入口
   ├─ 左：六阶段看板（纵向，每列一个阶段卡片，显示状态徽标 + 阻塞原因）
   ├─ 中：当前阶段详情
   │    ├─ 产物渲染器（按 Block 类型分发，见下表）
   │    ├─ 评审问题面板（按 severity 分组，high 置顶）
   │    ├─ 问题面板（blocking 的用醒目样式 + 默认答案一键填入）
   │    └─ 操作区（运行 / 停止 / 批准 / 确认反推 / 重新校验代码）
   └─ 右：协作侧栏（Tab：对话时间线 / 协商 / 仲裁 / 追溯 / 代码 / 运行记录）
```

### 8.1 块类型 → 组件

| 块 | 组件 | 备注 |
|---|---|---|
| `heading` | 标题 | `level` 映射 h1–h3；产物第一个 heading 可提升为页面标题 |
| `paragraph` | 正文 | 支持 `**粗体**`` `code` ` 的最小行内渲染即可 |
| `list` | 无序列表 | |
| `table` | 表格 | 必须支持横向滚动；表头吸顶 |
| `diagram` | 图表容器 | 按 `key` 从 `diagrams` 找源码渲染；失败降级为代码块 + 复制按钮 |
| `requirement` | 需求卡片 | 显示 `reqId` 徽标 + 优先级色块（P0 红 / P1 橙 / P2 灰） |
| `testcase` | 用例卡片 | 步骤用有序列表，预期结果单独高亮 |
| `code` | 代码块 | 语法高亮 + 复制 |
| `file` | **文件卡片** | 头部显示 `path`（等宽字体）+ 语言标签 + 行数，正文折叠代码；编码阶段的主要展示形态 |

> `file` 块是 F9 新增的，容易被漏掉。如果块渲染器用 `switch` 穷举，记得加上，否则编码阶段的产物会渲染成一片空白。

### 8.2 门禁按钮规则（照抄即可，别自己推）

| 按钮 | 启用条件 | 禁用提示 |
|---|---|---|
| 运行阶段 | `detail.canRun === true` 且 `stage.status !== 'running'` | `canRun=false` → 「上游 [missingUpstream] 未批准」 |
| 批准阶段 | `stage.status === 'awaiting_approval'` 且 `pendingInferredCount === 0` 且 无 `high` 未解决评审 且 `openNegotiations === 0` | 分别提示"先确认反推产物""先处理高危评审问题""先闭环协商" |
| 确认反推 | `pendingInferredCount > 0` 或 `reverseInference` | — |
| 重新校验代码 | 编码阶段 `approved` 或 `awaiting_approval` | 无产物时提示先运行 |
| 建 Autopilot | 无进行中的作业（`queued/running/paused/blocked`） | 「已有进行中的作业」 |

### 8.3 侧栏"卡片"的信息设计

- **协商卡片**：左"设计要求需求方补充什么"（`change.description` + `reason`），右"需求 Agent 的草案"（`response.summary` + `rationale` + `operations` 逐条按 `reqId/priority/text/reason` 展示），底部两个按钮：确认升版 / 拒绝。要点：草案**未落版**，界面上必须显式标注"确认后才生效"。
- **仲裁卡片**：触发理由（`scan.triggers` 经 `TRIGGER_LABELS` 译成人话）+ AI 建议（`arbitration.payload` 的 `verdict` / `rationale` / `confidence` / `acceptedIssues` / `rejectedIssues` / `evidence`）+ 两个动作：确认 / 覆写。要点：AI 建议不能显示成"结论"，用"建议"措辞 + 需要你确认的角标。
- **追溯矩阵**：`matrix` 每一行一条需求，`designs` / `tests` 为空即为断链，用红色标出。这是最能体现"多智能体协作产物质量"的界面，建议给足视觉权重。

---

## 9. 轮询与性能约定

| 场景 | 策略 |
|---|---|
| 阶段 `run` | 同步返回，可能 3–20 秒（真实模型）。按钮转 loading，**超时设 120s**；期间不要自动重试（会重复生成） |
| Autopilot `run` | 202 立即返回，之后 **800ms** 轮询 `GET /api/autopilot/:jobId` 直到终态；终态后停 |
| 对话时间线 | 打开时拉一次全量；有新消息时重新拉（无推送） |
| 代码文件 | 点击才拉单文件，不要一次拉全部（`/code` 不含全文就是为此设计） |

不要做的事：

- 不要在前端自己算门禁（后端已经算好并给出原因），否则规则一改前端就错。
- 不要假设有 SSE/WebSocket，目前没有。
- 不要在 `run` 未返回时点第二次，会真的再跑一遍（会升版、会花 token）。

---

## 10. 已知缺口（这些不是 bug，是还没做）

- 无鉴权、无多租户（单人本地跑）。
- 无列表分页、无搜索、无排序接口。
- 无 SSE，长任务靠轮询。
- 无 DOCX / PDF 导出（只有 JSON + Markdown）。
- 图表只存源码，不存渲染图。
- 代码产物只做类型检查，不执行、不跑测试。

---

## 11. 前端自测清单

联调时按顺序过一遍，能覆盖所有状态：

1. 创建项目 → 看板 6 列都是 `not_started`。
2. 直接点"运行需求" → 应被禁用且提示上游未批准（`canRun=false`）。
3. 跑立项 → 出现产物（`heading/paragraph/table` 都能渲染）→ 批准。
4. 跑需求 → 批准；跑设计 → 可能返回 `awaiting_answers`，答完 blocking 问题后重跑。
5. 设计阶段可能开协商 → 侧栏协商卡片出现 → 应答 → 确认升版 → 下游应出现 `stale` 徽标。
6. 跑编码 → 产物里有 `file` 块（文件卡片），侧栏代码 Tab 能读到文件树和单文件。
7. 建 Autopilot（`reviewMode: 'full'`, `autoApprove: true`）→ 观察 `blocked` 与 `waiting.reason` → 处理后 `resume` → 跑到 `done`。
8. 建第二个 Autopilot → 应返回 `409 NOTHING_TO_DO`（无活可干），前端要能优雅提示。
9. 创建 `anchorStage: 'design'` 的项目 → 计划接口显示上游 `infer` → 跑上游后产物带"待确认"角标 → 不确认时点批准应被拒（`INFERRED_NEEDS_CONFIRM`）。
10. 导出 Markdown → 检查 `file` 块导出为「路径 + 代码块」。

---

## 12. 术语表

| 术语 | 含义 |
|---|---|
| 锚点 / 切入点 | 用户只做某一个阶段，系统据它反推上游、补齐下游 |
| 反推（infer） | 由下游产物倒推上游产物，必须人工确认 |
| 补齐计划（plan） | 每阶段 reuse / infer / run / blocked 的判定结果 |
| 评审回环 | proposal → critique → revision → accept，最多 2 轮后 escalate |
| 协商 | 下游发现上游缺失，要求上游补充；人工确认后才升版 |
| 仲裁 | 评审僵局时 AI 给建议，**只建议不生效** |
| 干预邮箱 | 人工随时投递指令，只在阶段边界生效 |
| 门禁 | 阶段能否批准的判定，错误码即原因 |
