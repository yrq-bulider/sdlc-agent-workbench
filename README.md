# 软件工程全流程智能体工作台

> SDLC Agent Workbench —— 把课堂上的软件工程流程，做成一条人机协作、可回退、可追溯、可自动跑到底的智能体生产线。

不是"一个万能 Agent 一键生成整套文档"，而是**分阶段的智能体协作 + 可编辑的产物工作台**：每个阶段一个主智能体，读取"上游已确认产物 + 本轮人工补充"，生成该阶段的文档、图表与代码；阶段之间有评审回环、需求协商和仲裁；上游变更后能分析影响并增量更新。

## 核心主张

1. **流程是图，不是链** —— 允许回退、允许补需求、允许从任意环节切入后自动补齐上下游。
2. **智能体靠契约协作，不靠聊天** —— Agent 之间不共享内部上下文，只通过结构化消息与产物通信（高内聚、低耦合）。
3. **产物是一等公民** —— 文档按块存储、图表存 DSL，支持局部修改、diff、版本、回滚、追溯。
4. **人始终在环上** —— 批准基线不可变；自动模式下遇到阻塞问题按策略暂停，人工可随时插入干预。

> 前端工作台已实现（React + Vite + TypeScript）：六阶段看板、块级产物渲染、协作侧栏（对话/协商/仲裁/追溯/代码）、Autopilot 控制条与干预邮箱。启动方式见「快速启动」。对接契约见 [`docs/frontend/api-contract.md`](docs/frontend/api-contract.md)，测试用例见 [`docs/frontend/test-cases.md`](docs/frontend/test-cases.md)。

## 当前状态

| 模块 | 状态 |
|---|---|
| 后端 MVP：六阶段流程、门禁、块模型、版本、追溯、变更、导出 JSON/Markdown | 已实现 |
| 前端工作台（项目列表 / 创建含切入点 / 工作台三栏） | 已实现 |
| 多智能体对话（评审回环 / 协商 / 仲裁） | 已实现 |
| 多模型路由（按角色选模型，评审≠生成） | 已实现 |
| 阶段锚定 + 双向补齐（反推产物须人工确认） | 已实现 |
| Autopilot 作业层 + 干预邮箱 + 断点续跑 | 已实现 |
| 编码 Agent：`file` 块产出 + 落盘 + `tsc --noEmit`（L2） | 已实现 |
| DOCX / PDF / XLSX 导出 | 暂缓 |

## 目录结构

```text
.
├── backend/                 后端服务（Fastify 5 + TypeScript + SQLite）
│   ├── src/
│   │   ├── domain/          阶段定义、领域类型、Zod Schema
│   │   ├── db/              SQLite 连接、建表、仓储
│   │   ├── agents/          Agent 实现（mock / LLM）、prompt 拼装
│   │   ├── services/        编排器、上下文构建、评审、影响分析、代码落盘校验、Markdown
│   │   └── routes/          REST API
│   └── tests/               API 全流程测试（mock 模式，共 81 项）
├── frontend/                前端工作台（React 19 + Vite + TypeScript）
│   ├── src/
│   │   ├── pages/           项目列表、新建项目、工作台
│   │   ├── components/      阶段看板/详情、块渲染器、协作侧栏、Autopilot、干预邮箱
│   │   ├── api.ts           接口封装（统一错误信封 → ApiRequestError）
│   │   └── types.ts         与对接契约一致的领域类型
│   └── vite.config.ts       dev server + /api 代理到 :3001
├── docs/                    需求分析说明书（docx/pdf）、图表与生成脚本
│   ├── architecture/        架构与数据模型设计文档
│   └── frontend/            前端对接契约、测试用例与验收记录
├── 软件工程智能体方案.md      完整实施方案
└── 给老师的回复.md            对外沟通话术
```

## 快速启动

```bash
cd backend
npm install
cp .env.example .env
npm run seed        # 可选：创建样例项目
npm run dev         # http://127.0.0.1:3001
```

默认 `LLM_MODE=mock`，不调用外部模型即可跑通全部阶段；接真实模型见 `backend/README.md`。

```bash
npm run typecheck   # 类型检查
npm test            # API 全流程测试
```

## 快速启动（前端）

后端保持运行，另开一个终端：

```bash
cd frontend
npm install
npm run dev         # http://127.0.0.1:5173
```

`vite.config.ts` 已把 `/api` 代理到 `http://127.0.0.1:3001`；后端为 mock 模式时页面顶部会显示「演示模式」横幅。
生产构建 `npm run build`，产物在 `frontend/dist`（可用 `npx serve dist` 或任意静态服务器托管，需自行反代 `/api`）。

## 分支与提交规范

- 分支：`main` + `feature/*`，一个功能点一个分支，验证通过后合并。
- 提交：Conventional Commits，`type(scope): 中文描述`，例如 `feat(dialogue): 新增 Agent 消息表与 10 条滑动窗口`。
- 类型：`feat` `fix` `refactor` `test` `docs` `chore` `perf`。
- 每个功能点必须 `typecheck` + `test` 通过才允许合并。

## 路线图

```text
F1  仓库初始化                       已完成
F2  对话内核：消息表 + 10 条窗口 + 摘要压缩   已完成
F3  评审回环：LLM 语义评审 + 返修            已完成
F4  需求协商：设计 ↔ 需求 + 版本升迁        已完成
F5  仲裁 Agent + 验收契约                   已完成
F6  多模型路由                             已完成
F7  阶段锚定 + 双向补齐                     已完成
F8  Autopilot 作业层 + 干预邮箱             已完成
F9  编码 Agent + 代码落盘 + 类型校验         已完成
F10 测试补齐、文档同步                       已完成
F11 前端工作台（看板/块渲染/协作侧栏/Autopilot） 已完成
```

## 许可

课程项目，暂未开源授权。
