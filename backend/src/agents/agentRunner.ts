import { ZodError } from 'zod';
import type { AppConfig } from '../config';
import type { StageOutput } from '../domain/schemas';
import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';
import { StageOutputSchema } from '../domain/schemas';
import type { AgentResult, StageAgent } from './types';
import { createMockAgent } from './mockAgent';
import { LlmStageAgent } from './llmAgent';
import { RoleModelRouter, type ModelRouter } from './modelRouter';
import { AppError } from '../lib/errors';

/**
 * 生成侧入口。
 *
 * 早期版本在构造时就决定用 mock 还是 LLM，导致界面上填完 Key 必须重启才生效。
 * 现在两种实现都备好，每次 run 时按路由"当前是否可用"选择，
 * 因此界面上切换模式 / 填 Key 之后立刻就能跑。
 */
export class AgentRunner implements StageAgent {
  private readonly llm: LlmStageAgent;
  private readonly mock: StageAgent;
  private readonly router: ModelRouter;

  constructor(config: AppConfig, router?: ModelRouter) {
    this.router = router ?? new RoleModelRouter(config);
    this.llm = new LlmStageAgent(this.router);
    this.mock = createMockAgent();
  }

  get mode(): 'mock' | 'openai' {
    return this.router.live ? 'openai' : 'mock';
  }

  async run(definition: StageDefinition, input: StageInput): Promise<AgentResult> {
    const delegate: StageAgent = this.router.live ? this.llm : this.mock;
    const result = await delegate.run(definition, input);
    try {
      const output: StageOutput = StageOutputSchema.parse(result.output);
      return { ...result, output };
    } catch (error) {
      if (!(error instanceof ZodError)) throw error;
      // 直接抛 ZodError 会变成 500「服务内部错误」，用户看不出该做什么。
      // 这是模型输出的问题（漏字段 / 类型不对），归为 502 并给出去重后的路径。
      const fields = [...new Set(error.issues.map((issue) => issue.path.join('.')))].slice(0, 8);
      throw new AppError(
        502,
        'LLM_INVALID_OUTPUT',
        `模型返回的产物结构不符合契约（${fieldsHint(fields)}），请重试；若持续失败，建议给该角色换更强的模型`,
        { fields, issueCount: error.issues.length },
      );
    }
  }
}

function fieldsHint(fields: string[]): string {
  return fields.length === 0 ? '顶层结构不合法' : fields.join('、');
}
