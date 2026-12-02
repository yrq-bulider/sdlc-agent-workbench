# 模型选型与配置手册

> 价格与型号核对时间：**2026-12-02**。模型迭代很快，价格以各厂官网为准；型号 ID 一律以控制台的模型列表为准，
> 本文只把「能力该配到什么档」和「哪些坑必须先绕开」讲清楚。

## 1. 先看清：这个项目到底要模型做几件事

不要按"哪个模型最强"来配，要按**任务对能力的要求**来配。本系统把模型调用拆成五个角色，
但每个角色背后的真实工作量并不一样：

| 角色 / 任务 | 输入 | 输出 | 真正的能力瓶颈 |
|---|---|---|---|
| `generate` · 立项与需求 | 项目背景 + 材料 | 长文 + 结构化块 | 写作连贯性、字段服从 |
| `generate` · 设计 | 需求 + 上传的时序图 | 架构/接口/时序/数据模型 | **推理**（要能补出缺失环节） |
| `generate` · 测试 | 需求 + 设计 | 用例 + 追溯关系 | 发散覆盖、不漏边界 |
| `generate` · **实现** | 设计 + 接口契约 | **可运行代码** | **代码能力 + 长输出**（最吃模型） |
| `generate` · 部署 | 前序全部 | 脚本与清单 | 模板化，最便宜即可 |
| `review` | 产物全文 | 问题清单 | **挑错判别力**，且必须与生成模型不同源 |
| `arbitrate` | 双方全文 + 证据 | 裁决建议 | **强推理 + 长上下文**（要读完整证据链） |
| `negotiate` | 设计要求 | 需求增量 JSON | **严格服从字段契约**，不需要最强 |
| `compress` | 长对话 | 摘要 ≤600 token | 高频、低价值、**越便宜越好** |

一句话结论：**钱要花在"实现阶段生成"和"仲裁"上，省在"压缩"和"部署"上；
评审的钱不能省，但要花在"另一家"模型上。**

## 2. 当前可选的档位（2026-12 价格锚点）

单位：美元 / 百万 token，输入 / 输出。只列可作为主力候选的型号。

| 档位 | 型号 | 价格 | 适合本项目的哪些事 |
|---|---|---|---|
| 极廉价 | `deepseek-flash` | 0.15 / 0.60（峰时×2） | 压缩、部署阶段、协商应答、日常生成主力 |
| 极廉价 | Claude Haiku 5.5 | 0.10 / 0.50 | 同上；海外链路更稳时选它 |
| 极廉价 | GLM-5.3-Flash / Qwen Flash | 约 0.12–0.30 / 0.42–0.50 | 同上，国内直连快 |
| 中档 | `deepseek-v4-pro` | 0.66 / 1.98（峰时×2） | 设计、实现阶段生成；性价比最高的"能干活的强模型" |
| 中档 | Kimi K3.1 Pro / Qwen Max | 约 2 / 10 | 长文档理解好，适合需求与设计 |
| 高档 | Claude Sonnet 5.5 / GPT-6.2 Sol / Gemini 4 Argon | 约 2 / 10 | 实现阶段写代码的稳妥选择 |
| 顶档 | Claude Opus 5.5 / GPT-6.2 Astra | 4 / 20 — 8 / 40 | **只给仲裁用**，全程用会烧钱 |

`deepseek-flash` 与 `deepseek-v4-pro` 都支持 1M 上下文、JSON 输出、图片输入，是最省心的默认组合。
注意 `deepseek-chat` / `deepseek-reasoner` 这两个老名字**已于 2026-07-24 下线**，别再往配置里填。

## 3. 三套可直接抄的配置

### A. 省钱档（课程演示 / 本地开发，一个项目约 $0.1–0.2）

```ini
LLM_MODE=openai
OPENAI_API_KEY=sk-xxx
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-flash
```
全部角色走同一模型。能跑通、能看效果，但**评审会失去独立性**（启动日志会告警），演示时要说明这一点。

### B. 均衡档（推荐，一个项目约 $0.3–0.6）

```ini
OPENAI_MODEL=deepseek-flash
LLM_MODEL_GENERATE=deepseek-flash
LLM_MODEL_REVIEW=glm-5.3              # 换一家，打破自洽
LLM_MODEL_ARBITRATE=deepseek-v4-pro   # 最强 + 长上下文
LLM_MODEL_NEGOTIATE=deepseek-flash
LLM_MODEL_COMPRESS=deepseek-flash
LLM_STAGE_MODEL_DESIGN=deepseek-v4-pro
LLM_STAGE_MODEL_IMPLEMENTATION=deepseek-v4-pro
LLM_MAX_TOKENS_GENERATE=16000
LLM_MAX_TOKENS_ARBITRATE=16000
```

要点：日常生成用便宜模型，**只在设计和实现这两个阶段临时升级**，评审换成另一家。
这是"质量够用、账单可控"的甜点区。

### C. 质量档（答辩演示 / 要出可交付代码）

```ini
OPENAI_MODEL=deepseek-v4-pro
LLM_MODEL_REVIEW=claude-sonnet-5.5    # 或 glm-5.3，重点是不同源
LLM_MODEL_ARBITRATE=claude-opus-5.5   # 只在人工触发仲裁时调用，频次极低
LLM_MODEL_COMPRESS=deepseek-flash     # 压缩永远不用贵的
LLM_STAGE_MODEL_IMPLEMENTATION=claude-sonnet-5.5
```

## 4. 必须绕开的六个坑

1. **评审与生成同模型 = 自我认可**
   模型倾向于认可自己的产出，评审会变成走过场。系统启动日志与 `GET /api/models` 都会告警，
   别把它当噪音。最省事的做法是评审换一家厂商（DeepSeek 生成 + GLM 评审）。

2. **thinking 模型会吃掉 token 预算**
   DeepSeek V4 Pro 这类默认开思维链，推理 token 也计入 `max_tokens`。本项目默认
   `LLM_MAX_TOKENS=8000`，可能被思维链吃光导致 `content` 为空、JSON 解析失败。
   配这类模型时，对应角色要 `≥16000`。

3. **thinking 模式下 temperature 无效**
   需要稳定输出的角色（评审、仲裁）本来靠低温度压随机性；开了 thinking 就压不住了。
   评审建议用**不开 thinking 的型号** + `LLM_TEMPERATURE_REVIEW=0.1`。

4. **必须支持 JSON 输出**
   生成侧强制 `response_format=json_object`，不支持的服务会走一次降级重试。仍失败就会在
   归一化阶段报错。挑模型时先确认它支持 JSON mode，别选纯对话微调的小模型。

5. **实现阶段是最容易翻车的**
   其他阶段写错还能靠评审打回，代码写错直接编译不过。这一阶段值得单独用
   `LLM_STAGE_MODEL_IMPLEMENTATION` 升级，别和部署阶段共用一个便宜型号。

6. **图片材料要视觉模型**
   上传的时序图如果是截图（png/jpg），只有支持视觉的型号才能真的"看到"。纯文本型号只能拿到
   "存在一份图片"的提示。`deepseek-flash` 支持图片输入。

## 5. 配完怎么验

```bash
curl -s http://127.0.0.1:3001/api/models | python -m json.tool
```

看三件事：每个角色的 `model` / `provider` / `apiKeyConfigured` 是否符合预期；
`stageOverrides` 是否生效；`warnings` 是否清空。
实际调用后，`runs.model` 记录的是**真正用到的型号**（含阶段覆盖后的），可据此核对是否走对了路由。

## 6. 成本直觉

一个六阶段项目跑一遍（含评审返修、若干次协商），大致 50 万输入 + 10 万输出 token：

- 全 flash：约 **$0.14**
- 全 pro：约 **$0.53**
- 均衡档：约 **$0.3**

也就是说，**一个项目跑完整流程的成本在几毛到几块人民币之间**。真正该省的不是模型费，
而是"配错模型导致返修重跑"的时间。所以评审一定要换模型，生成该升级就升级。
