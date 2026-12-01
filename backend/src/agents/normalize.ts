import { StageOutputSchema, type StageOutput } from '../domain/schemas';
import type { StageKey } from '../domain/stages';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function normalizePriority(value: unknown): 'P0' | 'P1' | 'P2' {
  return value === 'P0' || value === 'P1' || value === 'P2' ? value : 'P1';
}

function normalizeBlock(
  value: unknown,
  prefix: string,
  index: number,
): Record<string, unknown> | null {
  const record = asRecord(value);
  const type = asString(record.type);
  const id = asString(record.id, `${prefix}-b${index + 1}`);
  const base = {
    id,
    ...(record.origin === 'human' ? { origin: 'human' as const } : {}),
    ...(typeof record.locked === 'boolean' ? { locked: record.locked } : {}),
  };

  switch (type) {
    case 'heading':
      return {
        ...base,
        type: 'heading',
        level:
          typeof record.level === 'number' && record.level >= 1 && record.level <= 3
            ? Math.floor(record.level)
            : 2,
        text: asString(record.text, '未命名章节'),
      };
    case 'paragraph':
      return {
        ...base,
        type: 'paragraph',
        text: asString(record.text, '待补充'),
        ...(Array.isArray(record.sourceRefs) ? { sourceRefs: stringArray(record.sourceRefs) } : {}),
      };
    case 'list':
      return {
        ...base,
        type: 'list',
        items: stringArray(record.items).length > 0 ? stringArray(record.items) : ['待补充'],
      };
    case 'table': {
      const headers = stringArray(record.headers);
      const rows = Array.isArray(record.rows)
        ? record.rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell)) : []))
        : [];
      return {
        ...base,
        type: 'table',
        headers: headers.length > 0 ? headers : ['列 1'],
        rows,
      };
    }
    case 'diagram':
      return {
        ...base,
        type: 'diagram',
        diagramKey: asString(record.diagramKey, 'diagram'),
      };
    case 'requirement':
      return {
        ...base,
        type: 'requirement',
        reqId: asString(record.reqId, `FR-${String(index + 1).padStart(3, '0')}`),
        text: asString(record.text, '待补充需求'),
        priority: normalizePriority(record.priority),
      };
    case 'testcase':
      return {
        ...base,
        type: 'testcase',
        caseId: asString(record.caseId, `TC-${String(index + 1).padStart(3, '0')}`),
        title: asString(record.title, '未命名测试用例'),
        steps: stringArray(record.steps).length > 0 ? stringArray(record.steps) : ['执行操作'],
        expected: asString(record.expected, '结果符合预期'),
      };
    case 'code':
      return {
        ...base,
        type: 'code',
        language: asString(record.language, 'text'),
        source: asString(record.source, ''),
      };
    default:
      if (typeof record.text === 'string') {
        return { ...base, type: 'paragraph', text: record.text };
      }
      return null;
  }
}

export function normalizeStageOutput(raw: unknown, stageKey: StageKey): StageOutput {
  const record = asRecord(raw);
  const rawArtifacts = Array.isArray(record.artifacts) ? record.artifacts : [];

  const artifacts = rawArtifacts
    .map((value, artifactIndex) => {
      const artifact = asRecord(value);
      const key = asString(artifact.key, `artifact-${artifactIndex + 1}`);
      const rawBlocks = Array.isArray(artifact.blocks) ? artifact.blocks : [];
      const seenIds = new Set<string>();
      const blocks = rawBlocks
        .map((block, blockIndex) => normalizeBlock(block, key, blockIndex))
        .filter((block): block is Record<string, unknown> => Boolean(block))
        .map((block) => {
          let id = String(block.id);
          while (seenIds.has(id)) id = `${id}-x`;
          seenIds.add(id);
          return { ...block, id };
        });

      return {
        key,
        type: asString(artifact.type, 'other'),
        title: asString(artifact.title, key),
        blocks,
        sourceRefs: stringArray(artifact.sourceRefs),
      };
    })
    .filter((artifact) => artifact.blocks.length > 0);

  if (artifacts.length === 0) {
    throw new Error('Agent output contains no usable artifacts');
  }

  const diagrams = (Array.isArray(record.diagrams) ? record.diagrams : [])
    .map((value) => {
      const diagram = asRecord(value);
      return {
        key: asString(diagram.key, ''),
        type: diagram.type === 'plantuml' ? ('plantuml' as const) : ('mermaid' as const),
        title: asString(diagram.title, '未命名图表'),
        source: asString(diagram.source, 'flowchart LR\n  A[待补充]'),
        sourceRefs: stringArray(diagram.sourceRefs),
      };
    })
    .filter((diagram) => diagram.key.length > 0);

  const questions = (Array.isArray(record.questions) ? record.questions : [])
    .map((value, index) => {
      const question = asRecord(value);
      return {
        id: asString(question.id, `Q-${stageKey.toUpperCase()}-${index + 1}`),
        text: asString(question.text, '需要补充的信息'),
        why: asString(question.why, '影响本阶段产物的完整性'),
        blocking: asBoolean(question.blocking, true),
        options: stringArray(question.options),
        ...(typeof question.defaultAnswer === 'string'
          ? { defaultAnswer: question.defaultAnswer }
          : {}),
      };
    })
    .filter((question) => question.text.length > 0);

  const traceLinks = (Array.isArray(record.traceLinks) ? record.traceLinks : [])
    .map((value) => {
      const link = asRecord(value);
      const relation = asString(link.relation);
      return {
        from: asString(link.from, ''),
        to: asString(link.to, ''),
        relation:
          relation === 'derives_from' ||
          relation === 'realizes' ||
          relation === 'implements' ||
          relation === 'verifies' ||
          relation === 'depends_on'
            ? (relation as
                | 'derives_from'
                | 'realizes'
                | 'implements'
                | 'verifies'
                | 'depends_on')
            : ('depends_on' as const),
      };
    })
    .filter((link) => link.from.length > 0 && link.to.length > 0);

  const assumptions = (Array.isArray(record.assumptions) ? record.assumptions : [])
    .map((value, index) => {
      const assumption = asRecord(value);
      return {
        id: asString(assumption.id, `A-${String(index + 1).padStart(3, '0')}`),
        text: asString(assumption.text, '未说明的假设'),
        impact: asString(assumption.impact, '待评估'),
        ...(typeof assumption.source === 'string' ? { source: assumption.source } : {}),
      };
    })
    .filter((assumption) => assumption.text.length > 0);

  const selfCheck = (Array.isArray(record.selfCheck) ? record.selfCheck : [])
    .map((value, index) => {
      const item = asRecord(value);
      return {
        id: asString(item.id, `C-${String(index + 1).padStart(3, '0')}`),
        label: asString(item.label, '检查项'),
        passed: asBoolean(item.passed, false),
        ...(typeof item.note === 'string' ? { note: item.note } : {}),
      };
    })
    .filter((item) => item.label.length > 0);

  const changeRequests = (Array.isArray(record.changeRequests)
    ? record.changeRequests
    : []
  )
    .map((value, index) => {
      const change = asRecord(value);
      return {
        id: asString(change.id, `CR-${String(index + 1).padStart(3, '0')}`),
        description: asString(change.description, ''),
        ...(typeof change.reason === 'string' ? { reason: change.reason } : {}),
        suggestedScope: stringArray(change.suggestedScope),
      };
    })
    .filter((change) => change.description.length > 0);

  return StageOutputSchema.parse({
    stage: asString(record.stage, stageKey),
    summary: asString(record.summary, '本阶段已完成生成。'),
    artifacts,
    diagrams,
    questions,
    assumptions,
    traceLinks,
    changeRequests,
    selfCheck,
    sourceRefs: stringArray(record.sourceRefs),
  });
}
