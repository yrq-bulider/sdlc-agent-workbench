import type { StageKey } from '../domain/stages';
import type { StageOutput } from '../domain/schemas';
import type { ReviewIssueInput, StageInputUpstream } from '../domain/types';

function extractRequirementIds(upstream: StageInputUpstream[]): string[] {
  const ids = new Set<string>();
  for (const artifact of upstream) {
    const matches = artifact.markdown.match(/\b(?:FR|NFR)-\d+\b/g) ?? [];
    for (const match of matches) ids.add(match);
  }
  return [...ids].sort();
}

function hasLink(
  output: StageOutput,
  node: string,
  targetPrefixes: string[],
): boolean {
  return output.traceLinks.some((link) => {
    const other = link.from === node ? link.to : link.to === node ? link.from : null;
    if (!other) return false;
    return targetPrefixes.some((prefix) => other.startsWith(prefix));
  });
}

function referencedDiagramKeys(output: StageOutput): string[] {
  const keys: string[] = [];
  for (const artifact of output.artifacts) {
    for (const block of artifact.blocks) {
      if (block.type === 'diagram') keys.push(block.diagramKey);
    }
  }
  return keys;
}

export function reviewStageOutput(
  stageKey: StageKey,
  output: StageOutput,
  upstream: StageInputUpstream[],
): ReviewIssueInput[] {
  const issues: ReviewIssueInput[] = [];
  const requirementIds = extractRequirementIds(upstream);

  if (output.artifacts.length === 0) {
    issues.push({
      severity: 'high',
      message: '本阶段没有生成任何文档产物',
      location: stageKey,
      suggestion: '至少生成一份该阶段的核心文档',
    });
  }

  const availableDiagrams = new Set(output.diagrams.map((diagram) => diagram.key));
  for (const key of referencedDiagramKeys(output)) {
    if (!availableDiagrams.has(key)) {
      issues.push({
        severity: 'high',
        message: `文档引用了不存在的图表：${key}`,
        location: key,
        suggestion: '补充图表源码，或删除该图表引用',
      });
    }
  }

  if (stageKey === 'requirements') {
    const reqIds = output.artifacts
      .flatMap((artifact) => artifact.blocks)
      .filter((block) => block.type === 'requirement')
      .map((block) => (block.type === 'requirement' ? block.reqId : ''));
    const duplicates = reqIds.filter((id, index) => reqIds.indexOf(id) !== index);
    for (const duplicate of new Set(duplicates)) {
      issues.push({
        severity: 'high',
        message: `需求 ID 重复：${duplicate}`,
        location: duplicate,
        suggestion: '为每条需求分配唯一 ID',
      });
    }
    for (const reqId of reqIds.filter((id) => id.startsWith('FR-'))) {
      if (!hasLink(output, reqId, ['UC-'])) {
        issues.push({
          severity: 'medium',
          message: `功能需求 ${reqId} 没有关联用例`,
          location: reqId,
          suggestion: '补充用例，或在追溯边中建立 UC 与 FR 的关系',
        });
      }
    }
  }

  if (stageKey === 'design') {
    for (const reqId of requirementIds.filter((id) => id.startsWith('FR-'))) {
      if (!hasLink(output, reqId, ['MOD-', 'API-', 'TBL-', 'CLASS-', 'ADR-'])) {
        issues.push({
          severity: 'high',
          message: `需求 ${reqId} 没有设计落点`,
          location: reqId,
          suggestion: '在模块、接口、数据表或 ADR 中体现该需求，并补充追溯边',
        });
      }
    }
    if (output.diagrams.length === 0) {
      issues.push({
        severity: 'medium',
        message: '设计阶段没有生成架构图或时序图',
        location: stageKey,
        suggestion: '至少补充架构图和一张关键时序图',
      });
    }
  }

  if (stageKey === 'test') {
    for (const reqId of requirementIds.filter((id) => id.startsWith('FR-'))) {
      if (!hasLink(output, reqId, ['TC-'])) {
        issues.push({
          severity: 'high',
          message: `需求 ${reqId} 没有测试用例覆盖`,
          location: reqId,
          suggestion: '补充测试用例，并建立 TC 与 FR 的 verifies 追溯边',
        });
      }
    }
  }

  if (stageKey === 'implementation') {
    // 路径合法性与"能不能编译"由 CodegenService 判定（它才真的要写盘），
    // 这里只补它不看的工程完整性问题，避免同一问题报两遍。
    const files = output.artifacts
      .flatMap((artifact) => artifact.blocks)
      .flatMap((block) => (block.type === 'file' ? [block] : []));

    if (files.length > 0) {
      const hasEntry = files.some((file) =>
        /(^|\/)(index|main|app|server)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file.path),
      );
      if (!hasEntry) {
        issues.push({
          severity: 'medium',
          message: '代码里找不到入口文件（index/main/app/server）',
          location: 'codebase',
          suggestion: '补一个入口文件并说明启动顺序',
        });
      }

      const hasManifest = files.some((file) =>
        /(^|\/)(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|requirements\.txt)$/.test(file.path),
      );
      if (!hasManifest) {
        issues.push({
          severity: 'medium',
          message: '代码里缺少依赖清单（package.json 等）',
          location: 'codebase',
          suggestion: '补充依赖清单，让工程能被别人直接安装运行',
        });
      }
    }
  }

  for (const check of output.selfCheck) {
    if (!check.passed) {
      issues.push({
        severity: 'medium',
        message: `自检未通过：${check.label}`,
        location: check.id,
        suggestion: check.note ?? '根据自检项补充内容',
      });
    }
  }

  const unique = new Map<string, ReviewIssueInput>();
  for (const issue of issues) {
    unique.set(`${issue.severity}:${issue.location}:${issue.message}`, issue);
  }
  return [...unique.values()];
}
