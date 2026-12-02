export const STAGE_KEYS = [
  'initiation',
  'requirements',
  'design',
  'test',
  'implementation',
  'deployment',
] as const;

export type StageKey = (typeof STAGE_KEYS)[number];

export type StageStatus =
  | 'not_started'
  | 'ready'
  | 'running'
  | 'awaiting_answers'
  | 'awaiting_approval'
  | 'approved'
  | 'stale'
  | 'failed';

export interface StageDefinition {
  key: StageKey;
  title: string;
  order: number;
  requiredUpstream: StageKey[];
  agent: string;
  artifactTypes: string[];
  description: string;
  requiredSlots: string[];
  qualityChecks: string[];
}

export const STAGE_DEFINITIONS: StageDefinition[] = [
  {
    key: 'initiation',
    title: '立项与可行性',
    order: 0,
    requiredUpstream: [],
    agent: 'initiation',
    artifactTypes: ['feasibility'],
    description: '明确项目目标、范围、约束和主要风险，形成可行性结论。',
    requiredSlots: ['项目目标', '项目范围', '约束条件'],
    qualityChecks: ['目标可衡量', '范围边界清楚', '风险有应对措施'],
  },
  {
    key: 'requirements',
    title: '需求分析',
    order: 1,
    requiredUpstream: ['initiation'],
    agent: 'requirements',
    artifactTypes: ['srs'],
    description: '把项目目标转成可测试的功能需求、非功能需求和用例。',
    requiredSlots: ['目标用户', '核心业务流程', '非功能需求'],
    qualityChecks: [
      '每条 FR 有验收标准',
      '每个用例有主成功场景和异常场景',
      '需求有唯一 ID',
      '需求之间没有明显冲突',
    ],
  },
  {
    key: 'design',
    title: '概要/详细设计',
    order: 2,
    requiredUpstream: ['requirements'],
    agent: 'design',
    artifactTypes: ['design'],
    description: '把需求转成架构、模块、数据、接口、类和关键时序。',
    requiredSlots: ['技术约束', '核心数据实体', '关键业务场景'],
    qualityChecks: [
      '每个 P0 需求有设计落点',
      '每个关键用例至少一张时序图',
      '接口有请求/响应/错误码',
      '数据实体与领域模型一致',
    ],
  },
  {
    key: 'test',
    title: '测试',
    order: 3,
    requiredUpstream: ['requirements', 'design'],
    agent: 'test',
    artifactTypes: ['test-plan'],
    description: '根据需求和设计生成测试计划、测试用例和覆盖矩阵。',
    requiredSlots: ['测试范围', '验收标准', '关键异常场景'],
    qualityChecks: [
      '每条 P0 需求至少一个测试用例',
      '用例有步骤和预期结果',
      '覆盖主流程和异常流程',
      '测试数据可构造',
    ],
  },
  {
    key: 'implementation',
    title: '编码实现',
    order: 4,
    requiredUpstream: ['design', 'test'],
    agent: 'implementation',
    artifactTypes: ['codebase'],
    description: '按设计与测试用例生成可编译的代码文件树，并通过类型检查。',
    requiredSlots: ['工程结构', '核心模块实现', '入口与运行方式'],
    qualityChecks: [
      '文件路径全部为相对路径',
      '有入口文件与依赖清单',
      'typescript 严格模式可编译',
      '关键测试用例有对应实现落点',
    ],
  },
  {
    key: 'deployment',
    title: '部署与维护',
    order: 5,
    requiredUpstream: ['implementation'],
    agent: 'deployment',
    artifactTypes: ['runbook'],
    description: '形成部署、监控、回滚和变更维护方案。',
    requiredSlots: ['运行环境', '部署步骤', '回滚方案'],
    qualityChecks: ['环境要求明确', '部署步骤可执行', '有回滚和监控方案'],
  },
];

export function isStageKey(value: string): value is StageKey {
  return (STAGE_KEYS as readonly string[]).includes(value);
}

/**
 * 重跑失败后阶段应该回到什么状态。
 *
 * 旧实现一律置为 failed，但"已批准 / 待批准 / 已过期"的阶段本来就有产物，
 * 失败的只是这次重跑（常见原因：模型 502、超时）。把状态改成 failed 会让
 * 已批准产物失去批准状态、下游门禁突然不通过 —— 用户看到的现象是"点了一下重跑，
 * 整个项目退回去了"。所以有产物的阶段失败时保留原状态，只有无产物的阶段才置 failed。
 */
export function stageStatusAfterRunFailure(previous: StageStatus): StageStatus {
  if (previous === 'approved' || previous === 'awaiting_approval' || previous === 'stale') {
    return previous;
  }
  return 'failed';
}

export function getStageDefinition(key: string): StageDefinition | undefined {
  return STAGE_DEFINITIONS.find((stage) => stage.key === key);
}

export function getStageOrder(key: StageKey): number {
  return getStageDefinition(key)?.order ?? Number.MAX_SAFE_INTEGER;
}
