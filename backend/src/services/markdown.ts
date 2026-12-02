import type { Block, DiagramDraft } from '../domain/schemas';

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function renderBlock(block: Block, diagrams: Map<string, DiagramDraft>): string {
  switch (block.type) {
    case 'heading':
      return `${'#'.repeat(block.level)} ${block.text}`;
    case 'paragraph':
      return block.text;
    case 'list':
      return block.items.map((item) => `- ${item}`).join('\n');
    case 'table': {
      const header = `| ${block.headers.map(escapeTableCell).join(' | ')} |`;
      const separator = `| ${block.headers.map(() => '---').join(' | ')} |`;
      const rows = block.rows.map(
        (row) => `| ${row.map(escapeTableCell).join(' | ')} |`,
      );
      return [header, separator, ...rows].join('\n');
    }
    case 'diagram': {
      const diagram = diagrams.get(block.diagramKey);
      if (!diagram) {
        return `> [缺少图表：${block.diagramKey}]`;
      }
      const language = diagram.type === 'plantuml' ? 'plantuml' : 'mermaid';
      return `**${diagram.title}**\n\n\`\`\`${language}\n${diagram.source}\n\`\`\``;
    }
    case 'requirement':
      return `- **${block.reqId}**（${block.priority}）${block.text}`;
    case 'testcase':
      return [
        `### ${block.caseId} ${block.title}`,
        '',
        '**步骤**',
        ...block.steps.map((step, index) => `${index + 1}. ${step}`),
        '',
        `**预期结果**：${block.expected}`,
      ].join('\n');
    case 'code':
      return `\`\`\`${block.language}\n${block.source}\n\`\`\``;
    case 'file':
      // 代码文件的路径是一等公民：导出成文档时也要能一眼看出写到哪个文件
      return `\`${block.path}\`\n\n\`\`\`${block.language}\n${block.content}\n\`\`\``;
    default:
      return '';
  }
}

export function renderMarkdown(blocks: Block[], diagrams: DiagramDraft[]): string {
  const diagramMap = new Map(diagrams.map((diagram) => [diagram.key, diagram]));
  return blocks
    .map((block) => renderBlock(block, diagramMap))
    .filter((part) => part.trim().length > 0)
    .join('\n\n');
}
