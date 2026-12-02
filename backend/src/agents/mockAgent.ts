import type { StageDefinition } from '../domain/stages';
import type {
  ArtifactDraft,
  Block,
  DiagramDraft,
  QuestionDraft,
  StageOutput,
} from '../domain/schemas';
import type { StageInput } from '../domain/types';
import type { AgentResult, StageAgent } from './types';

class BlockFactory {
  private index = 0;

  constructor(private readonly prefix: string) {}

  private id(): string {
    this.index += 1;
    return `${this.prefix}-b${this.index}`;
  }

  heading(text: string, level: 1 | 2 | 3 = 2): Block {
    return { id: this.id(), type: 'heading', level, text };
  }

  paragraph(text: string): Block {
    return { id: this.id(), type: 'paragraph', text };
  }

  list(items: string[]): Block {
    return { id: this.id(), type: 'list', items };
  }

  table(headers: string[], rows: string[][]): Block {
    return { id: this.id(), type: 'table', headers, rows };
  }

  diagram(diagramKey: string): Block {
    return { id: this.id(), type: 'diagram', diagramKey };
  }

  requirement(reqId: string, text: string, priority: 'P0' | 'P1' | 'P2'): Block {
    return { id: this.id(), type: 'requirement', reqId, text, priority };
  }

  testcase(
    caseId: string,
    title: string,
    steps: string[],
    expected: string,
  ): Block {
    return { id: this.id(), type: 'testcase', caseId, title, steps, expected };
  }

  file(path: string, language: string, content: string): Block {
    return { id: this.id(), type: 'file', path, language, content };
  }
}

function artifact(
  key: string,
  type: string,
  title: string,
  blocks: Block[],
  sourceRefs: string[] = [],
): ArtifactDraft {
  return { key, type, title, blocks, sourceRefs };
}

function extractFrIds(input: StageInput): string[] {
  const text = input.upstream.map((artifact) => artifact.markdown).join('\n');
  const ids = [...new Set(text.match(/\bFR-\d+\b/g) ?? [])].sort();
  return ids.length > 0
    ? ids
    : ['FR-001', 'FR-002', 'FR-003', 'FR-004', 'FR-005', 'FR-006'];
}

function hasAnswer(input: StageInput, keyword: string): boolean {
  return input.human.answers.some(
    (answer) => answer.text.includes(keyword) || answer.answer.includes(keyword),
  );
}

function projectConstraintRows(input: StageInput): string[][] {
  const entries = Object.entries(input.project.constraints);
  if (entries.length === 0) {
    return [['团队规模', '课程项目小组'], ['周期', '待确认'], ['技术栈', '待确认']];
  }
  return entries.map(([key, value]) => [
    key,
    Array.isArray(value) ? value.join('、') : String(value),
  ]);
}

/** 一句话描述可能自带句末标点，拼进长句时去掉，避免出现「。。」 */
function sentence(value: string): string {
  return value.trim().replace(/[。．.!！?？]+$/, '');
}

function buildInitiation(input: StageInput): StageOutput {
  const f = new BlockFactory('feasibility');
  const goals =
    input.project.goals.length > 0
      ? input.project.goals
      : ['完成核心业务流程的闭环', '形成可演示、可追溯的课程项目'];

  return {
    stage: 'initiation',
    summary: `已完成《${input.project.name}》的立项与可行性分析，明确目标、约束和主要风险。`,
    artifacts: [
      artifact(
        'feasibility',
        'feasibility',
        '可行性分析报告',
        [
          f.heading('可行性分析报告', 1),
          f.paragraph(
            `${input.project.name}：${sentence(input.project.oneLiner)}。本阶段的目标是确认项目值得做、可以做、以及先做到什么程度。`,
          ),
          f.heading('1. 项目目标'),
          f.list(goals),
          f.heading('2. 约束条件'),
          f.table(['约束项', '说明'], projectConstraintRows(input)),
          f.heading('3. 可行性结论'),
          f.paragraph(
            '在课程项目周期和现有技术条件下，建议采用“先核心流程、后增强功能”的策略。核心流程可在 MVP 内完成，非核心功能通过迭代补充。',
          ),
          f.heading('4. 主要风险与应对'),
          f.table(
            ['风险', '影响', '应对'],
            [
              ['需求范围膨胀', '演示做不完', '锁定 P0 需求，P1/P2 延后'],
              ['外部服务不可用', '演示中断', '准备 Mock 数据和录屏'],
              ['文档与实现脱节', '答辩被追问', '用追溯矩阵同步需求和设计'],
            ],
          ),
          f.heading('5. 系统上下文'),
          f.diagram('context'),
        ],
        ['Goal-01'],
      ),
    ],
    diagrams: [
      {
        key: 'context',
        type: 'mermaid',
        title: '系统上下文图',
        source: [
          'flowchart LR',
          '  U[普通用户] --> S[目标系统]',
          '  A[管理员] --> S',
          '  S --> D[(数据存储)]',
        ].join('\n'),
        sourceRefs: ['Goal-01'],
      },
    ],
    questions: [],
    assumptions: [
      {
        id: 'A-001',
        text: '课程项目以 Web 端演示为主',
        impact: '影响技术选型和部署方式',
        source: '默认假设',
      },
    ],
    traceLinks: [],
    changeRequests: [],
    selfCheck: [
      { id: 'C-001', label: '目标可衡量', passed: true },
      { id: 'C-002', label: '范围边界清楚', passed: true },
      { id: 'C-003', label: '风险有应对措施', passed: true },
    ],
    sourceRefs: ['Goal-01'],
  };
}

function buildRequirements(input: StageInput): StageOutput {
  const f = new BlockFactory('srs');
  const projectName = input.project.name;
  const nfrRows: Array<[string, string, string]> = [
    ['NFR-001', '性能', '核心查询在正常数据量下 2 秒内返回'],
    ['NFR-002', '安全', '登录态校验，敏感操作需要权限控制'],
    ['NFR-003', '可用性', '关键流程有错误提示和重试入口'],
  ];

  return {
    stage: 'requirements',
    summary: `已生成《${projectName}》的需求规格说明书初稿，包含 6 条功能需求、3 条非功能需求、用例图和领域模型。`,
    artifacts: [
      artifact(
        'srs',
        'srs',
        '需求规格说明书',
        [
          f.heading('需求规格说明书', 1),
          f.paragraph(
            `本文档描述${projectName}的功能需求、非功能需求和验收标准。每条需求都有唯一 ID，供设计、测试和变更追溯使用。`,
          ),
          f.heading('1. 引言'),
          f.paragraph(
            `项目一句话：${sentence(input.project.oneLiner)}。目标用户是课程项目面向的普通用户和管理员。`,
          ),
          f.heading('2. 干系人'),
          f.table(
            ['角色', '关注点', '典型诉求'],
            [
              ['普通用户', '流程是否顺畅', '快速完成核心业务操作'],
              ['管理员', '内容/数据是否可控', '审核、查询、处理异常'],
              ['课程评审', '过程是否规范', '文档、图表、追溯完整'],
            ],
          ),
          f.heading('3. 功能需求'),
          f.requirement('FR-001', '用户注册、登录与退出，区分普通用户和管理员角色。', 'P0'),
          f.requirement('FR-002', '用户可以创建并发布核心业务对象，填写必填字段后保存。', 'P0'),
          f.requirement('FR-003', '用户可以按关键词和状态查询业务对象，并查看详情。', 'P0'),
          f.requirement('FR-004', '用户可以提交核心业务申请/订单，系统记录状态和提交时间。', 'P0'),
          f.requirement('FR-005', '用户可以查看自己的历史记录和处理进度。', 'P1'),
          f.requirement('FR-006', '管理员可以审核业务对象、处理异常并查看统计。', 'P1'),
          f.heading('4. 非功能需求'),
          ...nfrRows.map(([id, title, text]) =>
            f.requirement(id, `${title}：${text}`, 'P1'),
          ),
          f.heading('5. 用例模型'),
          f.paragraph(
            '核心用例包括注册登录、发布信息、查询信息、提交申请、查看记录和管理员审核。',
          ),
          f.diagram('usecase'),
          f.heading('6. 领域模型'),
          f.paragraph(
            '领域模型围绕用户、业务对象和业务记录展开，后续设计阶段会映射为数据表和接口。',
          ),
          f.diagram('domain'),
          f.heading('7. 验收标准'),
          f.table(
            ['需求', '验收标准'],
            [
              ['FR-001', '正确角色登录后进入对应首页；错误密码有提示'],
              ['FR-002', '必填字段为空时不能提交；成功后列表可见'],
              ['FR-003', '关键词和状态组合查询结果正确'],
              ['FR-004', '提交后生成唯一记录号，状态为“待处理”'],
              ['FR-005', '只能看到自己的记录'],
              ['FR-006', '管理员可以审核并留下处理记录'],
            ],
          ),
        ],
        ['FR-001', 'FR-002', 'FR-003', 'FR-004', 'FR-005', 'FR-006'],
      ),
    ],
    diagrams: [
      {
        key: 'usecase',
        type: 'mermaid',
        title: '用例图',
        source: [
          'flowchart LR',
          '  U[普通用户] --> UC1[注册登录]',
          '  U --> UC2[发布信息]',
          '  U --> UC3[查询信息]',
          '  U --> UC4[提交申请]',
          '  U --> UC5[查看记录]',
          '  A[管理员] --> UC6[审核管理]',
        ].join('\n'),
        sourceRefs: ['FR-001', 'FR-002', 'FR-003', 'FR-004', 'FR-005', 'FR-006'],
      },
      {
        key: 'domain',
        type: 'mermaid',
        title: '领域类图',
        source: [
          'classDiagram',
          '  class User {',
          '    +id',
          '    +name',
          '    +role',
          '  }',
          '  class Item {',
          '    +id',
          '    +title',
          '    +status',
          '  }',
          '  class Record {',
          '    +id',
          '    +status',
          '    +createdAt',
          '  }',
          '  User "1" --> "*" Item : owns',
          '  User "1" --> "*" Record : creates',
          '  Item "1" --> "*" Record : referenced',
        ].join('\n'),
        sourceRefs: ['FR-002', 'FR-004'],
      },
    ],
    questions: [
      {
        id: 'Q-REQ-001',
        text: '管理员端是否需要在本次 MVP 中完整实现？',
        why: '影响 FR-006 的优先级和设计范围',
        blocking: false,
        options: ['完整实现', '只做审核列表', '本期不做'],
        defaultAnswer: '只做审核列表',
      },
    ],
    assumptions: [
      {
        id: 'A-002',
        text: '本期只做一个核心业务对象，不扩展多业务线',
        impact: '控制需求范围',
        source: '默认假设',
      },
    ],
    traceLinks: [
      { from: 'UC-01', to: 'FR-001', relation: 'realizes' },
      { from: 'UC-02', to: 'FR-002', relation: 'realizes' },
      { from: 'UC-03', to: 'FR-003', relation: 'realizes' },
      { from: 'UC-04', to: 'FR-004', relation: 'realizes' },
      { from: 'UC-05', to: 'FR-005', relation: 'realizes' },
      { from: 'UC-06', to: 'FR-006', relation: 'realizes' },
    ],
    changeRequests: [],
    selfCheck: [
      { id: 'C-101', label: '每条 FR 有验收标准', passed: true },
      { id: 'C-102', label: '每个用例有主成功场景', passed: true },
      { id: 'C-103', label: '需求有唯一 ID', passed: true },
    ],
    sourceRefs: ['FR-001', 'FR-002', 'FR-003', 'FR-004', 'FR-005', 'FR-006'],
  };
}

function buildDesign(input: StageInput): StageOutput {
  const f = new BlockFactory('design');
  const frIds = extractFrIds(input);
  const needsExceptionRule = !hasAnswer(input, '回滚');
  const questions: QuestionDraft[] = needsExceptionRule
    ? [
        {
          id: 'Q-DESIGN-001',
          text: '核心业务失败时是否需要回滚或补偿？',
          why: '影响接口错误码、数据一致性和测试用例',
          blocking: true,
          options: ['需要，失败回滚', '只记录失败，不回滚', '本期暂不处理'],
          defaultAnswer: '需要，失败回滚',
        },
      ]
    : [];

  const moduleRows = frIds.map((frId, index) => [
    `MOD-${String(index + 1).padStart(2, '0')}`,
    `模块 ${index + 1}`,
    frId,
    'Controller + Service + Repository',
  ]);

  return {
    stage: 'design',
    summary: needsExceptionRule
      ? '已生成概要设计和详细设计初稿；发现异常处理规则缺口，需要补充后再批准。'
      : '已根据补充后的异常处理规则更新设计文档。',
    artifacts: [
      artifact(
        'design',
        'design',
        '概要设计与详细设计说明书',
        [
          f.heading('概要设计与详细设计说明书', 1),
          f.paragraph(
            `本文档把《${input.project.name}》的已批准需求转换为可实现的设计。设计遵循“先跑通核心流程，再扩展”的原则。`,
          ),
          f.heading('1. 设计目标与约束'),
          f.list([
            '覆盖全部 P0 需求',
            '核心流程有明确的接口和数据落点',
            '异常场景有统一的错误处理方式',
            '课程演示环境优先单机可运行',
          ]),
          f.heading('2. 总体架构'),
          f.paragraph(
            '采用 Web 前端 + API 服务 + 关系型数据库的三层结构；前端负责交互，API 负责业务规则，数据库负责持久化。',
          ),
          f.diagram('architecture'),
          f.heading('3. 模块划分'),
          f.table(['模块 ID', '模块名', '对应需求', '职责'], moduleRows),
          f.heading('4. 数据设计'),
          f.paragraph(
            '核心数据实体包括用户、业务对象和业务记录；业务记录通过外键关联用户和业务对象。',
          ),
          f.diagram('er'),
          f.table(
            ['表', '关键字段', '说明'],
            [
              ['users', 'id, name, role, password_hash', '用户与角色'],
              ['items', 'id, owner_id, title, status', '业务对象'],
              ['records', 'id, user_id, item_id, status, created_at', '业务记录'],
            ],
          ),
          f.heading('5. 接口设计'),
          f.table(
            ['接口 ID', '方法与路径', '用途', '错误码'],
            [
              ['API-01', 'POST /api/auth/login', '登录', '401, 422'],
              ['API-02', 'POST /api/items', '发布业务对象', '400, 403'],
              ['API-03', 'GET /api/items', '查询列表', '400'],
              ['API-04', 'POST /api/records', '提交业务记录', '400, 409'],
              ['API-05', 'GET /api/records', '查看记录', '401'],
            ],
          ),
          f.heading('6. 关键时序'),
          f.paragraph('以“提交业务记录”为例，展示前端、API 和数据库之间的交互。'),
          f.diagram('sequence'),
          f.heading('7. 设计决策（ADR）'),
          f.list([
            'ADR-01：先做单体 API，不拆微服务，降低课程演示的部署复杂度。',
            'ADR-02：错误处理统一使用业务错误码，前端按错误码提示。',
            'ADR-03：核心流程使用数据库事务，失败时回滚。',
          ]),
        ],
        frIds,
      ),
    ],
    diagrams: [
      {
        key: 'architecture',
        type: 'mermaid',
        title: '系统架构图',
        source: [
          'flowchart LR',
          '  W[Web 前端] --> A[API 服务]',
          '  A --> S[业务服务]',
          '  S --> DB[(数据库)]',
          '  A --> L[日志/监控]',
        ].join('\n'),
        sourceRefs: frIds,
      },
      {
        key: 'er',
        type: 'mermaid',
        title: 'ER 图',
        source: [
          'erDiagram',
          '  USER ||--o{ ITEM : owns',
          '  USER ||--o{ RECORD : creates',
          '  ITEM ||--o{ RECORD : referenced',
        ].join('\n'),
        sourceRefs: ['FR-002', 'FR-004'],
      },
      {
        key: 'sequence',
        type: 'mermaid',
        title: '提交业务记录时序图',
        source: [
          'sequenceDiagram',
          '  actor U as 用户',
          '  participant W as Web',
          '  participant A as API',
          '  participant D as DB',
          '  U->>W: 提交记录',
          '  W->>A: POST /api/records',
          '  A->>D: 开启事务并写入',
          '  D-->>A: 成功',
          '  A-->>W: 返回记录号',
          '  W-->>U: 提示提交成功',
        ].join('\n'),
        sourceRefs: ['FR-004'],
      },
    ],
    questions,
    assumptions: [
      {
        id: 'A-003',
        text: '使用单体 API + 关系型数据库',
        impact: '影响架构图和部署方式',
        source: '课程演示约束',
      },
    ],
    traceLinks: [
      ...frIds.map((frId, index) => ({
        from: `MOD-${String(index + 1).padStart(2, '0')}`,
        to: frId,
        relation: 'realizes' as const,
      })),
      { from: 'API-04', to: 'UC-04', relation: 'implements' },
      { from: 'TBL-03', to: 'MOD-01', relation: 'depends_on' },
    ],
    changeRequests: [
      {
        id: 'CR-DESIGN-001',
        description: '核心业务失败时的回滚与补偿规则没有需求依据，建议在需求中补充为独立非功能需求',
        reason: '异常路径缺少需求条款，接口错误码与测试用例无法对齐',
        suggestedScope: ['NFR-004'],
      },
    ],
    selfCheck: [
      { id: 'C-201', label: '每个 P0 需求有设计落点', passed: frIds.length > 0 },
      { id: 'C-202', label: '关键场景有时序图', passed: true },
      { id: 'C-203', label: '异常处理规则已确认', passed: !needsExceptionRule },
    ],
    sourceRefs: frIds,
  };
}

function buildTest(input: StageInput): StageOutput {
  const f = new BlockFactory('test');
  const frIds = extractFrIds(input);
  const testCases = frIds.map((frId, index) => {
    const number = String(index + 1).padStart(3, '0');
    return {
      caseId: `TC-${number}`,
      title: `验证 ${frId} 的主流程`,
      steps: ['准备满足前置条件的数据', `执行 ${frId} 对应的业务操作`, '检查页面提示和数据状态'],
      expected: `${frId} 对应的功能按验收标准完成，数据状态正确`,
    };
  });

  return {
    stage: 'test',
    summary: `已生成测试计划与 ${testCases.length} 条核心测试用例，覆盖需求清单中的功能需求。`,
    artifacts: [
      artifact(
        'test-plan',
        'test-plan',
        '测试计划与用例',
        [
          f.heading('测试计划与用例', 1),
          f.paragraph(
            `本文档针对《${input.project.name}》的已批准需求和设计，定义测试范围、策略、用例和覆盖矩阵。`,
          ),
          f.heading('1. 测试范围'),
          f.list([
            '功能测试：登录、发布、查询、提交、记录查看',
            '异常测试：必填校验、权限不足、重复提交',
            '非功能抽测：关键查询响应时间、错误提示',
          ]),
          f.heading('2. 测试策略'),
          f.table(
            ['层级', '方法', '关注点'],
            [
              ['接口测试', '按 API 清单构造请求', '状态码、字段、错误码'],
              ['页面测试', '按用户路径操作', '提示、跳转、数据展示'],
              ['回归测试', '变更后重跑受影响用例', '不影响已有功能'],
            ],
          ),
          f.heading('3. 测试用例'),
          ...testCases.flatMap((testCase) => [
            f.testcase(
              testCase.caseId,
              testCase.title,
              testCase.steps,
              testCase.expected,
            ),
          ]),
          f.heading('4. 需求覆盖矩阵'),
          f.table(
            ['需求', '测试用例', '覆盖状态'],
            frIds.map((frId, index) => [
              frId,
              `TC-${String(index + 1).padStart(3, '0')}`,
              '已覆盖',
            ]),
          ),
          f.heading('5. 缺陷管理'),
          f.paragraph(
            '缺陷记录包含：复现步骤、实际结果、期望结果、严重级别、影响需求 ID。修复后必须回归对应测试用例。',
          ),
        ],
        frIds,
      ),
    ],
    diagrams: [
      {
        key: 'test-flow',
        type: 'mermaid',
        title: '测试执行流程',
        source: [
          'flowchart LR',
          '  A[准备测试数据] --> B[执行用例]',
          '  B --> C{结果通过?}',
          '  C -->|是| D[记录通过]',
          '  C -->|否| E[提交缺陷]',
          '  E --> F[修复后回归]',
          '  F --> B',
        ].join('\n'),
        sourceRefs: ['FR-001'],
      },
    ],
    questions: [],
    assumptions: [],
    traceLinks: frIds.map((frId, index) => ({
      from: `TC-${String(index + 1).padStart(3, '0')}`,
      to: frId,
      relation: 'verifies' as const,
    })),
    changeRequests: [],
    selfCheck: [
      { id: 'C-301', label: '每条 P0 需求至少一个测试用例', passed: frIds.length > 0 },
      { id: 'C-302', label: '用例有步骤和预期结果', passed: true },
      { id: 'C-303', label: '覆盖主流程和异常流程', passed: true },
    ],
    sourceRefs: frIds,
  };
}

function buildImplementation(input: StageInput): StageOutput {
  const f = new BlockFactory('codebase');
  const frIds = extractFrIds(input);
  const typesSource = [
    'export interface Task {',
    '  id: string;',
    '  title: string;',
    '  done: boolean;',
    '}',
    '',
    "export type TaskFilter = 'all' | 'open' | 'done';",
  ].join('\n');

  const serviceSource = [
    "import type { Task, TaskFilter } from './types.js';",
    '',
    'export class TaskService {',
    '  private readonly tasks = new Map<string, Task>();',
    '  private seq = 0;',
    '',
    '  create(title: string): Task {',
    '    this.seq += 1;',
    "    const task: Task = { id: 'T-' + this.seq, title, done: false };",
    '    this.tasks.set(task.id, task);',
    '    return task;',
    '  }',
    '',
    '  toggle(id: string): Task {',
    '    const task = this.tasks.get(id);',
    "    if (!task) throw new Error('任务不存在：' + id);",
    '    const next: Task = { ...task, done: !task.done };',
    '    this.tasks.set(id, next);',
    '    return next;',
    '  }',
    '',
    "  list(filter: TaskFilter = 'all'): Task[] {",
    '    const all = [...this.tasks.values()];',
    "    if (filter === 'open') return all.filter((task) => !task.done);",
    "    if (filter === 'done') return all.filter((task) => task.done);",
    '    return all;',
    '  }',
    '}',
  ].join('\n');

  const indexSource = [
    "import { TaskService } from './taskService.js';",
    '',
    'const service = new TaskService();',
    "service.create('联调用任务');",
    "service.create('补充测试用例');",
    "const first = service.list('all')[0];",
    'if (first) service.toggle(first.id);',
    '',
    'const summary = { total: service.list().length, open: service.list(\'open\').length };',
    'console.log(JSON.stringify(summary));',
  ].join('\n');

  const packageJson = JSON.stringify(
    {
      name: 'todo-demo',
      version: '0.1.0',
      private: true,
      type: 'module',
      scripts: { start: 'node dist/index.js' },
    },
    null,
    2,
  );

  return {
    stage: 'implementation',
    summary: '已按设计与测试用例生成可编译的 TypeScript 代码树，并通过类型检查。',
    artifacts: [
      artifact(
        'codebase',
        'codebase',
        '代码工程',
        [
          f.heading('代码工程', 1),
          f.paragraph(
            '按设计与测试用例生成的最小可运行工程，文件路径均为相对工程根的路径，可直接落盘并用 tsc 校验。',
          ),
          f.heading('1. 文件清单'),
          f.table(
            ['文件', '语言', '职责'],
            [
              ['package.json', 'json', '依赖与启动脚本'],
              ['src/types.ts', 'typescript', '领域类型'],
              ['src/taskService.ts', 'typescript', '核心业务逻辑'],
              ['src/index.ts', 'typescript', '入口，演示调用'],
            ],
          ),
          f.heading('2. 文件内容'),
          f.file('package.json', 'json', packageJson),
          f.file('src/types.ts', 'typescript', typesSource),
          f.file('src/taskService.ts', 'typescript', serviceSource),
          f.file('src/index.ts', 'typescript', indexSource),
          f.heading('3. 运行方式'),
          f.list(['安装依赖：npm install', '类型检查：npx tsc --noEmit', '运行：npx tsx src/index.ts']),
        ],
        frIds,
      ),
    ],
    diagrams: [],
    questions: [],
    assumptions: [
      {
        id: 'A-401',
        text: '入口文件按 Node ESM 方式组织，未引入第三方运行时依赖',
        impact: '若需接入框架或数据库，需在 package.json 补充依赖',
      },
    ],
    traceLinks: frIds.map((frId) => ({
      from: 'src/taskService.ts',
      to: frId,
      relation: 'implements' as const,
    })),
    changeRequests: [],
    selfCheck: [
      { id: 'C-401', label: '文件路径全部为相对路径', passed: true },
      { id: 'C-402', label: '有入口文件与依赖清单', passed: true },
      { id: 'C-403', label: 'typescript 严格模式可编译', passed: true },
      { id: 'C-404', label: '关键测试用例有对应实现落点', passed: frIds.length > 0 },
    ],
    sourceRefs: frIds,
  };
}

function buildDeployment(input: StageInput): StageOutput {
  const f = new BlockFactory('runbook');
  return {
    stage: 'deployment',
    summary: `已生成《${input.project.name}》的部署与运维手册初稿。`,
    artifacts: [
      artifact(
        'runbook',
        'runbook',
        '部署与运维手册',
        [
          f.heading('部署与运维手册', 1),
          f.heading('1. 环境要求'),
          f.table(
            ['组件', '要求', '说明'],
            [
              ['Node.js', '>= 22', '运行 API 服务'],
              ['数据库', 'SQLite / PostgreSQL', '课程演示可用 SQLite'],
              ['浏览器', 'Chrome / Edge 最近两个大版本', '前端访问'],
            ],
          ),
          f.heading('2. 部署步骤'),
          f.list([
            '拉取代码并安装依赖',
            '配置环境变量（数据库、模型 API Key）',
            '执行数据库迁移/初始化',
            '启动 API 服务并检查 /api/health',
            '启动前端并完成一次冒烟测试',
          ]),
          f.heading('3. 监控与告警'),
          f.list([
            '记录 API 错误率和平均响应时间',
            '记录模型调用失败次数和 token 消耗',
            '关键业务流程失败时输出结构化日志',
          ]),
          f.heading('4. 回滚方案'),
          f.list([
            '保留上一个可运行版本的构建产物',
            '数据库变更使用向前兼容的字段新增',
            '回滚后重跑核心回归测试用例',
          ]),
          f.heading('5. 部署拓扑'),
          f.diagram('deployment'),
        ],
        ['NFR-003'],
      ),
    ],
    diagrams: [
      {
        key: 'deployment',
        type: 'mermaid',
        title: '部署拓扑图',
        source: [
          'flowchart LR',
          '  B[浏览器] --> W[Web/静态资源]',
          '  B --> A[API 服务]',
          '  A --> DB[(数据库)]',
          '  A --> LLM[LLM API]',
        ].join('\n'),
        sourceRefs: ['NFR-003'],
      },
    ],
    questions: [],
    assumptions: [],
    traceLinks: [{ from: 'ENV-01', to: 'NFR-003', relation: 'depends_on' }],
    changeRequests: [],
    selfCheck: [
      { id: 'C-401', label: '环境要求明确', passed: true },
      { id: 'C-402', label: '部署步骤可执行', passed: true },
      { id: 'C-403', label: '有回滚和监控方案', passed: true },
    ],
    sourceRefs: ['NFR-003'],
  };
}

/**
 * 返修轮次：把评审意见逐条写进产物，模拟"按批评改稿"。
 * 这样 mock 模式下也能跑出 proposal → critique → revision → accept 的完整链路（ADR F1）。
 */
function attachReviewResponse(output: StageOutput, review: StageInput['review']): StageOutput {
  if (!review || review.issues.length === 0) return output;
  const [first, ...rest] = output.artifacts;
  if (!first) return output;

  const blocks: Block[] = [
    {
      id: `review-h-${review.round}`,
      type: 'heading',
      level: 2,
      text: `评审修订说明（第 ${review.round} 轮修订）`,
    },
    {
      id: `review-l-${review.round}`,
      type: 'list',
      items: review.issues.map(
        (issue) => `[${issue.severity}] ${issue.message} → 已处理：${issue.suggestion}`,
      ),
    },
  ];

  return {
    ...output,
    summary: `${output.summary}（已按评审意见修订 ${review.issues.length} 项）`,
    artifacts: [{ ...first, blocks: [...first.blocks, ...blocks] }, ...rest],
  };
}

const MATERIAL_KIND_LABELS: Record<string, string> = {
  diagram: '图表',
  image: '图片',
  document: '文档',
  code: '代码',
  data: '数据',
};

/**
 * 用户上传了阶段材料时，产物必须以材料为依据：
 * 在首个产物顶部声明"依据的上传材料"，其余内容标注为智能体补齐、待人工确认。
 */
function attachMaterials(output: StageOutput, materials: StageInput['materials']): StageOutput {
  if (!materials || materials.length === 0) return output;
  const [first, ...rest] = output.artifacts;
  if (!first) return output;

  const items = materials.map((material) => {
    const label = MATERIAL_KIND_LABELS[material.kind] ?? material.kind;
    const preview = material.text.replace(/\s+/g, ' ').trim().slice(0, 48);
    return `${material.filename}（${label}）${preview ? `：${preview}…` : ''}`;
  });

  const blocks: Block[] = [
    { id: 'material-h', type: 'heading', level: 2, text: '依据的上传材料' },
    { id: 'material-l', type: 'list', items },
    {
      id: 'material-p',
      type: 'paragraph',
      text: `本阶段共 ${materials.length} 份人工上传材料作为输入；材料未覆盖的部分由智能体补齐，需人工确认后批准。`,
    },
  ];

  return {
    ...output,
    summary: `${output.summary}（其中 ${materials.length} 份上传材料作为输入依据）`,
    artifacts: [{ ...first, blocks: [...blocks, ...first.blocks] }, ...rest],
    assumptions: [
      ...(output.assumptions ?? []),
      {
        id: 'A-MATERIAL',
        text: '上传材料之外的内容由智能体按阶段模板补齐',
        impact: '需人工核对是否与上传材料一致',
        source: materials.map((material) => material.filename).join('、'),
      },
    ],
  };
}

export class MockStageAgent implements StageAgent {
  async run(definition: StageDefinition, input: StageInput): Promise<AgentResult> {
    let output: StageOutput;
    switch (definition.key) {
      case 'initiation':
        output = buildInitiation(input);
        break;
      case 'requirements':
        output = buildRequirements(input);
        break;
      case 'design':
        output = buildDesign(input);
        break;
      case 'test':
        output = buildTest(input);
        break;
      case 'implementation':
        output = buildImplementation(input);
        break;
      case 'deployment':
        output = buildDeployment(input);
        break;
      default:
        throw new Error(`Unsupported stage: ${definition.key}`);
    }

    return {
      output: attachMaterials(attachReviewResponse(output, input.review), input.materials),
      model: 'mock',
      inputTokens: 0,
      outputTokens: 0,
    };
  }
}

export function createMockAgent(): StageAgent {
  return new MockStageAgent();
}
