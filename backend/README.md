# 软件工程智能体后端（MVP）

这是「软件工程全流程智能体工作台」的后端实现。目标不是一次性生成整套文档，而是把课堂上的软件工程流程做成一条**可回退、可补充、可追溯**的智能体流水线。

> 前端对接看 [`../docs/frontend/api-contract.md`](../docs/frontend/api-contract.md)：接口清单、TypeScript 类型、状态机、按钮门禁规则、页面结构建议都在那里，本文档只讲后端实现。

当前已实现：

- 项目 / 阶段 / 产物 / 版本 / 问题 / 追溯边 / 运行记录 / 评审 / 变更请求的数据模型；
- 六个阶段：立项与可行性、需求分析、概要/详细设计、测试、编码实现、部署与维护；
- 阶段门禁：上游未批准不能跑下游；有阻塞问题不能批准；
- 每个 Agent 的输入快照（项目简报 + 已批准上游产物 + 本轮问答/指令）；
- Mock / OpenAI 兼容两种 Agent 模式，没有 API Key 也能完整跑通；
- 文档块模型 + Mermaid/PlantUML 图表源码 + Markdown 渲染；
- 文档人工编辑、版本、恢复；
- 确定性评审（需求覆盖、设计落点、测试覆盖、图表引用）；
- 追溯图、变更影响分析、下游 `stale` 标记；
- 多智能体对话内核：对话线程、消息表、最近 10 条滑动窗口、超窗滚动摘要压缩（`mock` 走确定性压缩，`openai` 走便宜的 `compress` 角色模型，失败自动退回确定性压缩）；
- 评审回环：`proposal → critique → revision → … → accept / escalate`，默认只记录、可按需开启语义评审与返修；
- 需求协商：设计发现需求缺口时提出变更请求，需求 Agent 给出补充草案，人工确认后才升版并标记下游 `stale`；
- 仲裁：轮次用尽/连续批评/高优先级未解决时请求仲裁 Agent，读线程**全文**出建议（`uphold_review` / `uphold_generation` / `partial` / `insufficient_evidence`），**只建议不生效**，人工确认或覆写后才解除门禁；
- 验收契约：仲裁结论必须是合法枚举且清单自洽，缺失或非法一律 `escalate` 转人工；
- 语义评审 Agent：独立评审模型，只出问题清单不改稿；规则有 high 问题时跳过模型（省钱且避免误导）；
- 模型路由：按角色（`generate` / `review` / `arbitrate` / `negotiate` / `compress`）分配模型与供应商，支持按阶段覆盖生成模型；Agent 不再读环境变量，换模型只改配置；
- 路由可见性：`GET /api/models` 输出角色 → 模型映射、供应商、是否配置 Key、阶段覆盖与自洽性告警（Key 不外泄）；
- 阶段锚定：创建项目时指定 `anchorStage`（切入点），或在运行中 `PUT /api/projects/:id/anchor` 改锚点；锚点上游由锚点产物**反推**补齐，下游顺序补齐；
- 补齐计划：`GET /api/projects/:id/plan` 用纯函数算出每阶段该 `reuse` / `infer` / `run` 还是 `blocked`，并给出 `next`、待确认清单与阻塞项（Autopilot 的唯一输入）；
- 反推门禁：反推产物带 `inferred` 标记，未人工确认（`confirm-inferred`）不能批准该阶段，重新生成会作废上次确认；
- Autopilot 作业层：按补齐计划建作业，自动跑阶段 + 自动批准；遇反推待确认、协商未闭环、评审遗留问题时停在 `blocked` 等人，`step` 可单步推进，`run` 可后台跑完；
- 干预邮箱：`directive`（注入下一次生成）`add_constraint`（写入项目约束）`force_skip`（跳过阶段），只在阶段边界生效，不打断进行中的模型调用；
- 断点续跑：每步落库，`GET /api/autopilot/recoverable` + `POST /api/autopilot/recover` 可在进程重启后捡回未完成作业；
- 编码阶段（L2）：六阶段流程新增 `implementation`，产物用 `file` 块表达，落盘到 `<codegenRoot>/<projectId>/code/`，用固定的严格 `tsconfig` 跑 `tsc --noEmit`；诊断翻译成 `high` 评审问题后直接进返修回环，所以"自动修复"不是第二套重试逻辑；
- 代码接口：`GET /api/projects/:id/code`（文件树）、`GET .../code/file?path=`（单文件）、`POST .../code/recheck`（只重跑 `tsc`）；
- 对话只读回放接口（线程列表、线程详情、窗口与全量消息）；
- JSON / Markdown 导出（`file` 块导出为「路径 + 代码块」，路径是一等公民）。

## 技术栈

| 层 | 选择 | 说明 |
|---|---|---|
| 运行时 | Node.js 24 | 使用内置 `node:sqlite`，无需安装数据库 |
| Web 框架 | Fastify 5 + TypeScript | 轻量、启动快、类型友好 |
| 校验 | Zod 4 | 请求体和 Agent 输出都做 Schema 校验 |
| 数据库 | SQLite（`node:sqlite`） | 单文件，课程演示零运维 |
| LLM | OpenAI 兼容 SDK | 可接 DeepSeek / Qwen / OpenAI / Claude 兼容网关 |
| 测试 | Vitest + Fastify inject | 不启端口即可测 API |

> Node 24 会打印 `SQLite is an experimental feature` 警告，这是 Node 内置模块的提示，不影响当前功能。若以后要上生产，可替换为 `better-sqlite3` 或 PostgreSQL。

## 快速启动

```powershell
cd backend
npm install
Copy-Item .env.example .env
npm run seed      # 可选：创建一个“在线考试系统”样例项目
npm run dev       # http://127.0.0.1:3001
```

健康检查：

```powershell
Invoke-RestMethod http://127.0.0.1:3001/api/health
```

默认 `LLM_MODE=mock`，不调用外部模型，所有阶段都能跑通。

> 每个环境变量的默认值、六个阶段各自的输入/产物/门禁、以及「演示模式」与真实模型的差别，
> 见 [`docs/architecture/env-and-stages.md`](../docs/architecture/env-and-stages.md)。

要接真实模型，编辑 `.env`：
```ini
LLM_MODE=openai
OPENAI_API_KEY=你的 key
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-flash
```

如果 `LLM_MODE=openai` 但没有 API Key，服务会自动降级为 mock，并在日志里提示。

要区分角色模型（推荐，评审与生成不要同模型）：

```ini
OPENAI_MODEL=deepseek-flash            # 全局默认（便宜档）
LLM_MODEL_GENERATE=deepseek-v4-pro     # 生成：要结构化 + 长输出
LLM_MODEL_REVIEW=glm-5.3               # 评审：换一家，打破自洽性偏差
LLM_MODEL_ARBITRATE=deepseek-v4-pro    # 仲裁：最强 + 长上下文
LLM_MODEL_COMPRESS=deepseek-flash      # 压缩：最便宜
#LLM_STAGE_MODEL_IMPLEMENTATION=deepseek-v4-pro   # 只给实现阶段换更强模型
LLM_MAX_TOKENS_ARBITRATE=16000         # 开 thinking 的模型要把预算放大
```

配置后可用 `GET /api/models` 核对实际生效的路由与告警。各角色适合什么模型、怎么组合、常见坑，见
[`docs/architecture/model-selection.md`](../docs/architecture/model-selection.md)。

**也可以不改 `.env`**：打开前端 `http://127.0.0.1:5173/settings`，在界面上填 Key、选模型、测连通性，
保存后**立即生效、无需重启**。界面保存的配置存在本地库 `app_settings` 表，优先级高于环境变量；
点"恢复默认"即删除覆盖、退回 `.env`。接口只回传 Key 掩码，明文不出库。

## 目录结构

```text
backend/
  src/
    app.ts                  # 组装 Fastify、仓储、编排器、路由
    index.ts                # 启动入口
    config.ts               # 环境变量
    context.ts              # AppContext 类型
    domain/
      stages.ts             # 五阶段定义、门禁、顺序
      schemas.ts            # Zod Schema（Agent 输出/请求体）
      types.ts              # 领域类型
      dialogue.ts           # 对话线程 / 消息 / 角色类型
    db/
      database.ts           # node:sqlite 连接、事务、幂等迁移
      schema.ts             # 建表 SQL
      projectStageRepo.ts   # 项目/阶段仓储
      artifactRepo.ts       # 产物/版本仓储
      workflowRepo.ts       # 问题/追溯/运行/评审/变更仓储
      dialogueRepo.ts       # 对话线程与消息仓储
      seed.ts               # 样例项目
    agents/
      types.ts              # StageAgent 接口
      mockAgent.ts          # 不依赖模型的确定性 Agent
      llmAgent.ts           # OpenAI 兼容调用
      agentRunner.ts        # 模式选择 + 输出校验
      reviewerAgent.ts      # 语义评审 Agent（mock / LLM，只出问题不改稿）
      requirementResponder.ts # 需求协商应答 Agent（只出补充草案，不改文档）
      arbitrator.ts         # 仲裁 Agent（mock / LLM，只出建议不生效）
      compressorAgent.ts    # 对话压缩 Agent（compress 角色，失败退回确定性压缩）
      modelRouter.ts        # 角色 → 模型路由（供应商、温度、上限、阶段覆盖）
      jsonContent.ts        # 模型 JSON 容错解析
      normalize.ts          # 模型输出归一化
      playbooks.ts          # 系统提示词 / 输出结构
    services/
      orchestrator.ts       # 阶段运行、批准、问答、变更、导出
      contextBuilder.ts     # “上游产物 + 本轮输入”拼装
      dialogueWindow.ts     # 对话窗口、滚动摘要压缩
      reviewer.ts           # 确定性评审规则
      reviewLoop.ts         # 评审回环：critique → revision → accept / escalate
      negotiation.ts        # 需求协商：变更请求 → 补充草案 → 人工确认 → 升版
      arbitration.ts        # 仲裁：触发归类 → 全文裁决 → 验收契约 → 人工确认
      impactAnalyzer.ts     # 追溯图影响分析
      markdown.ts           # 文档块 -> Markdown
    routes/                 # REST API
  tests/api.test.ts         # 全流程 API 测试
  tests/dialogue.test.ts    # 对话窗口、压缩、回放接口
  tests/reviewLoop.test.ts  # 评审回环：返修、升级、降级
  tests/negotiation.test.ts # 需求协商：开线程、应答、确认升版、拒绝、裁决门禁
  tests/arbitration.test.ts # 仲裁：建议不生效、契约违规、人工覆写、触发归类
  tests/modelRouter.test.ts # 模型路由：角色优先级、旧变量兼容、阶段覆盖、缺 Key、压缩降级
  tests/anchoring.test.ts   # 阶段锚定：补齐计划、反推产物确认门禁、锚点冲突
  tests/autopilot.test.ts   # 自动作业：计划转步骤、遇阻分流、人工闭环后续跑、干预邮箱
  tests/codegen.test.ts     # 编码阶段：路径安全、落盘重建、tsc 诊断转评审问题、代码接口
  tests/migration.test.ts   # 老库幂等升级：补列、默认值、老数据保留、重复启动不报错
```

## 核心流程

```text
创建项目
  → 立项/可行性 run
  → 立项/可行性 approve
  → 需求分析 run
  → 需求分析 approve
  → 设计 run
       ├─ 如果有 blocking 问题 → 回答 → 重新 run
       └─ 没有 blocking 问题 → approve
  → 测试 run
  → 测试 approve
  → 导出 / 变更分析
```

每次 `run` 都会保存：

- 当次输入快照：项目、已批准上游产物、本轮问答/指令、阶段配置；
- Agent 原始输出（归一化后）；
- 产物版本与 Markdown；
- 问题、追溯边、评审问题；
- token 用量、模型名、耗时。

### 评审模式

每个阶段 `run` 默认走 `record`，可用 body 参数切换：

| 模式 | 行为 | 用途 |
|---|---|---|
| `off` | 不建对话线程 | 调试、批量重跑 |
| `record`（默认） | 记录确定性评审的 proposal / critique / accept，不返修 | 低成本留痕，答辩时能回放"谁评审了什么" |
| `full` | 无 high 问题时调用语义评审；有问题返修（默认 2 轮），用尽 `escalate` 升级仲裁 | 演示完整多智能体协作 |

- 有阻塞问题时产物不完整，**不进入评审**；回答后重跑再评。
- 返修会产生新的 `artifact_versions` 与一条 `runs` 记录；对话消息用 `run_id` 关联运行审计。
- 语义评审模型由 `OPENAI_REVIEW_MODEL` 指定，建议与生成模型不同（避免同模型自洽性偏差）。
- 评审模型不可用时降级为"无额外问题"，不阻塞主流程；返修调用失败则 `escalate`，不会把整个阶段标 `failed`。
- 仲裁模型由 `OPENAI_ARBITRATION_MODEL` 指定（留空复用评审模型）；仲裁读线程全文，不裁剪窗口。

### 仲裁怎么走

```text
评审升级（escalate）
  → POST /api/threads/:id/arbitrate            仲裁建议，线程仍 escalated
  → POST /api/threads/:id/arbitration/confirm   人工确认（accept）或覆写（verdict）
  → 线程 resolved，阶段才能 approve
```

- AI 建议**永远不解锁批准**：门禁只认 `escalate` 之后由 `human` 发出的 `verdict` / `accept`。
- 契约失败（枚举非法、清单不自洽、调用异常）→ 写 `escalate` 转人工，不产生 `verdict`。

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查，返回当前 Agent 模式与生成/评审/仲裁模型名 |
| GET | `/api/models` | 模型路由全表：角色、模型、供应商、是否配置 Key、阶段覆盖、告警 |
| GET | `/api/models/:role` | 单个角色的路由详情（`generate` 附带阶段覆盖） |
| GET | `/api/stages` | 阶段定义列表 |
| POST | `/api/projects` | 创建项目，自动创建 6 个阶段 |
| GET | `/api/projects` | 项目列表 |
| GET | `/api/projects/:id` | 项目详情 + 阶段进度 |
| PATCH | `/api/projects/:id` | 修改项目简报 |
| DELETE | `/api/projects/:id` | 删除项目（级联删除） |
| GET | `/api/projects/:id/stages/:stage` | 阶段详情：产物、问题、评审、可运行状态 |
| POST | `/api/projects/:id/stages/:stage/run` | 运行阶段，body 可传 `instruction`、`reviewMode`（`off`/`record`/`full`）、`maxReviewRounds` |
| POST | `/api/projects/:id/stages/:stage/approve` | 批准阶段 |
| GET | `/api/projects/:id/artifacts` | 项目全部产物 |
| GET | `/api/artifacts/:id` | 产物详情（含当前版本和全部版本） |
| GET | `/api/artifacts/:id/versions` | 版本列表 |
| PATCH | `/api/artifacts/:id` | 人工编辑，创建 human 版本 |
| POST | `/api/artifacts/:id/restore` | 恢复到指定版本（创建新版本） |
| POST | `/api/questions/:id/answer` | 回答阶段问题，可 `useDefault=true` |
| GET | `/api/projects/:id/trace` | 追溯图 + 需求覆盖矩阵 |
| POST | `/api/projects/:id/change-requests` | 创建变更请求并做影响分析 |
| GET | `/api/projects/:id/change-requests` | 变更列表 |
| GET | `/api/change-requests/:id` | 变更详情 |
| POST | `/api/change-requests/:id/apply` | 应用变更：把受影响阶段标为 stale |
| GET | `/api/projects/:id/export` | 导出 JSON 文档包 |
| GET | `/api/projects/:id/export/markdown` | 导出合并 Markdown |
| GET | `/api/projects/:id/dialogue` | 对话线程列表，可按 `stage`、`type` 过滤 |
| GET | `/api/threads/:id` | 线程详情：摘要、窗口消息、全量消息 |
| GET | `/api/projects/:id/negotiations` | 协商列表：线程 + 对应变更请求 |
| POST | `/api/threads/:id/respond` | 让上游 Agent 应答协商，产出补充草案（不落版） |
| POST | `/api/change-requests/:id/confirm` | 人工确认，body `{accept, comment}`；采纳才升版 |
| POST | `/api/threads/:id/resolve` | 人工裁决升级仲裁的线程，body `{verdict, comment}` |
| GET | `/api/projects/:id/arbitrations` | 项目内所有待裁决线程 + 触发理由 + 已有建议 |
| GET | `/api/threads/:id/arbitration` | 单线程的触发归类、仲裁建议原文、是否已裁决 |
| POST | `/api/threads/:id/arbitrate` | 请求仲裁 Agent 出建议（只写消息，不改状态） |
| POST | `/api/threads/:id/arbitration/confirm` | 人工确认/覆写建议，body `{accept, comment, verdict}` |
| GET | `/api/projects/:id/plan` | 补齐计划：每阶段的 `action`（`reuse`/`infer`/`run`/`blocked`）、`next`、待确认清单、阻塞项 |
| PUT | `/api/projects/:id/anchor` | 设置或清除锚点（切入点），body `{stageKey: "design" \| null}`；下游已批准时返回 `ANCHOR_CONFLICT` |
| POST | `/api/projects/:id/stages/:stage/confirm-inferred` | 人工确认该阶段的反推产物（未确认不能批准该阶段） |
| POST | `/api/projects/:id/autopilot` | 建自动作业，body `{onBlocking, autoApprove, reviewMode, targetStage}`；返回作业 + 步骤清单 |
| GET | `/api/projects/:id/autopilot` | 项目的作业列表 |
| GET | `/api/autopilot/:jobId` | 作业详情：步骤状态统计、当前停在哪一步、待处理干预数 |
| POST | `/api/autopilot/:jobId/run` | 后台执行（202），进度靠详情轮询 |
| POST | `/api/autopilot/:jobId/step` | 同步执行一步，返回 `outcome`（advance/wait_human/skip/fail/finished） |
| POST | `/api/autopilot/:jobId/pause` · `resume` · `cancel` · `retry` | 人工拨动作业状态机 |
| GET | `/api/autopilot/recoverable` | 未跑完的作业（进程重启后） |
| POST | `/api/autopilot/recover` | 一键续跑全部未完成作业 |
| POST | `/api/projects/:id/interventions` | 投递干预，body `{kind, ...}`：`directive`/`add_constraint`/`force_skip` |
| GET | `/api/projects/:id/code` | 代码文件树（`generated`、`summary`、每文件行数，不含全文） |
| GET | `/api/projects/:id/code/file?path=` | 单个代码文件内容 |
| POST | `/api/projects/:id/code/recheck` | 只重跑 `tsc --noEmit`，返回 `pass` 与诊断问题 |
| GET | `/api/projects/:id/interventions` | 干预列表，可按 `status` 过滤 |
| POST | `/api/interventions/:interventionId/reject` | 撤回尚未被消费的干预 |
| GET | `/api/runs/:id` | 单次运行记录（输入/输出/耗时） |

### 常见 409 错误码

| 错误码 | 含义 |
|---|---|
| `UPSTREAM_NOT_APPROVED` | 上游阶段还没批准 |
| `BLOCKING_QUESTIONS` | 有阻塞问题未回答 |
| `UPSTREAM_EMPTY` | 上游阶段没有已批准产物 |
| `NO_ARTIFACTS` | 本阶段没有可批准产物 |
| `UNRESOLVED_REVIEW_ISSUES` | 有高优先级评审问题，不能批准 |
| `PENDING_NEGOTIATION` | 本阶段被要求补充，协商尚未确认/拒绝 |
| `ESCALATED_UNRESOLVED` | 有升级仲裁的线程还没人工裁决（AI 建议不算） |
| `NO_RESPONSE` | 协商还没应答（或应答是 clarify），不能确认升版 |
| `NO_ARBITRATION` | 尚未请求仲裁建议，不能人工确认 |
| `ALREADY_ARBITRATED` | 该线程已有仲裁建议，请确认或覆写 |
| `ALREADY_RESOLVED` | 线程已有裁决记录 |
| `THREAD_NOT_ESCALATED` | 线程没有升级，不需要仲裁 |
| `VERDICT_REQUIRED` | 不采纳建议时必须给人工裁决结论 |
| `ANSWER_REQUIRED` | 回答为空且未使用默认值 |
| `INFERRED_NEEDS_CONFIRM` | 本阶段产物是反推得到的，必须人工确认后才能批准 |
| `ANCHOR_CONFLICT` | 锚点下游已有批准阶段，改锚点会让其失去依据 |
| `NO_INFERRED_ARTIFACTS` | 本阶段没有反推产物，无需确认 |
| `JOB_ALREADY_ACTIVE` | 该项目已有进行中的自动作业 |
| `JOB_ALREADY_RUNNING` | 作业正在被另一条循环执行 |
| `JOB_FINISHED` | 作业已结束，不能再暂停/继续/取消 |
| `NOTHING_TO_DO` | 补齐计划里没有需要执行的阶段 |
| `CODE_NOT_GENERATED` | 该项目还没有落盘的代码，需先跑编码阶段 |
| `TSC_NOT_AVAILABLE` | 本机未安装 typescript，无法做类型检查 |
| `INVALID_PROJECT_ID` | 项目 ID 不符合白名单（防路径注入） |

## 用 PowerShell 跑一遍

```powershell
$base = 'http://127.0.0.1:3001'

# 1. 创建项目
$body = @{
  name = '实验室设备预约'
  oneLiner = '面向实验室师生提供设备预约、审批和冲突检测。'
  goals = @('完成设备预约闭环', '支持管理员审批')
  constraints = @{ tech = 'React + FastAPI'; team = '2 人'; period = '4 周' }
  glossary = @{ 设备 = '可预约的实验室设备'; 预约 = '某个时间段的设备使用申请' }
} | ConvertTo-Json -Depth 6

$project = Invoke-RestMethod -Method Post -Uri "$base/api/projects" -ContentType 'application/json' -Body $body
$projectId = $project.project.id
$projectId

# 2. 立项
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/initiation/run" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/initiation/approve" -ContentType 'application/json' -Body '{}'

# 3. 需求
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/requirements/run" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/requirements/approve" -ContentType 'application/json' -Body '{}'

# 4. 设计（第一次会返回 blocking 问题）
$design = Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/design/run" -ContentType 'application/json' -Body '{}'
$design.stage.status
$question = $design.questions | Where-Object { $_.blocking -and $_.status -eq 'open' } | Select-Object -First 1
$question

# 5. 回答后重跑设计
$answer = @{ answer = '需要，失败回滚' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$base/api/questions/$($question.id)/answer" -ContentType 'application/json' -Body $answer
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/design/run" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/design/approve" -ContentType 'application/json' -Body '{}'

# 6. 测试
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/test/run" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/test/approve" -ContentType 'application/json' -Body '{}'

# 7. 编码（会落盘并跑 tsc，失败自动返修）
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/implementation/run" -ContentType 'application/json' -Body '{"reviewMode":"full"}'
Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/stages/implementation/approve" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod "$base/api/projects/$projectId/code"

# 8. 追溯与变更
Invoke-RestMethod "$base/api/projects/$projectId/trace"
$changeBody = @{ description = '增加站内聊天功能，支持未读消息' } | ConvertTo-Json
$change = Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/change-requests" -ContentType 'application/json' -Body $changeBody
$change.impact
Invoke-RestMethod -Method Post -Uri "$base/api/change-requests/$($change.id)/apply" -ContentType 'application/json' -Body '{}'

# 9. 导出
Invoke-RestMethod "$base/api/projects/$projectId/export/markdown"
```

> 注意：PowerShell 的 `$PID` 是只读自动变量，示例里用 `$projectId`，不要改成 `$pid`。

## 人工编辑产物

先取产物：

```powershell
$artifact = Invoke-RestMethod "$base/api/artifacts/$artifactId"
$blocks = $artifact.currentVersion.blocks
```

修改其中某个块（例如第一个段落），然后提交完整 `blocks`：

```powershell
$blocks[1].text = '这是人工修改后的说明。'
$patch = @{ blocks = $blocks; changeSummary = '人工补充说明' } | ConvertTo-Json -Depth 20
Invoke-RestMethod -Method Patch -Uri "$base/api/artifacts/$artifactId" -ContentType 'application/json' -Body $patch
```

人工编辑会创建 `author=human` 的新版本；`restore` 也会创建新版本，不删除历史。

重新运行阶段时，`origin=human` 的块会按块 ID 保留，并在新版本的 `changeSummary` 中标记“保留 N 个人工块”；如果模型生成了新的块 ID，则按位置尽量匹配，避免人工修改被静默覆盖。

### 变更与 `stale`

`POST /api/change-requests` 会从描述中提取 `FR-001`、`UC-02`、`API-04` 这类节点 ID，沿追溯图 BFS 找影响范围；如果描述里没有 ID，则从需求节点出发。`apply` 只把受影响的阶段标记为 `stale`，不自动重写；前端可以提示用户逐个增量重跑。

## Agent 模式

### Mock 模式

`LLM_MODE=mock`（默认）：

- 不依赖网络和 API Key；
- 根据项目简报生成结构完整的需求、设计、测试、部署文档；
- 设计阶段会故意抛出一个 blocking 问题，用来演示“设计发现需求缺口 → 补充 → 重跑”；
- `reviewMode=full` 时会模拟“语义评审发现问题 → 返修 → 复审通过”，整条协作链离线可复现；
- 适合课程演示、前端联调、自动化测试。

### OpenAI 兼容模式

`LLM_MODE=openai`：

- 通过 `OPENAI_BASE_URL` 接 DeepSeek / Qwen / OpenAI 等兼容接口；
- 强制 JSON 输出；失败时去掉 `response_format` 再试一次；
- 输出会经过 `normalize.ts` 归一化和 Zod 校验；
- 语义评审走 `review` 角色模型，仲裁走 `arbitrate` 角色模型，结论必须通过验收契约校验；
- 若模型输出不合法，会返回 500 并记录运行失败，不会写入半成品。

### 模型路由（F6）

Agent 代码里没有模型名，只有角色。`ModelRouter.resolve(role, {stageKey?})` 负责把角色翻译成具体模型：

| 角色 | 干什么 | 建议 |
|---|---|---|
| `generate` | 生成阶段产物 | 便宜、结构化输出稳定 |
| `review` | 语义评审 | 更强，且与 `generate` 不同（ADR B4） |
| `arbitrate` | 仲裁裁决建议 | 最强，需读全文证据 |
| `negotiate` | 需求协商应答 | 服从性与准确性优先 |
| `compress` | 上下文压缩 | 最便宜最快 |

解析优先级：`LLM_MODEL_<ROLE>` → 旧变量（`OPENAI_REVIEW_MODEL` / `OPENAI_ARBITRATION_MODEL`）→ `OPENAI_MODEL`。供应商可用 `LLM_BASE_URL_<ROLE>` + `LLM_API_KEY_<ROLE>` 单独指定；生成模型还能用 `LLM_STAGE_MODEL_<STAGE>` 按阶段覆盖。

- 角色缺 Key 时，调用该角色返回 `503 LLM_NOT_CONFIGURED`（带 role/model/baseURL），不影响其他角色与进程启动；
- 评审/仲裁与生成同模型时，启动日志与 `/api/models` 都会给出自洽性偏差告警；
- `runs.model` 记录**实际**使用的模型（含阶段覆盖后的型号），不是 `mock/openai` 模式名。

## 测试

```powershell
npm test
```

覆盖：

- 健康检查与项目创建；
- 上游未批准时拒绝运行下游；
- 立项 → 需求 → 设计（blocking 问题 → 回答 → 重跑）→ 测试 → 追溯 → 变更 → 导出；
- 人工编辑创建新版本、恢复旧版本；
- 评审对话：record 模式记录 proposal / accept，full 模式跑通 critique → revision → accept；
- 确定性 high 问题跳过语义评审、轮次用尽升级仲裁、评审模型故障降级；
- 需求协商：设计提出变更 → 需求应答（不落版）→ 人工确认升版 v2 → 下游 stale；
- 协商拒绝不升版、重复运行不重复开线程、`clarify` 不能确认、升级仲裁必须裁决才能批准；
- 仲裁：请求建议后线程仍为 `escalated`（AI 建议不解锁批准）、人工确认后放行、人工覆写留痕；
- 仲裁验收契约：verdict 非法枚举 / `uphold_review` 空清单 / `partial` 缺单边清单 / Agent 抛错，四种都转人工且不产生 verdict；
- 触发归类：两轮批评同一问题同时标记 `repeated_critique` 与 `unresolved_high`；
- 模型路由：角色优先级、旧变量兼容、阶段覆盖、跨供应商客户端复用、缺 Key 报 503、同模型告警、`/api/models` 不泄露 Key；
- 上下文压缩：走 `compress` 角色并裁到 200 字，模型故障时退回确定性压缩不丢上下文；
- 阶段锚定：补齐计划、反推产物确认门禁、锚点冲突与清除；
- Autopilot：计划转步骤、遇阻分流（pause/assume/skip）、协商闭环后继续跑到 `done`、干预邮箱生效；
- 编码阶段：路径安全（绝对路径/盘符/`..` 全部拒绝且不落盘到工作目录外）、重新生成清旧文件、`tsc` 诊断翻成 `high` 评审问题、代码接口。

## 当前未做（下一步）

- SSE/WebSocket 流式输出（目前 `run` 是同步返回，前端可轮询 `GET /api/runs/:id`）；
- DOCX / PDF / XLSX 导出（当前是 JSON + Markdown）；
- 用户认证、多租户、权限；
- 前端工作台。

## 设计说明

### 为什么用显式状态机，而不是一上来上 LangGraph/CrewAI

课程演示需要能讲清楚“这一步为什么能跑、为什么不能跑、产物从哪来”。显式状态机只有几百行，门禁、回退、`stale` 都能直接定位；等流程稳定后，再把 `AgentRunner` 换成 LangGraph 不影响上层。

### 为什么文档要按块存

如果只存一整段 Markdown，“只改第三节”只能让模型重写全文。按块存之后：

- 可以只把目标块 + 相邻块 + 追溯边发给模型；
- 可以按块 diff；
- 可以记录 `origin=human`，重跑时保护人工修改；
- 可以按块类型映射到 DOCX 样式。

### 为什么评审分两段

先跑确定性规则，再决定要不要花模型调用：

1. **确定性规则**（`reviewer.ts`）保底：需求有没有设计落点、有没有测试覆盖、图表引用是否存在、ID 是否重复。规则可解释、可复现、不烧 token。
2. **语义评审**（`reviewerAgent.ts`）只在规则没有 `high` 问题时介入，查"需求写了退款、设计里没有退款接口"这类一致性问题。

这不是为了省钱而妥协，而是评审分工：硬规则交给代码（永不懈怠、无自洽偏差），语义判断交给独立模型（只出问题不改稿，对应 Fagan 正式评审的角色分离）。规则先拦住 `high` 问题，也避免把明显残缺的产物送进模型、拿到一堆误报。
