import type { StageKey } from '../domain/stages';
import { getStageOrder } from '../domain/stages';
import type { ImpactResult, TraceLinkRecord } from '../domain/types';

function extractNodeIds(text: string): string[] {
  return [
    ...new Set(
      text.match(/\b(?:FR|NFR|UC|MOD|API|TBL|TC|ADR|ENV|CLASS)-\d+\b/g) ?? [],
    ),
  ];
}

function stageForNode(node: string): StageKey | null {
  if (/^(FR|NFR|UC)-/.test(node)) return 'requirements';
  if (/^(MOD|API|TBL|ADR|CLASS)-/.test(node)) return 'design';
  if (/^TC-/.test(node)) return 'test';
  if (/^ENV-/.test(node)) return 'deployment';
  return null;
}

export class ImpactAnalyzer {
  analyze(
    links: TraceLinkRecord[],
    description: string,
    affectedNodes?: string[],
  ): ImpactResult {
    const adjacency = new Map<string, Set<string>>();
    const allNodes = new Set<string>();

    for (const link of links) {
      allNodes.add(link.from);
      allNodes.add(link.to);
      if (!adjacency.has(link.from)) adjacency.set(link.from, new Set());
      if (!adjacency.has(link.to)) adjacency.set(link.to, new Set());
      adjacency.get(link.from)?.add(link.to);
      adjacency.get(link.to)?.add(link.from);
    }

    let seeds = (affectedNodes ?? []).filter(Boolean);
    if (seeds.length === 0) {
      seeds = extractNodeIds(description);
    }
    if (seeds.length === 0) {
      seeds = [...allNodes].filter((node) => /^(FR|NFR|UC)-/.test(node));
    }
    if (seeds.length === 0) {
      seeds = [...allNodes];
    }

    const visited = new Set<string>();
    const queue = [...seeds];
    while (queue.length > 0) {
      const node = queue.shift() as string;
      if (visited.has(node)) continue;
      visited.add(node);
      for (const next of adjacency.get(node) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }

    const stages = [...new Set([...visited].map(stageForNode).filter(Boolean))] as StageKey[];
    stages.sort((a, b) => getStageOrder(a) - getStageOrder(b));

    const nodeList = [...visited].sort();
    const summary =
      nodeList.length === 0
        ? '未找到可追溯节点，建议先完成需求/设计阶段并建立追溯边。'
        : `影响 ${nodeList.length} 个追溯节点，涉及 ${stages.length} 个阶段：${stages.join('、')}。`;

    return {
      seeds: [...new Set(seeds)].sort(),
      nodes: nodeList,
      stages,
      summary,
    };
  }
}
