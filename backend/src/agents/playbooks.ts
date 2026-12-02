import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';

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
    '',
    `本阶段必须覆盖：${definition.requiredSlots.join('、')}。`,
    `质量检查：${definition.qualityChecks.join('；')}。`,
  ].join('\n');
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n[内容过长，已截断]`;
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
  ].join('\n');
}
