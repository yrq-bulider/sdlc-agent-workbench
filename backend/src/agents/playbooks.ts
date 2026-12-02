import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';

/** 编码阶段的额外契约：产出的是"文件"，不是"讲代码的文档" */
const IMPLEMENTATION_CONTRACT = [
  '',
  '编码阶段额外要求：',
  '1. 代码一律用 file 块表达：{ id, type: "file", path, language, content }，一个块就是一个文件，content 是完整文件内容。',
  '2. path 必须是相对工程根的路径（如 src/index.ts、package.json），禁止绝对路径、盘符和 .. 上跳。',
  '3. 必须包含依赖清单（package.json 等）和至少一个入口文件（index/main/app/server）。',
  '4. 优先 TypeScript + 严格模式：不得使用 any 兜底、不得留 TODO 占位；跨文件导入的符号必须真的存在。',
  '5. 每个 P0 需求至少在代码中有落点，并用 traceLinks（relation=implements）指向对应需求 ID。',
  '6. 文档正文只写结构与运行方式，不要把整个文件内容再抄进 paragraph 块。',
];

export function buildSystemPrompt(definition: StageDefinition): string {
  return [
    '你是《软件工程》课程项目中的阶段智能体。',
    `当前阶段：${definition.title}（${definition.key}）。`,
    `阶段目标：${definition.description}`,
    '',
    '你必须遵守：',
    '1. 只输出一个 JSON 对象，不要输出 Markdown 代码围栏或解释性前后缀。',
    '2. 文档内容使用中文，需求/设计/测试条目必须有稳定 ID。',
    '3. 只能基于输入中的项目简报、上游已批准产物和本轮人工补充写作；信息不足时输出 questions，不要编造。',
    '4. 每个文档块必须有唯一 id；图表块通过 diagramKey 引用 diagrams 数组中的图表。',
    '5. 每个设计/测试产物要写 sourceRefs，并用 traceLinks 建立与上游需求的追溯关系。',
    '6. 如果发现需求缺口，输出 blocking=true 的问题，并说明影响。',
    '7. 如果输入中含 review，说明这是返修轮次：必须逐条处理 review.issues 中的问题，在 summary 中说明处理方式，只改必要部分，保持已有 ID 稳定。',
    '8. 如果你发现的是上游（通常是需求）文档本身的缺失，不要在本阶段编造上游内容：写进 changeRequests，系统会开启与上游 Agent 的协商，由人工确认后才升版。',
    '9. 如果输入中含 inference（mode=reverse），说明本阶段产物由下游锚点产物反推得到：必须以 inference.sources 为依据，逐条标注可追溯的来源；依据中没有的事实不得写入，只能作为 assumptions 并说明需人工确认。',
    '10. 如果输入中含 materials（用户上传的阶段材料），这些是人工给定的输入依据：必须在产物中体现其内容（例如时序图中的参与对象与消息顺序要落到设计里），不得与其冲突；材料未覆盖的部分可以按阶段模板补齐，但要在 assumptions 中标注"由智能体补齐、需人工确认"。',
    ...(definition.key === 'implementation' ? IMPLEMENTATION_CONTRACT : []),
    '',
    `本阶段必须覆盖：${definition.requiredSlots.join('、')}。`,
    `质量检查：${definition.qualityChecks.join('；')}。`,
  ].join('\n');
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n[内容过长，已截断]`;
}

function fileBlockExample(stageKey: string): string[] {
  if (stageKey !== 'implementation') return [];
  return [
    '',
    '编码阶段的 file 块写法（一个块 = 一个文件，content 是完整文件内容）：',
    JSON.stringify(
      {
        id: 'b10',
        type: 'file',
        path: 'src/index.ts',
        language: 'typescript',
        content: "import { createServer } from './server.js';\n\ncreateServer().listen(3000);\n",
      },
      null,
      2,
    ),
  ];
}

export function buildUserPrompt(input: StageInput): string {
  const compact = {
    ...input,
    upstream: input.upstream.map((artifact) => ({
      ...artifact,
      markdown: truncate(artifact.markdown, 6000),
    })),
  };

  const reviewSection = input.review
    ? [
        `这是第 ${input.review.round} 轮返修。评审 Agent 提出了以下问题，必须逐条处理：`,
        ...input.review.issues.map(
          (issue, index) =>
            `${index + 1}. [${issue.severity}] ${issue.location}：${issue.message}（建议：${issue.suggestion}）`,
        ),
        '',
      ].join('\n')
    : '';

  return [
    '下面是本阶段的输入。请生成 StageOutput JSON。',
    ...(reviewSection ? ['', reviewSection] : []),
    '',
    '输入：',
    JSON.stringify(compact, null, 2),
    '',
    '输出 JSON 结构：',
    JSON.stringify(
      {
        stage: input.stage.key,
        summary: '本轮做了什么，一段话',
        artifacts: [
          {
            key: 'srs',
            type: 'srs',
            title: '需求规格说明书',
            blocks: [
              { id: 'b1', type: 'heading', level: 1, text: '需求规格说明书' },
              { id: 'b2', type: 'paragraph', text: '正文' },
              { id: 'b3', type: 'diagram', diagramKey: 'usecase' },
              { id: 'b4', type: 'requirement', reqId: 'FR-001', text: '需求描述', priority: 'P0' },
            ],
            sourceRefs: ['FR-001'],
          },
        ],
        diagrams: [
          {
            key: 'usecase',
            type: 'mermaid',
            title: '用例图',
            source: 'flowchart LR\\n  U[用户] --> S[系统]',
            sourceRefs: ['FR-001'],
          },
        ],
        questions: [
          {
            id: 'Q-001',
            text: '需要补充的信息',
            why: '为什么问',
            blocking: true,
            options: ['选项 A', '选项 B'],
            defaultAnswer: '选项 A',
          },
        ],
        assumptions: [{ id: 'A-001', text: '假设', impact: '影响', source: '来源' }],
        traceLinks: [{ from: 'UC-01', to: 'FR-001', relation: 'realizes' }],
        changeRequests: [
          {
            id: 'CR-001',
            description: '要求上游补充的内容',
            reason: '为什么需要补充',
            suggestedScope: ['NFR-004'],
          },
        ],
        selfCheck: [{ id: 'C-001', label: '检查项', passed: true }],
        sourceRefs: ['FR-001'],
      },
      null,
      2,
    ),
    ...fileBlockExample(input.stage.key),
  ].join('\n');
}
