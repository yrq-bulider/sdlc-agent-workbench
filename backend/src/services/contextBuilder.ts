import type {
  ArtifactDetail,
  Project,
  Question,
  StageInput,
  StageInputInference,
} from '../domain/types';
import type { StageDefinition } from '../domain/stages';

export interface BuildStageInputOptions {
  project: Project;
  definition: StageDefinition;
  upstreamArtifacts: ArtifactDetail[];
  answeredQuestions: Question[];
  instruction?: string;
  changeRequest?: { id: string; description: string };
  inference?: StageInputInference;
  /** 用户上传的阶段材料，作为本阶段生成依据 */
  materials?: Array<{ filename: string; kind: string; text: string }>;
}

export function buildStageInput(options: BuildStageInputOptions): StageInput {
  const { project, definition, upstreamArtifacts, answeredQuestions } = options;

  return {
    project: {
      id: project.id,
      name: project.name,
      oneLiner: project.oneLiner,
      goals: project.goals,
      constraints: project.constraints,
      glossary: project.glossary,
    },
    upstream: upstreamArtifacts
      .filter((artifact) => artifact.currentVersion)
      .map((artifact) => ({
        stageKey: artifact.stageKey,
        artifactKey: artifact.key,
        title: artifact.title,
        version: artifact.currentVersion?.version ?? 0,
        markdown: artifact.currentVersion?.markdown ?? '',
      })),
    human: {
      ...(options.instruction ? { instruction: options.instruction } : {}),
      answers: answeredQuestions.map((question) => ({
        questionId: question.id,
        code: question.code,
        text: question.text,
        answer: question.answer ?? '',
      })),
    },
    stage: {
      key: definition.key,
      title: definition.title,
      requiredSlots: definition.requiredSlots,
      qualityChecks: definition.qualityChecks,
      template: `${definition.title}：围绕 ${definition.requiredSlots.join('、')} 展开；必须满足：${definition.qualityChecks.join('；')}。`,
    },
    ...(options.changeRequest ? { changeRequest: options.changeRequest } : {}),
    ...(options.inference ? { inference: options.inference } : {}),
    ...(options.materials && options.materials.length > 0 ? { materials: options.materials } : {}),
  };
}
