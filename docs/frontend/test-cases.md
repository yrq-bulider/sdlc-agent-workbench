# 测试用例与验收记录

> 覆盖对象：后端 F1–F10 + 前端工作台（六阶段看板 / 块渲染 / 协作侧栏 / Autopilot）。  
> 记录时间：2026-12-02。所有"实际结果"均为本次真实执行输出，不是预期值。



---

## 1. 结论摘要

| 层         | 方式                                  | 结果                           |
| --------- | ----------------------------------- | ---------------------------- |
| 后端单元 / 接口 | `vitest run`（12 个文件）                | **100 / 100 通过**             |
| 后端类型      | `tsc --noEmit`                      | 通过                           |
| 端到端验收     | `tsx` 脚本跑真实 HTTP 接口（临时内存库 + 临时导出目录） | **39 / 39 通过**               |
| 前端类型 + 构建 | `tsc --noEmit && vite build`        | 通过（主包 327 kB，mermaid 拆包 + 进入视口才加载） |
| 前后端联调     | Vite dev + `/api` 代理                | 页面 200、代理 200、SPA 深链 200     |

本次测试发现并修复 **5 个真实缺陷**（见第 6 节），其中前 2 个由端到端脚本暴露，后 3 个在联调与页面实测中暴露。

---

## 2. 自动化测试分布

| 文件                          | 用例数 | 覆盖点                                  |
| --------------------------- | --: | ------------------------------------ |
| `tests/api.test.ts`         |   4 | 健康检查、创建项目与 6 阶段、产物/批准主路径、错误信封        |
| `tests/dialogue.test.ts`    |   7 | 消息 seq、10 条窗口、滚动摘要压缩、线程状态            |
| `tests/reviewLoop.test.ts`  |   6 | 确定性规则先于模型、high 直接返修、2 轮后升级、评审模型≠生成模型 |
| `tests/negotiation.test.ts` |   7 | 变更请求开启协商、应答不落版、人工确认才升版、下游 stale、门禁   |
| `tests/arbitration.test.ts` |  11 | 仅建议不生效、验收契约违规不产生 verdict、人工确认才解锁批准   |
| `tests/modelRouter.test.ts` |  11 | 角色路由、旧变量兼容、阶段覆盖、缺 Key 降级、压缩角色        |
| `tests/anchoring.test.ts`   |   8 | 补齐计划、反推标记、确认门禁、锚点冲突                  |
| `tests/autopilot.test.ts`   |  13 | 计划转步骤、遇阻分流、人工闭环续跑、干预邮箱、阻塞≠失败（本次新增）   |
| `tests/codegen.test.ts`     |  12 | 路径注入防护、落盘重建、tsc 诊断转评审问题、代码接口         |
| `tests/migration.test.ts`   |   2 | 老库 `ensureColumns` 幂等补列、默认值、重复启动     |
| `tests/materials.test.ts`   |   7 | 阶段材料上传（文本/图片/拒绝非法）、详情列出、删除清理、材料进入生成上下文 |
| `tests/settings.test.ts`    |  10 | 模型设置脱敏、保存后热生效、阶段覆盖、Key 保留/清除、非法供应商 400、连通性测试 |

---

## 3. 端到端验收明细（39 项，全部 PASS）

环境：`llmMode=mock`、临时 SQLite 文件库、临时 `codegenRoot`，通过 Fastify `inject` 走真实路由。

### A. 顺序模式（从立项跑到部署）

| 编号                                                                   | 验证点                 | 预期                     | 实际                                                                                     |
| -------------------------------------------------------------------- | ------------------- | ---------------------- | -------------------------------------------------------------------------------------- |
| A1                                                                   | 创建项目                | 201 + 6 个阶段            | 201，stages=6                                                                           |
| A2                                                                   | 未批准上游时的门禁           | `canRun=false` 且列出缺失上游 | `canRun=false`，missing=initiation                                                      |
| A3                                                                   | 未运行就批准              | 409 `STAGE_NOT_READY`  | 409 `STAGE_NOT_READY`                                                                  |
| A-initiation/requirements/design/test/implementation/deployment -run | 逐阶段运行               | 200                    | 全部 200                                                                                 |
| A-同上 -questions                                                      | 阻塞问题闭环（答默认/常规答案后重跑） | 剩余 open=0              | 全部 open=0                                                                              |
| A-同上 -approve                                                        | 逐阶段批准               | 200                    | 全部 200（含协商升版后自动补批上游的 3 次重试）                                                            |
| A-final                                                              | 六阶段终态               | 全部 approved            | 6/6 approved                                                                           |
| A-code                                                               | 编码产物落盘              | 文件树非空                  | 5 文件：`package.json`、`src/index.ts`、`src/taskService.ts`、`src/types.ts`、`tsconfig.json` |
| A-export                                                             | Markdown 导出         | 含文件路径 + 代码块            | 8113 字符，含 `` `src/index.ts` `` 与 ` ```typescript `                                     |
| A-trace                                                              | 追溯矩阵                | 有需求行                   | 7 行需求、27 条边                                                                            |

### B. 锚点模式（只做设计，反推上游）

| 编号 | 验证点      | 预期                           | 实际                               |
| -- | -------- | ---------------------------- | -------------------------------- |
| B1 | 项目进入锚点模式 | `entryMode=anchor`           | anchor                           |
| B2 | 补齐计划方向   | 设计上游标 `infer`                | initiation、requirements 均为 infer |
| B3 | 反推阶段可运行  | 200 且产物待确认                   | 200，`pendingInferredCount=1`     |
| B4 | 未确认就批准   | 409 `INFERRED_NEEDS_CONFIRM` | 409 `INFERRED_NEEDS_CONFIRM`     |
| B5 | 确认反推     | 待确认数归零                       | 确认 1 个，pending=0                 |
| B6 | 确认后批准    | 200                          | 200                              |

### C. Autopilot（阻塞 → 人工闭环 → 续跑）

| 编号 | 验证点                    | 预期                       | 实际                              |
| -- | ---------------------- | ------------------------ | ------------------------------- |
| C1 | 建作业                    | 201                      | 201                             |
| C2 | 重复建作业                  | 409 `JOB_ALREADY_ACTIVE` | 409 `JOB_ALREADY_ACTIVE`        |
| C3 | 启动作业                   | 202（后台跑）                 | 202                             |
| C4 | 协商未闭环时                 | **blocked** 并给出原因        | blocked，「本阶段发起的 1 条协商未闭环，需人工确认」 |
| C5 | 应答 + 确认 + resume + run | 跑到 done                  | done，6 步全 done，error 为空         |

### D. 错误码与边界

| 编号 | 验证点        | 预期                    | 实际                                                 |
| -- | ---------- | --------------------- | -------------------------------------------------- |
| D1 | 项目已完成后再建作业 | 409 `NOTHING_TO_DO`   | 409 `NOTHING_TO_DO`                                |
| D2 | 空答案        | 409 `ANSWER_REQUIRED` | 409 `ANSWER_REQUIRED`（修复前为 400 `VALIDATION_ERROR`） |
| D3 | 正常答案       | 200                   | 200                                                |

---

## 4. 前端手工测试用例

前置：`cd backend && npm run dev`（:3001），`cd frontend && npm run dev`（:5173，`/api` 已代理）。  
建议按顺序执行，后一条依赖前一条产生的数据。

| 编号    | 模块           | 前置            | 步骤                                               | 预期                                                          |
| ----- | ------------ | ------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| UI-01 | 全局           | 后端未启动         | 打开 :5173                                         | 顶栏红点 + 「后端未连接」提示，页面不崩                                       |
| UI-02 | 全局           | 后端 mock 模式    | 打开 :5173                                         | 顶部橙色横幅「演示模式：产物由规则生成」                                        |
| UI-03 | 项目列表         | 无项目           | 打开 `/`                                           | 空状态文案 + 「新建项目」入口                                            |
| UI-04 | 创建项目         | —             | 填名称/描述/目标，选「顺序模式」→ 创建                            | 跳转工作台，左列 6 个阶段全「未开始」，进度 0%                                  |
| UI-05 | 门禁           | UI-04 项目      | 直接点需求阶段的「运行阶段」                                   | 按钮禁用，提示「上游未批准：立项与可行性」                                       |
| UI-06 | 阶段运行         | 立项阶段          | 运行（评审 off）→ 等待                                   | 出现标题/段落/表格块；状态变「待批准」                                        |
| UI-07 | 批准           | UI-06         | 点「批准阶段」                                          | 状态「已批准」，进度 1/6，下游变「就绪」                                      |
| UI-08 | 阻塞问题         | 跑设计阶段         | 观察到「待回答问题」面板                                     | 阻塞问题橙色高亮，可点选项/「用默认答案」；回答后提示需重跑                              |
| UI-09 | 产物渲染         | 设计阶段产物        | 滚动产物区                                            | 表格可横向滚动、需求卡片有 P0/P1 优先级色条、图表渲染 Mermaid（失败显示源码 + 复制）         |
| UI-10 | 协商           | 设计阶段提出变更      | 右侧「协商」Tab                                        | 卡片显示诉求 + 草案操作逐条；草案带「确认后才生效」角标                               |
| UI-11 | 协商闭环         | UI-10         | 点「让上游 Agent 应答」→「确认升版」→ 刷新                       | 下游阶段出现「已过期」徽标；上游变「待批准」                                      |
| UI-12 | 评审面板         | 运行设计（评审 full） | 查看评审问题                                           | high 置顶且红色，未解决时「批准」禁用并提示原因                                  |
| UI-13 | 对话时间线        | 有评审/协商线程      | 打开「对话」Tab → 点线程                                  | 9 种 kind 不同气泡；超过 10 条时出现「上方 N 条已压缩为摘要」，点开显示摘要               |
| UI-14 | 追溯           | 需求/设计/测试已产出   | 打开「追溯」Tab                                        | 需求覆盖矩阵；`designs`/`tests` 为空标红「断链」                           |
| UI-15 | 编码           | 跑编码阶段         | 产物区 / 「代码」Tab                                    | 产物含文件卡片（路径 + 语言 + 行数 + 折叠代码）；代码 Tab 树可点开单文件；「重新校验」返回 tsc 结果 |
| UI-16 | Autopilot    | 项目未完成         | 建作业（pause / full / 自动批准）→ 启动                     | 作业卡显示 6 步进度；遇协商变 `blocked` 并显示原因 + 「去处理」按钮                  |
| UI-17 | Autopilot 续跑 | UI-16 blocked | 处理协商 → 「继续」                                      | 轮询 800ms，最终 `done`，代码 Tab 有产物                               |
| UI-18 | 重复作业         | UI-17 done    | 再建作业                                             | 409 `NOTHING_TO_DO`，Toast 提示而非白屏                            |
| UI-19 | 锚点模式         | —             | 新建项目选「锚点模式 / 设计」→ 看板                             | 上游阶段显示「反推待确认」；批准上游被拒并提示先确认；「确认反推产物」后可批准                     |
| UI-20 | 干预邮箱         | 任意项目          | 投递 `directive` / `add_constraint` / `force_skip` | 列表出现「待生效」，下次运行阶段后变「已生效」                                     |
| UI-21 | 导出           | 项目已有产物        | 点「导出 Markdown」                                   | 浏览器下载 `<项目名>.md`，含文件块「路径 + 代码块」                             |
| UI-22 | 窄屏           | —             | 窗口缩到 800px 以下                                    | 三栏变单栏，看板与侧栏纵向排列，无横向滚动                                       |

---

## 5. 覆盖矩阵（需求 → 用例）

| 能力             | 自动化              | 端到端                  | 手工               |
| -------------- | ---------------- | -------------------- | ---------------- |
| 六阶段顺序推进与门禁     | api.test         | A 组                  | UI-04~07         |
| 消息窗口与摘要压缩      | dialogue.test    | —                    | UI-13            |
| 评审回环 / 升级      | reviewLoop.test  | —（mock 下 high 场景不稳定） | UI-12            |
| 需求协商与升版 stale  | negotiation.test | A-design             | UI-10/11         |
| 仲裁仅建议          | arbitration.test | —                    | 需触发评审僵局，手工造      |
| 多模型路由          | modelRouter.test | —                    | 后端 `/api/models` |
| 锚点反推与确认        | anchoring.test   | B 组                  | UI-19            |
| Autopilot 阻塞续跑 | autopilot.test   | C 组                  | UI-16/17         |
| 编码落盘与 tsc      | codegen.test     | A-code               | UI-15            |
| 老库迁移           | migration.test   | —                    | —                |
| 前端块渲染          | 构建期类型穷举          | —                    | UI-09/15         |

---

## 6. 本次发现并修复的问题

### BUG-01 Autopilot 把「有待回答的阻塞问题」记成 failed

- **现象**：`POST /api/autopilot/:id/run` 后作业状态 `failed`，`error=BLOCKING_QUESTIONS：…`。
- **为什么错**：契约 5.2 明确 `blocked` 是正常状态（等人），`failed` 才是故障。失败态会让前端显示成红色错误、也不会给「继续」按钮。
- **修复**：`domain/autopilot.ts` 增加 `isWaitableRunError`（BLOCKING_QUESTIONS / ANSWER_REQUIRED / INFERRED_NEEDS_CONFIRM / PENDING_NEGOTIATION / ESCALATED_UNRESOLVED / UNRESOLVED_REVIEW_ISSUES / UPSTREAM_NOT_APPROVED / STAGE_NOT_READY / NO_ARTIFACTS）；`AutopilotService.fail()` 命中时改为 `step=waiting_human` + `job=blocked`，不再落 `error`。
- **回归**：`tests/autopilot.test.ts` 新增「遇到阻塞问题是 blocked 等人，不是 failed 终止」，断言 `status=blocked`、`blockedReason` 含 `BLOCKING_QUESTIONS`、`error=null`。

### BUG-02 空答案返回 VALIDATION_ERROR 而非 ANSWER_REQUIRED

- **现象**：`POST /api/questions/:id/answer {answer:""}` → 400 `VALIDATION_ERROR`。
- **为什么错**：契约 2 与 6.2 约定该场景返回 `ANSWER_REQUIRED`，前端按 code 做引导；`AnswerQuestionSchema` 里的 `.refine` 抢在编排器之前拦截，导致同一规则两处实现、错误码不一致。
- **修复**：去掉 Schema 里的非空 refine，只保留 `useDefault` 默认值；空答案统一由 `Orchestrator.answerQuestion` 抛 `ANSWER_REQUIRED`（唯一来源）。
- **回归**：E2E D2 断言 409 `ANSWER_REQUIRED`；全量 100 项通过。

### BUG-03 前端读不到后端真实字段，工作台白屏

- **现象**：打开项目列表 / 工作台六个 Tab 时整页白屏，控制台 `Cannot read properties of undefined`。
- **为什么错**：前后端字段结构不一致：`GET /api/projects` 只返回 `Project[]` 但前端按 `{project, stages, progress}` 渲染；对话列表平铺返回而前端按 `{thread}` 读；协商草案前端读 `reasoning/risks`，后端实际是 `rationale/openQuestions`，且 `operations` 是需求增量动作（`add_requirement/update_requirement` + `reqId/text/priority`）而不是 `{op,target,content}`；仲裁列表结构同源问题。
- **修复**：后端列表补 `stages/progress` 与 `{thread,...}` 嵌套；前端 types/api/Sidebar 全面对齐真实结构，并对 `operations`、`payload`、`evidence` 加可选保护；`docs/frontend/api-contract.md` 同步。
- **回归**：无头浏览器抓 DOM + 控制台，六个 Tab 与项目列表均 0 个 `Uncaught`。

### BUG-04 带 `Content-Type: application/json` 的空 body 返回 500

- **现象**：`POST /api/projects/:id/stages/:stage/approve` 不带 body 时返回 500 `INTERNAL_ERROR`。
- **为什么错**：Fastify 抛 `FST_ERR_CTP_EMPTY_JSON_BODY`，错误处理器只识别 `AppError` 与 `validation`，其余一律 500。空 body 是客户端请求错误，不是服务故障。
- **修复**：错误处理器把 `FST_ERR_CTP_EMPTY_JSON_BODY` 映射为 400 `VALIDATION_ERROR`。

### BUG-05 删除项目成功但前端报错

- **现象**：删除项目后接口 204 成功，界面仍弹「Unexpected end of JSON input」。
- **为什么错**：`request()` 对所有成功响应无条件 `response.json()`，204 没有响应体。
- **修复**：`request()` 对 204 / 空响应体返回 `undefined as T`。

### 非缺陷记录

- 设计阶段批准返回 `UPSTREAM_NOT_APPROVED(requirements)`：这是协商确认升版后需求重新待批准的**正确**行为；作业层会自动补批，手工流程需要先重批上游（前端已把 `details.missingUpstream` 高亮提示）。

---

## 7. 未覆盖与已知限制

- **没有浏览器级自动化**：UI-01~22 为手工用例，本次仅验证了 dev server 200、代理 200、构建通过；未做截图比对与交互回放。
- **Mermaid 渲染**：仅验证失败降级逻辑（源码 + 复制），未逐一比对图形像素。
- **仲裁流程**：mock 模式下评审不会真的僵持，UI 仲裁卡片需构造 escalate 数据后手测。
- **性能与并发**：无压测；`run` 同步最长 120s，未做并发点击防护（前端已禁用按钮）。
- **安全**：无鉴权、无多租户，仅本地单人使用；`file` 块写盘有路径白名单，但代码不执行。
