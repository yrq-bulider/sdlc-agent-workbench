import type { AppConfig } from '../config';
import type { StageOutput } from '../domain/schemas';
import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';
import { StageOutputSchema } from '../domain/schemas';
import type { AgentResult, StageAgent } from './types';
import { createMockAgent } from './mockAgent';
import { LlmStageAgent } from './llmAgent';
import { RoleModelRouter, type ModelRouter } from './modelRouter';

export class AgentRunner implements StageAgent {
  private readonly delegate: StageAgent;
  readonly mode: 'mock' | 'openai';

  constructor(config: AppConfig, router?: ModelRouter) {
    if (config.llmMode === 'openai' && config.openai.apiKey) {
      this.delegate = new LlmStageAgent(router ?? new RoleModelRouter(config));
      this.mode = 'openai';
    } else {
      if (config.llmMode === 'openai' && !config.openai.apiKey) {
        console.warn(
          '[agent] LLM_MODE=openai 但没有 OPENAI_API_KEY，自动降级为 mock 模式。',
        );
      }
      this.delegate = createMockAgent();
      this.mode = 'mock';
    }
  }

  async run(definition: StageDefinition, input: StageInput): Promise<AgentResult> {
    const result = await this.delegate.run(definition, input);
    const output: StageOutput = StageOutputSchema.parse(result.output);
    return { ...result, output };
  }
}
