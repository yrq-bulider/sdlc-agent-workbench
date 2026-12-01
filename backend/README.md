# 软件工程智能体后端（MVP）

这是「软件工程全流程智能体工作台」的后端实现。目标不是一次性生成整套文档，而是把课堂上的软件工程流程做成一条**可回退、可补充、可追溯**的智能体流水线。

当前已实现：

- 项目 / 阶段 / 产物 / 版本 / 问题 / 追溯边 / 运行记录 / 评审 / 变更请求的数据模型；
- 五个阶段：立项与可行性、需求分析、概要/详细设计、测试、部署与维护；
- 阶段门禁：上游未批准不能跑下游；有阻塞问题不能批准；
- 每个 Agent 的输入快照（项目简报 + 已批准上游产物 + 本轮问答/指令）；
- Mock / OpenAI 兼容两种 Agent 模式，没有 API Key 也能完整跑通；
- 文档块模型 + Mermaid/PlantUML 图表源码 + Markdown 渲染；
- 文档人工编辑、版本、恢复；
- 确定性评审（需求覆盖、设计落点、测试覆盖、图表引用）；
- 追溯图、变更影响分析、下游 `stale` 标记；
- 多智能体对话内核：对话线程、消息表、最近 10 条滑动窗口、超窗滚动摘要压缩；
- 对话只读回放接口（线程列表、线程详情、窗口与全量消息）；
- JSON / Markdown 导出。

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
npm run seed      # 可选：创建一个“校园二手交易平台”样例项目
npm run dev       # http://127.0.0.1:3001
```

健康检查：

```powershell
Invoke-RestMethod http://127.0.0.1:3001/api/health
```

默认 `LLM_MODE=mock`，不调用外部模型，所有阶段都能跑通。要接真实模型，编辑 `.env`：

```ini
LLM_MODE=openai
OPENAI_API_KEY=你的 key
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-chat
```

如果 `LLM_MODE=openai` 但没有 API Key，服务会自动降级为 mock，并在日志里提示。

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
      normalize.ts          # 模型输出归一化
      playbooks.ts          # 系统提示词 / 输出结构
    services/
      orchestrator.ts       # 阶段运行、批准、问答、变更、导出
      contextBuilder.ts     # “上游产物 + 本轮输入”拼装
      dialogueWindow.ts     # 对话窗口、滚动摘要压缩
      reviewer.ts           # 确定性评审
      impactAnalyzer.ts     # 追溯图影响分析
      markdown.ts           # 文档块 -> Markdown
    routes/                 # REST API
  tests/api.test.ts         # 全流程 API 测试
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

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查，返回当前 Agent 模式 |
| GET | `/api/stages` | 阶段定义列表 |
| POST | `/api/projects` | 创建项目，自动创建 5 个阶段 |
| GET | `/api/projects` | 项目列表 |
| GET | `/api/projects/:id` | 项目详情 + 阶段进度 |
| PATCH | `/api/projects/:id` | 修改项目简报 |
| DELETE | `/api/projects/:id` | 删除项目（级联删除） |
| GET | `/api/projects/:id/stages/:stage` | 阶段详情：产物、问题、评审、可运行状态 |
| POST | `/api/projects/:id/stages/:stage/run` | 运行阶段，body 可传 `instruction` |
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
| GET | `/api/runs/:id` | 单次运行记录（输入/输出/耗时） |

### 常见 409 错误码

| 错误码 | 含义 |
|---|---|
| `UPSTREAM_NOT_APPROVED` | 上游阶段还没批准 |
| `BLOCKING_QUESTIONS` | 有阻塞问题未回答 |
| `UPSTREAM_EMPTY` | 上游阶段没有已批准产物 |
| `NO_ARTIFACTS` | 本阶段没有可批准产物 |
| `UNRESOLVED_REVIEW_ISSUES` | 有高优先级评审问题，不能批准 |
| `ANSWER_REQUIRED` | 回答为空且未使用默认值 |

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

# 7. 追溯与变更
Invoke-RestMethod "$base/api/projects/$projectId/trace"
$changeBody = @{ description = '增加站内聊天功能，支持未读消息' } | ConvertTo-Json
$change = Invoke-RestMethod -Method Post -Uri "$base/api/projects/$projectId/change-requests" -ContentType 'application/json' -Body $changeBody
$change.impact
Invoke-RestMethod -Method Post -Uri "$base/api/change-requests/$($change.id)/apply" -ContentType 'application/json' -Body '{}'

# 8. 导出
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
- 适合课程演示、前端联调、自动化测试。

### OpenAI 兼容模式

`LLM_MODE=openai`：

- 通过 `OPENAI_BASE_URL` 接 DeepSeek / Qwen / OpenAI 等兼容接口；
- 强制 JSON 输出；失败时去掉 `response_format` 再试一次；
- 输出会经过 `normalize.ts` 归一化和 Zod 校验；
- 若模型输出不合法，会返回 500 并记录运行失败，不会写入半成品。

## 测试

```powershell
npm test
```

覆盖：

- 健康检查与项目创建；
- 上游未批准时拒绝运行下游；
- 立项 → 需求 → 设计（blocking 问题 → 回答 → 重跑）→ 测试 → 追溯 → 变更 → 导出；
- 人工编辑创建新版本、恢复旧版本。

## 当前未做（下一步）

- SSE/WebSocket 流式输出（目前 `run` 是同步返回，前端可轮询 `GET /api/runs/:id`）；
- DOCX / PDF / XLSX 导出（当前是 JSON + Markdown）；
- 用户认证、多租户、权限；
- LLM 评审 Agent（当前是确定性评审，规则在 `reviewer.ts`）；
- 编码 Agent、代码仓库集成、测试执行；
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

### 为什么评审是确定性的

MVP 阶段先保证“需求有没有设计落点、有没有测试覆盖、图表引用是否存在”这些硬规则。规则确定、可解释、不烧 token；后续再加 LLM 评审做语义一致性检查。
