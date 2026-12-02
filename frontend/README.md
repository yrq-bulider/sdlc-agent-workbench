# 前端工作台

React 19 + Vite + TypeScript 实现的 SDLC 智能体工作台。

## 启动

后端先跑起来（`cd ../backend && npm run dev`，默认 :3001），然后：

```bash
npm install
npm run dev       # http://127.0.0.1:5173
npm run build     # 类型检查 + 生产构建，产物在 dist/
```

开发服务器通过 Vite 代理把 `/api` 转发到 `http://127.0.0.1:3001`（见 `vite.config.ts`），所以前端代码里直接用相对路径请求，无需配置 baseURL。

## 结构

```text
src/
├── pages/
│   ├── ProjectListPage.tsx  项目列表（进度、阶段状态点、删除）
│   ├── NewProjectPage.tsx   新建项目（顺序 / 锚点切入点）
│   └── WorkbenchPage.tsx    工作台三栏：阶段看板 / 阶段详情 / 协作侧栏
├── components/
│   ├── BlockRenderer.tsx    9 种块的渲染器（file 块与 Mermaid 降级是重点）
│   ├── StageDetailPanel.tsx 产物 + 评审 + 问题 + 门禁按钮
│   ├── Sidebar.tsx          对话 / 协商 / 仲裁 / 追溯 / 代码 / 运行
│   ├── AutopilotBar.tsx     自动作业：创建、800ms 轮询、阻塞引导、暂停续跑
│   ├── InterventionInbox.tsx 干预投递与状态
│   └── ui.tsx               徽标、Toast、错误框、模态框
├── api.ts                   接口封装，非 2xx 统一抛 ApiRequestError（带 code）
└── types.ts                 与 docs/frontend/api-contract.md 一致的领域类型
```

## 约定

- **门禁按钮不自己推规则**：直接用 `StageDetail` 的 `canRun / pendingInferredCount / openBlockingQuestions / openNegotiations / 未解决 high 评审` 五个字段。
- **错误按 `code` 分支**：`ApiRequestError.code` 对应后端错误码，`message` 只用于展示。
- **长任务**：阶段 `run` 同步等待（按钮禁用，不自动重试）；Autopilot `run` 返回 202 后按 800ms 轮询详情。
- **图表**：Mermaid 动态 import 渲染，失败或 PlantUML 一律降级为源码 + 复制，不白屏。

测试用例见 [`../docs/frontend/test-cases.md`](../docs/frontend/test-cases.md)。
