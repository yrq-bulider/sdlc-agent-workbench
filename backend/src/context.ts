import type { AppConfig } from './config';
import type { Database } from './db/database';
import type { ArtifactRepo } from './db/artifactRepo';
import type { ProjectRepo, StageRepo } from './db/projectStageRepo';
import type {
  ChangeRepo,
  QuestionRepo,
  ReviewRepo,
  RunRepo,
  TraceRepo,
} from './db/workflowRepo';
import type { AgentRunner } from './agents/agentRunner';
import type { ModelRouter } from './agents/modelRouter';
import type { SemanticReviewer } from './agents/reviewerAgent';
import type { RequirementResponder } from './agents/requirementResponder';
import type { Arbitrator } from './agents/arbitrator';
import type { DialogueRepo } from './db/dialogueRepo';
import type { MaterialRepo } from './db/materialRepo';
import type { SettingsRepo } from './db/settingsRepo';
import type { DialogueWindow } from './services/dialogueWindow';
import type { NegotiationService } from './services/negotiation';
import type { ArbitrationService } from './services/arbitration';
import type { AnchoringService } from './services/anchoring';
import type { AutopilotService } from './services/autopilot';
import type { CodegenService } from './services/codegen';
import type { AutopilotRepo, InterventionRepo } from './db/autopilotRepo';
import type { Orchestrator } from './services/orchestrator';
import type { ImpactAnalyzer } from './services/impactAnalyzer';

export interface AppContext {
  config: AppConfig;
  db: Database;
  projects: ProjectRepo;
  stages: StageRepo;
  artifacts: ArtifactRepo;
  questions: QuestionRepo;
  traces: TraceRepo;
  runs: RunRepo;
  reviews: ReviewRepo;
  changes: ChangeRepo;
  dialogue: DialogueRepo;
  materials: MaterialRepo;
  settings: SettingsRepo;
  dialogueWindow: DialogueWindow;
  agentRunner: AgentRunner;
  modelRouter: ModelRouter;
  impactAnalyzer: ImpactAnalyzer;
  semanticReviewer: SemanticReviewer;
  requirementResponder: RequirementResponder;
  arbitrator: Arbitrator;
  arbitration: ArbitrationService;
  negotiation: NegotiationService;
  anchoring: AnchoringService;
  jobs: AutopilotRepo;
  interventions: InterventionRepo;
  autopilot: AutopilotService;
  codegen: CodegenService;
  orchestrator: Orchestrator;
}
