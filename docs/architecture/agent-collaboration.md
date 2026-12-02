# 多智能体协作与编排模型

> 本文定义"智能体之间怎么对话、对话怎么存、自动跑怎么中断、任意环节怎么切入"四件事。
> 所有实现必须以此为准，改动需同步更新本文。

## 1. 设计原则

| 原则 | 落地方式 |
|---|---|
| Agent 之间不直接调用 | 所有消息经编排器投递并落库，删掉任一 Agent 不影响其他 Agent |
| 通信靠契约，不靠共享上下文 | Agent 只接受 `StageInput`、只产出 `StageOutput` 或 `AgentMessage` |
| 对话有限、可审计 | 每个线程有 `max_rounds`，超限升级仲裁或转人工，不允许无限互评 |
| 上下文可控 | 窗口保留最近 10 条，更早的压缩成 ≤200 字摘要，防止 token 线性膨胀 |
| 人始终在环上 | 批准基线不可变；自动模式遇阻塞按策略暂停；干预走邮箱而非直接改库 |

## 2. 角色与消息

### 2.1 角色标识（`agent_key`）

| 标识 | 职责 | 是否产出正文 |
|---|---|---|
| `initiation` | 立项与可行性 | 是 |
| `requirements` | 需求分析（SRS、用例、NFR） | 是 |
| `design` | 概要/详细设计（架构、模块、接口、数据） | 是 |
| `test` | 测试计划与用例 | 是 |
| `implementation` | 编码（产出文件树） | 是 |
| `deployment` | 部署与运维手册 | 是 |
| `reviewer` | 评审，只找问题不写正文 | 否 |
| `arbitrator` | 仲裁，只裁决不重写 | 否 |
| `orchestrator` | 编排器（代码，非 LLM） | 否 |
| `human` | 人工干预 | 否 |

### 2.2 消息类型（`kind`）

| kind | 含义 | 典型流向 |
|---|---|---|
| `proposal` | 提交产物待评 | 生成方 → 评审方 |
| `critique` | 问题清单（含严重度与建议） | 评审方 → 生成方 |
| `revision` | 依据批评返修后的产物 | 生成方 → 评审方 |
| `accept` | 通过 | 评审方 → 生成方 |
| `reject` | 驳回（含理由） | 评审方 → 生成方 |
| `escalate` | 升级到仲裁 | 任一 Agent → 仲裁方 |
| `summary` | 上下文压缩摘要（不参与窗口计数） | 系统 → 系统 |
| `directive` | 人工干预指令 | human → 编排器 |
| `verdict` | 仲裁结论 | 仲裁方 → 编排器 |

### 2.3 数据表

```sql
CREATE TABLE IF NOT EXISTS dialogue_threads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  type TEXT NOT NULL,                            -- review | negotiation | arbitration
  status TEXT NOT NULL DEFAULT 'open',           -- open | resolved | escalated | aborted
  round INTEGER NOT NULL DEFAULT 0,
  max_rounds INTEGER NOT NULL DEFAULT 2,
  subject TEXT NOT NULL DEFAULT '',              -- 例：FR-007 缺少退款接口
  artifact_id TEXT,
  summary TEXT NOT NULL DEFAULT '',              -- 滚动摘要
  summary_until_seq INTEGER NOT NULL DEFAULT 0,  -- 已压缩到的消息序号
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_threads_project_stage
  ON dialogue_threads(project_id, stage_key, created_at);

CREATE TABLE IF NOT EXISTS agent_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES dialogue_threads(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  run_id TEXT,                                   -- 人工干预无 run
  seq INTEGER NOT NULL,                          -- 线程内自增，从 1 开始
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL DEFAULT '',              -- 一句话摘要，给人看
  payload_json TEXT NOT NULL DEFAULT '{}',       -- 结构化正文
  token_estimate INTEGER NOT NULL DEFAULT 0,
  in_window INTEGER NOT NULL DEFAULT 1,          -- 0 表示已被摘要覆盖
  created_at TEXT NOT NULL,
  UNIQUE(thread_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON agent_messages(thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_project_stage
  ON agent_messages(project_id, stage_key, created_at);
```

### 2.4 `payload_json` 约定

```jsonc
// proposal / revision
{ "artifactKeys": ["srs"], "runId": "run_xxx", "sourceRefs": ["FR-001"] }

// critique
{ "issues": [
    { "severity": "high|medium|low", "location": "API-05",
      "message": "FR-007 要求退款，设计无退款接口",
      "evidence": ["FR-007", "API-05"],
      "suggestion": "新增 POST /api/orders/:id/refund" }
  ],
  "source": "deterministic|llm" }

// escalate
{ "reason": "conflict|rounds_exhausted|mutual_reject", "threadId": "th_xxx" }

// verdict
{ "decision": "adopt_reviewer|adopt_generator|compromise|manual",
  "rationale": "一句话理由", "confidence": 0.0-1.0,
  "requiresHumanConfirm": true }

// directive
{ "kind": "edit_artifact|add_constraint|answer_question|change_request|force_skip|rollback",
  "target": "artifact:srs#block:b12", "value": {} }
```

## 3. 上下文窗口与压缩

### 3.1 组装公式

```text
context =
  system_playbook
  + project_brief_and_glossary
  + approved_upstream
  + thread.summary            // 历史压缩摘要
  + last_10_messages          // in_window=1 且按 seq 取最近 10 条
  + current_input
```

### 3.2 压缩算法

1. 每次写入新消息后，统计 `in_window = 1` 的条数。
2. 若超过 10，取最旧的 `n - 10` 条，连同 `thread.summary` 一起交给**压缩专用模型**（便宜快模型），产出 ≤200 字摘要。
3. 更新 `dialogue_threads.summary` 与 `summary_until_seq`，把被压缩的消息 `in_window` 置 0。
4. 追加一条 `kind='summary'` 的隐藏消息，记录压缩点，便于回放时显示"此处压缩了 N 条"。

**幂等**：压缩以 `summary_until_seq` 为水位线，重复执行不会重复压缩。

**失败降级**：压缩模型调用失败时，直接丢弃超窗消息并在 `summary` 追加 `[N 条历史消息因压缩失败已丢弃]`，不阻塞主流程。

### 3.3 为什么是 10 条

- 一轮完整评审批次约 3 条（proposal + critique + revision），10 条约等于 3 轮，正好覆盖 `max_rounds=2` 的全部往返。
- 再往上加，边际收益低于 token 成本；再往下减，仲裁时看不到完整证据链。
- 仲裁场景例外：仲裁方读取**线程全文**（不受窗口限制），但通过摘要 + 关键消息裁剪控制体量。

## 4. 评审回环

```text
生成方 proposal
  → 确定性校验（reviewer.ts，规则）
      ├─ 有 high → critique(source=deterministic) → 生成方 revision → 回到确定性校验
      └─ 无 high → LLM 语义评审
            ├─ 有问题 → critique(source=llm) → revision → 重新确定性校验 + LLM 复审
            └─ 无问题 → accept
  轮次用尽仍未 accept → escalate
```

规则：

- 返修输入只给 `high` + `medium`，`low` 只入库不返修。
- `max_rounds = 2`；用尽后 `status = escalated`，进入仲裁或直接 `failed` 转人工。
- 评审模型必须与生成模型不同（避免同模型自洽性偏差）。
- `reviews` 表继续保留，作为"问题条目"的扁平视图；`agent_messages` 记录"对话过程"。两者通过 `run_id` 关联。

### 4.1 实现约定（F3 落地）

| 约定 | 说明 |
|---|---|
| 三种评审模式 | `off` 不建线程；`record`（默认）只记录确定性结论，不返修；`full` 启用语义评审与返修 |
| 阻塞问题优先 | 阶段存在 `blocking` 问题时产物不完整，**不进入评审**；回答后重跑再评 |
| 语义评审触发 | 仅在确定性规则无 `high` 问题时调用（B1），避免把明显残缺的产物送进模型 |
| 返修即新版本 | 每轮返修新增一条 `runs` 记录与一个 `artifact_versions`，`change_summary` 沿用 AI 生成并保留人工块 |
| 降级策略 | 语义评审异常 → 视为"无额外问题"；**返修调用失败 → `escalate`**，不把阶段标 `failed` |
| 结论位置 | `runStage` 返回 `review: { threadId, status, rounds, accepted, issues }`，前端无需再查线程即可展示评审结论 |

消息与审计的对应关系：`proposal`/`critique` 里的 `payload.runId` 指向该轮产物对应的 `runs.id`，因此"某条批评是针对哪一版产物"可直接追溯。

## 5. 需求协商

```text
设计 Agent 发现需求缺口
  → 产出 changeRequest 草案（kind=proposal，to=requirements，thread.type=negotiation）
  → 需求 Agent 回应（kind=critique）：补充需求草案 + 影响面
  → 编排器生成待确认项 → human 确认（C2：必须人工确认）
      ├─ 确认 → 需求升版（新 artifact_version）→ 下游标 stale → 回写 traceLinks
      └─ 拒绝 → 设计 Agent 带 assumption 继续，产物标注"待确认"
```

- 协商记录复用 `change_requests`，新增 `thread_id` 字段关联对话线程。
- 需求升版走现有 `artifact_versions`，`change_summary` 写入"由设计阶段协商触发"。

### 5.1 实现约定（F4 落地）

实际链路与上面草案的差异，以本节为准：

```text
design 运行产出 changeRequests
  → 编排器为每条草案开一个 negotiation 线程（stage_key=design, target_stage=requirements）
  → design → requirements  : proposal（携带 changeRequestId / impact）
  → requirements → design  : proposal（decision=accept/counter）或 critique（decision=clarify）
  → 人工 confirm(accept=false) → reject → 线程 aborted，需求不动
  → 人工 confirm(accept=true)  → directive（human）+ revision（requirements→design）
```

| 约定 | 取值 | 理由 |
|---|---|---|
| 线程方向 | `stage_key` = 发起方，`target_stage` = 被请求方 | 一个字段无法同时表达"谁在等"和"等谁"；门禁要按被请求方判断 |
| 变更来源 | `change_requests.source = manual / agent` | 人工提的变更仍走 `apply`（直接标 stale），协商产生的走 `confirm` |
| 应答落点 | `change_requests.response_json` | 确认前不落版（C2）；同时便于前端预览待确认内容 |
| 补充方式 | 只允许 `add_requirement` / `update_requirement` 两种增量动作 | 整篇重写会覆盖人工编辑（`origin=human` 保护机制失效） |
| 升版后状态 | 需求阶段 `awaiting_approval`，下游全部 `stale` | 文档变了就必须重新批准；下游不自动重跑（E2） |
| 去重 | 同阶段同描述的未闭环变更不再开新线程 | 阶段重跑不应刷出一堆相同的协商 |
| clarify | 线程保持 `open`，不给 operations | 此时 `confirm(accept=true)` 返回 `NO_RESPONSE`，必须继续追问或拒绝 |

**门禁新增两条**（`approveStage`）：

1. `PENDING_NEGOTIATION`：本阶段是某条未闭环协商的被请求方时，不能批准。
2. `ESCALATED_UNRESOLVED`：本阶段存在 `escalated` 线程且没有裁决记录（`verdict`，或 human 的 `accept`）时，不能批准——这条修正了 F3 遗留的"escalate 只是换状态名"问题。

## 6. 仲裁

### 6.1 触发条件

1. 生成方对同一批评连续 2 轮 `reject`。
2. 评审结论与生成方自检结论互斥。
3. 同一问题在同一线程出现相反意见。

### 6.2 裁决与效力

- 输入：线程**全文** + 待裁决问题列表 + 触发理由。仲裁是 10 条窗口机制的唯一例外——裁决必须看到完整证据链。
- 输出：`verdict`，取值固定为四个之一：
  - `uphold_review` 支持评审方（要求返修）
  - `uphold_generation` 支持生成方（可带风险放行）
  - `partial` 部分采纳
  - `insufficient_evidence` 证据不足，转人工
- **效力：仅建议，`requiresHumanConfirm` 恒为 true**。人工确认后由编排器落地；未确认则流程停在该步。
- 门禁只认人工裁决：`hasResolution()` 仅统计 `escalate` 之后由 `human` 发出的 `verdict` / `accept`。仲裁 Agent 的 `verdict` 永远不解锁批准（ADR D2）。

### 6.3 验收契约（借鉴 TeamFlow）

仲裁结论必须满足结构 + 语义两层校验，任一不满足即视为契约失败：

- **结构**：`verdict` 必须是上面四个枚举之一；`rationale` 非空；`confidence` 在 0~1；`requiresHumanConfirm` 必须是字面量 `true`。
- **语义**：`uphold_review` 必须列出 `acceptedIssues`；`uphold_generation` 必须列出 `rejectedIssues`；`partial` 必须同时给出两份清单。否则裁决无法落地成动作。
- 契约失败 → 写一条 `escalate` 消息（`payload.contractViolated = true`）转人工，**不生成 verdict**，不允许模型用自然语言自我评价替代结论字段。
- 仲裁 Agent 抛错 → 同样写 `escalate`（`payload.reason = 'arbitrator_failed'`），阶段不会被标 `failed`。

### 6.4 实现约定（F5 落地）

- 触发归类（`ArbitrationService.detect`）：`rounds_exhausted`（轮次用尽）/ `repeated_critique`（同一问题出现在 ≥2 轮批评里）/ `unresolved_high`（其中含 high）/ `agent_failure`（返修或应答 Agent 失败）/ `manual`。
- 仲裁入口：`POST /api/threads/:id/arbitrate`，只写消息，**不改线程状态**（仍为 `escalated`）。
- 人工确认：`POST /api/threads/:id/arbitration/confirm`，`accept=true` 写 human `accept`；`accept=false` 必须给 `verdict`，写 human `verdict` 并带 `override=true` 与 `originalVerdict`，保留复核痕迹。
- `POST /api/threads/:id/resolve` 仍保留为"跳过仲裁直接人工裁决"的通道，语义等价于人工直接裁决。
- 离线（mock）仲裁按严重度取舍：有 high → `uphold_review`；仅 medium 且多轮重复 → `partial`；仅 medium → `uphold_generation`；Agent 故障 → `insufficient_evidence`。保证无 Key 时也能演示完整链路。

## 7. Autopilot 作业层

### 7.1 数据表

```sql
CREATE TABLE IF NOT EXISTS autopilot_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entry_mode TEXT NOT NULL,                          -- scratch | anchor | resume
  anchor_stage TEXT,                                 -- 切入点，scratch 为空
  target_stage TEXT NOT NULL DEFAULT 'implementation',
  status TEXT NOT NULL DEFAULT 'queued',             -- queued|running|paused|blocked|failed|done|cancelled
  on_blocking TEXT NOT NULL DEFAULT 'pause',         -- pause | assume | skip
  plan_json TEXT NOT NULL DEFAULT '[]',              -- 补齐计划
  cursor INTEGER NOT NULL DEFAULT 0,                 -- 当前步序，断点续跑依据
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS autopilot_steps (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES autopilot_jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  stage_key TEXT NOT NULL,
  action TEXT NOT NULL,                              -- backfill | forward | review | reproduce
  status TEXT NOT NULL DEFAULT 'pending',            -- pending|running|done|failed|skipped|waiting_human
  run_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(job_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_steps_job ON autopilot_steps(job_id, seq);
```

### 7.2 补齐计划生成

F7 已把"计划"独立成纯函数（`domain/anchoring.ts#buildCompletionPlan`，见 §9.4），Autopilot 不再自己算顺序，只消费它的输出：

1. 计划阶段按 `order` 正序给出 `action`：锚点之前无产物 → `infer`（反推）；锚点与下游 → `run`；已批准 → `reuse`；前置未就绪 → `blocked`。
2. 作业层把 `infer` / `run` 转成 `autopilot_steps`，逐条执行；`reuse` 直接跳过（天然幂等）。
3. 每步执行前再查一次：该阶段是否已 `approved` 且产物版本不旧于上游 → 跳过。
4. 计划落 `plan_json`，与 `GET /api/projects/:id/plan` 同构，例如：

```json
{
  "anchorStage": "design",
  "next": "requirements",
  "steps": [
    { "stageKey": "requirements", "action": "infer",  "direction": "upstream" },
    { "stageKey": "design",       "action": "run",    "direction": "anchor" },
    { "stageKey": "test",         "action": "run",    "direction": "downstream" },
    { "stageKey": "deployment",   "action": "run",    "direction": "downstream" }
  ]
}
```

> `infer` 步骤跑完后产物带 `inferred=1`，作业必须停在"待确认"而不是继续往下跑 —— 否则反推内容会被下游当事实用（§9.2）。

### 7.3 遇阻策略（`on_blocking`，默认 `pause`）

| 策略 | 行为 |
|---|---|
| `pause` | 阻塞问题（`blocking=true`）出现即 `status=blocked`，等人工回答后从 `cursor` 续跑 |
| `assume` | 用问题默认值填补并记 `assumption`，产物标"待确认"，继续跑 |
| `skip` | 跳过该阶段，标 `status=skipped`，在最终报告里列为缺口 |

> 默认混合策略：`blocking` 走 `pause`，非阻塞问题走 `assume`，由 `questions.blocking` 字段区分。

### 7.4 断点续跑

- 每步开始前写 `status=running` + `attempts+1`，结束写 `done`/`failed`/`skipped`/`waiting_human`。
- 进程重启后 `GET /api/autopilot/recoverable` 列出 `queued|running|paused|blocked` 的作业，`POST /api/autopilot/recover` 一键续跑。
- 单步失败上限由人判断：`POST /api/autopilot/:id/retry` 把 `failed` 步骤复位为 `pending` 再跑。

### 7.5 实现约定（F8）

**两种驱动方式，同一套步骤状态机**

| 接口 | 用途 |
|---|---|
| `POST /api/projects/:id/autopilot` | 按 F7 补齐计划建作业 + 落步骤，状态 `queued` |
| `POST /api/autopilot/:id/run` | 后台一口气跑（返回 202，进度靠 GET 轮询） |
| `POST /api/autopilot/:id/step` | 同步执行一步，讲解与排障用 |
| `pause` / `resume` / `cancel` / `retry` | 人工拨动状态机 |

**自动批准的边界**。作业会替人按"批准"，但只用编排器的门禁结果做分类，不复制规则：

| 门禁错误码 | 作业行为 |
|---|---|
| 无（门禁通过） | `done`，推进下一步 |
| `INFERRED_NEEDS_CONFIRM` | `waiting_human`，作业 `blocked`（反推必须人工认账） |
| `UNRESOLVED_REVIEW_ISSUES` / `PENDING_NEGOTIATION` / `ESCALATED_UNRESOLVED` | `waiting_human`，作业 `blocked` |
| `BLOCKING_QUESTIONS` | 按 `on_blocking`：`pause` 停 / `assume` 用默认答案答完再重跑 / `skip` 跳过 |
| `STAGE_NOT_READY` | `waiting_human`，等人批准 |

**协商未闭环也必须停**。`StageDetail.openNegotiations` 统计本阶段发起、尚未闭环的协商；非 0 时作业停在 `blocked`。理由是 ADR C2：设计发现需求缺口，缺口没被人工拍板就继续跑，等于让缺口静默通过。

**上游升版自愈**。人工确认需求升版后，需求进入待批准状态，设计会报 `UPSTREAM_NOT_APPROVED`。作业会尝试把这条上游**重新批准一次**再重跑本阶段（`runStageWithUpstreamRepair`）——这个升版是人工刚拍板的，批准是机械动作；如果上游自己也有 high 问题或阻塞问题，就如实失败，不硬闯门禁。

**"问题答完但产物还是旧的"僵局**。人答完阻塞问题后阶段状态是 `awaiting_answers`，直接批准会报 `STAGE_NOT_READY`。作业检测到"人工处理过 + 不可批准 + 无阻塞问题"时自动重跑一次阶段，让产物把答案吸收进去，再判断批准。

**干预邮箱的生效点**：`Orchestrator.runStage` 开头统一消费 `status=pending` 的干预，因此手动跑阶段与自动作业行为一致。
- `directive` → 拼进本轮 `instruction`；
- `add_constraint` → 写入 `projects.constraints` 并作为约束文本注入；
- `force_skip` → 由作业层执行：该步直接 `skipped`，不调模型。

**同源变更去重**。作业会反复重跑同一阶段，`openFromStageOutput` 除了跳过 open 的重复项，也会跳过**已结案**（`applied`/`rejected`）的同描述变更，否则一处拍过板的缺口每次重跑都会重开协商，作业永远走不到 `done`。


## 8. 人工干预

```sql
CREATE TABLE IF NOT EXISTS interventions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id TEXT,
  stage_key TEXT,
  kind TEXT NOT NULL,             -- edit_artifact|add_constraint|answer_question|change_request|force_skip|rollback
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',   -- pending|applied|rejected
  applied_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_interventions_project
  ON interventions(project_id, status, created_at);
```

**生效时机**：阶段边界 + 下一次模型调用前。编排器在每次 LLM 调用前消费 `status=pending` 的干预，按 `kind` 应用（注入约束、替换块、改状态），应用后置 `applied` 并写一条 `directive` 消息入对话线程。F8 已落地 `directive` / `add_constraint` / `force_skip` 三种，实现细节见 §7.5。

不做"打断正在进行的 LLM 调用"——SSE 流式中断收益低、复杂度高，且破坏可复现性。

## 9. 阶段锚定与编码阶段

### 9.1 阶段表调整

新增 `implementation`（编码），插在 `test` 与 `deployment` 之间：

| order | key | 标题 |
|---|---|---|
| 0 | `initiation` | 立项与可行性 |
| 1 | `requirements` | 需求分析 |
| 2 | `design` | 概要/详细设计 |
| 3 | `test` | 测试 |
| 4 | `implementation` | 编码实现 |
| 5 | `deployment` | 部署与维护 |

`implementation` 的上游为 `['design', 'test']`。

### 9.2 反推产物的标记

向上补齐（反推）产出的产物一律带 `inferred = 1`，人工确认后写入 `inferred_confirmed_at`：

| 列 | 类型 | 含义 |
|---|---|---|
| `inferred` | `INTEGER NOT NULL DEFAULT 0` | 由锚点产物反推得到 |
| `inferred_confirmed_at` | `TEXT` | 人工确认时间；为空表示未确认 |

- 反推依据写在 `StageInput.inference`（`mode=reverse` / `anchorStage` / `basis` / `sources`），锚点已有产物时 `basis=anchor-artifacts`，只有项目简报时 `basis=project-brief`，两种情况风险不同，提示词也要求逐条标注来源。
- **门禁收紧为"未确认不能批准"**（比原方案的"允许推进但标 incomplete_provenance"更严）：`POST .../approve` 遇到未确认反推产物返回 `409 INFERRED_NEEDS_CONFIRM`，确认接口 `POST .../stages/:stage/confirm-inferred`。理由见 §12 第一条风险 —— 只要允许"带病推进"，反推需求迟早会被下游当成事实。
- 重新生成会清空 `inferred_confirmed_at`：内容变了，上一次确认不再有效。
- 阶段详情暴露 `reverseInference` 与 `pendingInferredCount`，前端二期直接据此渲染"待确认"角标。

### 9.3 编码产出（L2 校验）

**阶段插在测试与部署之间**：`initiation → requirements → design → test → implementation → deployment`，共六个阶段；`implementation` 的 `requiredUpstream` 是 `design` + `test`。编码不是独立工具，而是流程里的一环，因此门禁、追溯、评审、Autopilot 全部自动复用。

**产物表示**：artifact 类型 `codebase`，块类型 `file`：`{ id, type: "file", path, language, content }`，一个块就是一个文件。选择"文件块"而不是"整段代码字符串"，是为了让路径成为可校验的结构字段 —— 路径合法性能在解析阶段就被判为问题，而不是等写盘时才发现。

**落盘**：`<codegenRoot>/<projectId>/code/`，默认 `backend/exports/`（`.gitignore` 已忽略）。每次重新生成整目录重建，避免上一轮的旧文件残留导致 `tsc` 报"幽灵错误"。

**路径安全**：`validateFilePath` 只接受相对工程根的路径，拒绝绝对路径、盘符、`..` 上跳、目录结尾；写盘前再用 `path.relative` 做二次确认，禁止跳出工作目录。这不是格式洁癖 —— 模型产出的路径会直接进 `writeFile`，放行 `..` 等于把写盘权限交给模型。`projectId` 也做 `[A-Za-z0-9_-]+` 白名单校验，防止路径注入。

**校验**：`tsc --noEmit --pretty false`，用固定生成的 `tsconfig.json`（`strict` + `noEmit` + `skipLibCheck`），不读用户工程配置 —— 配置固定，结论才可比。非 TS/JS 语言降级为仅落盘（L1）；本机没有 typescript 时给出 `low` 提示而非失败。

**自动修复不另起一套重试**：编译诊断被翻译成 `high` 评审问题后直接进入评审回环的返修轮次，`tests/codegen.test.ts` 只断言"诊断 → 问题"这一步。这样"自动修复 2 次"不是新机制，而是既有回环的自然结果，门禁也自然生效（有 `high` 问题不能批准）。诊断格式：`src/index.ts(3,7): error TS2322: ...` → `location = src/index.ts:3`。

**评审分工**：路径合法性与"能不能编译"由 `CodegenService` 判定（它才真的写盘），确定性评审只补它不看的工程完整性问题（缺入口文件、缺依赖清单），避免同一问题报两遍。

**接口**：`GET /api/projects/:id/code`（文件树，不含全文）、`GET .../code/file?path=`（单文件）、`POST .../code/recheck`（不重新生成，只重跑 `tsc`）。

**提示词契约**：编码阶段在系统提示词里追加 6 条约定（`file` 块、相对路径、必须含依赖清单与入口、禁 `any` 兜底与 TODO 占位、P0 需求有落点并用 `implements` 追溯、正文不抄全文），用户提示词额外给一个 `file` 块样例 —— 结构化产物靠样例约束比靠形容词可靠。

### 9.4 补齐计划的实现约定（F7）

**数据列**：`projects.entry_mode`（`scratch` / `anchor` / `intervention`）+ `projects.anchor_stage`；建表与 `ensureColumns` 两条路径都补齐，老库可原地升级。

**纯函数优先**：`domain/anchoring.ts#buildCompletionPlan` 只读项目、阶段状态、产物，不写库、不调模型。计划因此可以在任何界面预览、在测试里直接断言 —— 自动化要能被解释，才敢让它跑。

**计划语义**：每个阶段给一个 `action`

| action | 含义 |
|---|---|
| `reuse` | 已批准，直接作为下游依据 |
| `infer` | 位于锚点上游且无产物，由锚点产物（或项目简报）反推，需人工确认 |
| `run` | 前置就绪，正常生成 |
| `blocked` | 前置未就绪 |

同时给出 `direction`（`upstream` / `anchor` / `downstream` / `main`）、`next`、`counts`、`requiresConfirmation`、`blockers`。`plannedRunnable()` 是 F8 Autopilot 的唯一输入，两者通过这层解耦。

**编排器联动**：`runStage` 在反推阶段跳过 `UPSTREAM_NOT_APPROVED` 检查，`approveStage` 同样跳过上游检查但要求反推已确认 —— 上游那道坎被"人工确认"替换，而不是被取消。`isReverseInference()` 是唯一判据（`order < anchorOrder`），避免多处各写一份规则。

**锚点变更保护**：锚点下游已有批准阶段时，`PUT /api/projects/:id/anchor` 返回 `409 ANCHOR_CONFLICT`。改锚点意味着下游产物失去依据，不能静默进行。

**边界**：F7 只负责"算得清、标得准、卡得住"，真正连续把上下游跑完属于 F8。这条边界让 F7 可以被 8 个单测完全覆盖。

## 10. 与现有表的关系

```text
projects ─┬─ stages ──── artifacts ── artifact_versions
          ├─ questions
          ├─ trace_links
          ├─ runs ─────── reviews
          ├─ change_requests ──(thread_id)──┐
          ├─ dialogue_threads ──────────────┴─ agent_messages
          ├─ autopilot_jobs ── autopilot_steps
          └─ interventions
```

- `runs` 仍是"一次模型调用"的审计单位；`agent_messages` 是"一次协作"的语义单位。
- 一对多：一个 `run` 可产生多条消息（proposal 之后紧跟 summary 等）。
- `change_requests` 新增 `thread_id` 列，其余不变。

## 11. 迁移策略

- 现有 `schema.ts` 使用 `CREATE TABLE IF NOT EXISTS`，新表直接追加即可。
- `projects` 与 `change_requests` 需要 `ALTER TABLE ADD COLUMN`，用 `PRAGMA table_info` 检测列是否存在后按需执行（幂等）。
- 本地 `data/app.db` 为演示库，允许重建；生产化后改用版本化迁移脚本。

## 12. 风险与对策

| 风险 | 对策 |
|---|---|
| 反推需求被当成真实需求 | `inferred` 标记 + 导出警告 + 门禁要求确认 |
| 对话无限往返烧 token | `max_rounds=2` + 超限升级 + 窗口压缩 |
| 仲裁黑箱 | 仅出建议，人工确认才生效，全程留消息 |
| Autopilot 中途崩溃留下半成品 | 步骤级状态机 + `cursor` 续跑 + 单步幂等 |
| 干预导致状态不一致 | 干预必须落库，应用后写 `directive` 消息，可回放 |
| 编码产物不可运行 | L2 只保证语法/类型合法，最终可运行性由人工验证或后续 L3 |

## 13. 已确认的决策（ADR 摘要）

| 编号 | 决策 |
|---|---|
| A1 | 消息类型 9 种：proposal/critique/revision/accept/reject/escalate/summary/directive/verdict |
| A2 | 窗口按消息条数计，10 条 |
| A3 | 压缩用便宜快模型，摘要 ≤200 字 |
| B1 | 确定性校验与 LLM 评审串联，high 优先返修 |
| B2 | 返修输入给 high + medium |
| B3 | 2 轮不通过 → 转人工，不允许带 high 批准 |
| B4 | 评审模型必须与生成模型不同 |
| C1 | 协商复用 `change_requests` + `thread_id` |
| C2 | 需求升版必须人工确认 |
| C3 | 未回答允许带 assumption 继续，标注待确认 |
| D1 | 仲裁触发三条件：连续 2 轮驳回 / 结论互斥 / 意见相反 |
| D2 | 仲裁仅建议，人工确认生效 |
| E1 | 多模型按角色路由（生成 / 评审 / 仲裁 / 协商 / 压缩），支持供应商与阶段覆盖 |
| E2 | 需求升版后下游标 stale，不自动重跑 |
| E3 | 对话回放只读接口先定契约（前端二期） |
| F1 | mock 模式同样模拟完整对话链 |
| F2 | feature 完成 = typecheck + test + 两个场景可跑 |
| Q1 | 三种切入：scratch / anchor / 中途干预 |
| Q2 | 编码产出 L2 |
| Q3 | 遇阻混合策略：blocking 暂停、非阻塞用假设 |
| Q4 | 编码优先 TS/JS，其他语言降级 L1 |
| Q5 | 干预在阶段边界生效 |

## 14. 模型路由实现约定（F6）

**角色划分**（`AgentRole`）：`generate` / `review` / `arbitrate` / `negotiate` / `compress`。前四个分别对应生成、语义评审、仲裁、协商应答；`compress` 是 §3.2 上下文压缩的执行者，F2 时只有确定性实现，F6 接入真实模型。

**接口边界**：Agent 只调用 `ModelRouter.resolve(role, { stageKey? })`，拿到 `ModelTarget`（`client` / `model` / 温度 / 输出上限 / 供应商标签）。Agent 代码里不再出现任何 `process.env` 或具体型号 —— 换模型只改配置，不改 Agent。

**解析优先级**（高 → 低）：

1. `LLM_MODEL_<ROLE>`（`LLM_MODEL_REVIEW` 等）
2. 旧变量 `OPENAI_REVIEW_MODEL` / `OPENAI_ARBITRATION_MODEL`（兼容升级前的部署）
3. 全局 `OPENAI_MODEL`

温度与输出上限同理，按角色有默认值（评审 0.1 / 2000，仲裁 0.1 / 2000，压缩 0.2 / 600），可用 `LLM_TEMPERATURE_<ROLE>`、`LLM_MAX_TOKENS_<ROLE>` 覆盖。

**供应商隔离**：`LLM_BASE_URL_<ROLE>` + `LLM_API_KEY_<ROLE>` 允许不同角色走不同厂商（例如 DeepSeek 生成 + Qwen 评审）。客户端按 `(baseURL, apiKey)` 复用，同角色重复解析不会重复建连接池。

**阶段覆盖**：`LLM_STAGE_MODEL_<STAGE>` 只作用于 `generate`，例如 `LLM_STAGE_MODEL_DESIGN=deepseek-reasoner`。解析结果里 `source` 标明 `role` 还是 `stage-override`，写入 `runs.model` 的是实际模型，不是 `mock/openai` 模式名。

**失败语义**：

- 角色缺 Key → `resolve` 阶段抛 `503 LLM_NOT_CONFIGURED`（带 role / model / baseURL），不阻止进程启动，其它角色仍可用；
- 压缩器自身故障 → 内部退回确定性压缩（§3.2），**不丢历史**。这与 §3.2「压缩失败丢弃并标注」是两层兜底：外层是窗口，内层是压缩器。

**可见性**：`GET /api/models` 输出全部角色、供应商、是否配置 Key、阶段覆盖与告警；`GET /api/models/:role` 查单个角色。Key 永不出现在响应里。评审/仲裁与生成同模型时，启动日志与 `warnings` 都会给出自洽性偏差提示（ADR B4）。
