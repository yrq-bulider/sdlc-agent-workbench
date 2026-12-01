import type { StageOutput } from '../domain/schemas';
import type { StageDefinition } from '../domain/stages';
import type { StageInput } from '../domain/types';

export interface AgentResult {
  output: StageOutput;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface StageAgent {
  run(definition: StageDefinition, input: StageInput): Promise<AgentResult>;
}
