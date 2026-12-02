# 环境变量、阶段流程与演示模式

这篇文档回答三个最常被问到的问题：**默认配置是什么**、**点了某个阶段之后到底发生了什么**、
**「演示模式」和真实模型差在哪**。

---

## 1. 环境变量：全部有默认值，不配也能跑

后端启动时读 `backend/.env`（参考 `backend/.env.example`），**任何一项都可以不填**。
下面的默认值就是代码里的兜底值（`backend/src/config.ts`），不是文档里的建议值。

### 1.1 服务

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | HTTP 端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DB_PATH` | `./data/app.db` | SQLite 单文件；填 `:memory:` 用于测试 |
| `CORS_ORIGIN` | `*` | 允许的源，多个用逗号分隔 |
| `NODE_ENV` | `development` | `test` 会关日志，`production` 用 JSON 日志 |
| `LOG_LEVEL` | `info` | pino 日志级别 |

### 1.2 模型

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_MODE` | `mock` | `mock` = 演示模式；`openai` = 调用真实模型 |
| `OPENAI_API_KEY` | 空 | 空 Key + `openai` 模式会自动降级为 mock |
| `OPENAI_BASE_URL` | `https://api.deepseek.com/v1` | 任何 OpenAI 兼容地址都可以 |
| `OPENAI_MODEL` | `deepseek-flash` | 全局兜底型号（`deepseek-chat` / `reasoner` 已下线） |
| `LLM_TEMPERATURE` | `0.3` | **只作用于 `generate` 角色** |
| `LLM_MAX_TOKENS` | `8000` | **只作用于 `generate` 角色** |
| `REVIEW_MAX_ROUNDS` | `2` | `full` 评审模式最多返修几轮 |
| `LLM_MODEL_GENERATE` / `_REVIEW` / `_ARBITRATE` / `_NEGOTIATE` / `_COMPRESS` | 空 | 留空则回落到 `OPENAI_MODEL` |
| `LLM_BASE_URL_<ROLE>` / `LLM_API_KEY_<ROLE>` | 空 | 让某个角色单独走另一家供应商 |
| `LLM_TEMPERATURE_<ROLE>` / `LLM_MAX_TOKENS_<ROLE>` | 见下表 | 按角色覆盖生成参数 |
| `LLM_STAGE_MODEL_<STAGE>` | 空 | 只覆盖某阶段的 `generate` 模型，如 `LLM_STAGE_MODEL_IMPLEMENTATION` |
| `OPENAI_REVIEW_MODEL` / `OPENAI_ARBITRATION_MODEL` | 空 | 旧变量，优先级低于 `LLM_MODEL_*`，仅为兼容保留 |

各角色的默认生成参数（`backend/src/config.ts` 的 `ROLE_DEFAULTS`）：

| 角色 | temperature | maxTokens | 为什么是这个值 |
|---|---|---|---|
| `generate` | 0.3 | 8000 | 要写得连贯，也要能长输出 |
| `review` | 0.1 | 2000 | 评审要稳定，只出问题清单 |
| `arbitrate` | 0.1 | 2000 | 裁决要稳定，结论短 |
| `negotiate` | 0.2 | 2000 | 严格服从字段契约 |
| `compress` | 0.2 | 600 | 摘要要短、要便宜 |

> 注意：如果模型默认开 thinking（如 DeepSeek V4 Pro），思维链 token 也计入 `max_tokens`，
> 8000 可能被吃掉导致 `content` 为空。这类模型把对应角色的 `LLM_MAX_TOKENS_*` 提到 ≥16000。

**优先级链**：`LLM_*_<ROLE>`（角色专属） → `OPENAI_REVIEW_MODEL` / `OPENAI_ARBITRATION_MODEL`（旧变量）
→ `OPENAI_MODEL`（全局）。界面上保存过的设置优先级最高，点「恢复默认」才会退回环境变量。

### 1.3 三个最常用的组合

```ini
# A. 只看流程，不花钱（默认）
LLM_MODE=mock

# B. 一家供应商、一个型号，先跑通
LLM_MODE=openai
OPENAI_API_KEY=sk-xxx
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-flash

# C. 按角色分工（推荐）：生成便宜、评审换一家、仲裁最强
LLM_MODE=openai
OPENAI_API_KEY=sk-xxx
OPENAI_MODEL=deepseek-flash
LLM_MODEL_GENERATE=deepseek-v4-pro
LLM_MODEL_REVIEW=glm-5.3
LLM_MODEL_ARBITRATE=deepseek-v4-pro
LLM_MAX_TOKENS_ARBITRATE=16000
LLM_STAGE_MODEL_IMPLEMENTATION=deepseek-v4-pro
```

各型号适合干什么、价格锚点、常见坑，见 [`model-selection.md`](./model-selection.md)。

---

## 2. 六个阶段：选了之后会发生什么

六个阶段固定顺序执行，但**可以从任意一个切入**（新建项目时选锚点，上游由锚点产物反推补齐）。

| # | 阶段（key） | 必需上游 | 产物 | 特殊动作 |
|---|---|---|---|---|
| 1 | 立项与可行性 `initiation` | 无 | 可行性分析报告 + 系统上下文图 | 第一个能直接运行的阶段 |
| 2 | 需求分析 `requirements` | 立项 | 需求规格说明书（FR/NFR）+ 用例图 + 领域类图 | 会问「管理员端做到什么程度」这类非阻塞问题 |
| 3 | 概要/详细设计 `design` | 需求 | 设计说明书 + 架构图 + ER 图 + 时序图 + ADR | 缺关键规则时抛**阻塞问题**；发现需求缺口时发**变更请求** |
| 4 | 测试 `test` | 需求 + 设计 | 测试计划 + 用例 + 需求覆盖矩阵 | 用例自动与 FR ID 建立 `verifies` 追溯 |
| 5 | 编码实现 `implementation` | 设计 + 测试 | `file` 块组成的代码工程 | 落盘 + `tsc --noEmit`，编译错误变高危评审问题 |
| 6 | 部署与维护 `deployment` | 编码 | 部署与运维手册 + 部署拓扑图 | 回滚、监控、环境要求 |

### 2.1 点「运行阶段」后的完整链路

后端入口是 `POST /api/projects/:id/stages/:stage/run`，实际逻辑在
`backend/src/services/orchestrator.ts` 的 `runStage`：

1. **校验门禁**
   - 未知阶段 / 项目不存在 → 404；
   - 必需上游没批准 → `409 UPSTREAM_NOT_APPROVED`（锚点模式下的上游阶段例外，走反推）；
   - 本阶段还有未回答的阻塞问题 → `409 BLOCKING_QUESTIONS`。
2. **取上游依据**：只取 `status=approved` 且存在当前版本的产物，未批准的不进上下文。
3. **消费干预邮箱**：`directive` 拼进本轮指令，`add_constraint` 写进项目约束，只在阶段边界生效。
4. **组装输入**（`buildStageInput`）：
   项目简报 + 已批准上游产物 + 本阶段**上传材料** + 已回答的问题 +
   人工补充指令 + 变更请求（如有）+ 反推依据（锚点模式）。
5. **建运行记录**，阶段状态置 `running`。
6. **调用 Agent**：`AgentRunner` 按「当前是否有可用 Key」选真实模型或 mock，
   产物过一遍 Zod Schema，字段不合法直接失败。
7. **静态校验**：`reviewStageOutput` 做确定性检查（需求有验收标准、设计有落点、
   测试覆盖需求、图表引用存在等）；编码阶段额外落盘并跑 `tsc`。
8. **落库**：产物新版本、追溯边、问题、评审条目，一个事务写完。
9. **评审回环**（`reviewMode`）：
   - `off` 不评审；
   - `record` 记录问题，不返修（默认）；
   - `full` 评审 → 返修 → 再评审，最多 `REVIEW_MAX_ROUNDS` 轮，仍不通过则升级仲裁。
10. **开协商**：产物里带了 `changeRequests` 且没有阻塞问题时，与第一个上游阶段开协商线程，
    **不自动改上游文档**，等人工确认。
11. **收尾**：有阻塞问题 → `awaiting_answers`；否则 → `awaiting_approval`；
    抛异常 → `failed`，错误写进运行记录。

### 2.2 状态机

```
not_started ──run──▶ running ──┬──▶ awaiting_answers ──回答问题──▶ ready ──run──▶ …
                               └──▶ awaiting_approval ──approve──▶ approved
                                          │
上游重新批准 / 变更生效 ──▶ stale ──run──▶ …
运行抛错 ──▶ failed ──run──▶ …
```

### 2.3 批准阶段的四道门（`approveStage`）

按顺序检查，任何一条不过就返回 409 并说明原因：

1. 上游阶段必须已批准；
2. 不能有未回答的阻塞问题；
3. 反推产物必须人工确认过（`inferredConfirmedAt` 非空）；
4. 不能有未解决的高危（`high`）评审问题、未闭环的协商、未裁决的升级仲裁。

批准后：本阶段产物转 `approved`，**所有下游阶段标记为 `stale`**，需要按需重跑。

---

## 3. 「演示模式」是什么

`LLM_MODE=mock`（默认值）时，系统走 `MockStageAgent`（`backend/src/agents/mockAgent.ts`）。
它**不是假的界面**，而是把真实的流水线配上"规则生成器"：

| 维度 | 演示模式 | 真实模型 |
|---|---|---|
| 阶段链路、门禁、状态机 | 完全真实 | 完全真实 |
| 产物内容 | 六个阶段各有一套模板，按项目名、目标、约束、上游 FR ID、上传材料拼装 | 模型按上下文生成 |
| 评审 / 协商 / 仲裁 | 确定性规则 + mock 实现，链路照样跑 | 调用对应角色模型 |
| 编码阶段 | 固定输出一个 Todo 示例工程，但**真的会落盘并跑 tsc** | 按设计生成你的项目代码 |
| 成本 | 0 | 按 token 计费 |
| 适用场景 | 演示流程、跑测试、对比不同配置、没网时开发 | 真正产出可交付的文档与代码 |

所以看到「演示模式」横幅时的正确理解是：

- ✅ 流程是真的：门禁、阻塞问题、协商、仲裁、过期标记都会发生；
- ✅ 代码校验是真的：编码阶段的 `tsc` 会真跑；
- ❌ 内容不是为你的业务定制的：需求条目、接口名都是通用模板，不能直接当作业交付。

**切到真实模型**：打开 `/settings`，选一个供应商、填 Key、点「测试连通」，
把模式切到「真实模型」后保存，**立即生效，无需重启**。也可以只改 `.env` 后重启。

> 判断当前到底在用哪种：看顶栏「后端在线 · xxx 模式」，或 `GET /api/health` 的 `mode` 字段。
> 注意 `LLM_MODE=openai` 但没填 Key 时会**自动降级**成 mock 并在日志里提示，
> 这样比"一半真一半假"更容易排查。
