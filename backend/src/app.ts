import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { loadConfig, type AppConfig, type LlmMode } from './config';
import { Database } from './db/database';
import { ProjectRepo, StageRepo } from './db/projectStageRepo';
import { ArtifactRepo } from './db/artifactRepo';
import {
  ChangeRepo,
  QuestionRepo,
  ReviewRepo,
  RunRepo,
  TraceRepo,
} from './db/workflowRepo';
import { AgentRunner } from './agents/agentRunner';
import {
  LlmSemanticReviewer,
  MockSemanticReviewer,
  type SemanticReviewer,
} from './agents/reviewerAgent';
import {
  LlmRequirementResponder,
  MockRequirementResponder,
  type RequirementResponder,
} from './agents/requirementResponder';
import { LlmArbitrator, MockArbitrator, type Arbitrator } from './agents/arbitrator';
import { DialogueRepo } from './db/dialogueRepo';
import { DialogueWindow } from './services/dialogueWindow';
import { ImpactAnalyzer } from './services/impactAnalyzer';
import { NegotiationService } from './services/negotiation';
import { ArbitrationService } from './services/arbitration';
import { Orchestrator } from './services/orchestrator';
import type { AppContext } from './context';
import { AppError } from './lib/errors';
import { projectRoutes } from './routes/projects';
import { stageRoutes } from './routes/stages';
import { artifactRoutes } from './routes/artifacts';
import { questionRoutes } from './routes/questions';
import { traceRoutes } from './routes/trace';
import { changeRoutes } from './routes/changes';
import { runRoutes } from './routes/runs';
import { dialogueRoutes } from './routes/dialogue';
import { negotiationRoutes } from './routes/negotiations';
import { arbitrationRoutes } from './routes/arbitration';

export interface BuildAppOptions {
  dbPath?: string;
  llmMode?: LlmMode;
  logger?: boolean | Record<string, unknown>;
}

export interface BuiltApp {
  app: FastifyInstance;
  ctx: AppContext;
  config: AppConfig;
}

function defaultLogger(config: AppConfig) {
  if (config.nodeEnv === 'test') return false;
  if (config.nodeEnv === 'production') return true;
  return {
    level: process.env.LOG_LEVEL ?? 'info',
    transport: {
      target: 'pino-pretty',
      options: {
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    },
  };
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = loadConfig({
    ...(options.dbPath ? { dbPath: options.dbPath } : {}),
    ...(options.llmMode ? { llmMode: options.llmMode } : {}),
  });

  const db = new Database(config.dbPath);
  const projects = new ProjectRepo(db);
  const stages = new StageRepo(db);
  const artifacts = new ArtifactRepo(db);
  const questions = new QuestionRepo(db);
  const traces = new TraceRepo(db);
  const runs = new RunRepo(db);
  const reviews = new ReviewRepo(db);
  const changes = new ChangeRepo(db);
  const dialogue = new DialogueRepo(db);
  const dialogueWindow = new DialogueWindow(dialogue);
  const agentRunner = new AgentRunner(config);
  const impactAnalyzer = new ImpactAnalyzer();
  const semanticReviewer: SemanticReviewer =
    config.llmMode === 'openai' && config.openai.apiKey
      ? new LlmSemanticReviewer(config)
      : new MockSemanticReviewer();
  const requirementResponder: RequirementResponder =
    config.llmMode === 'openai' && config.openai.apiKey
      ? new LlmRequirementResponder(config)
      : new MockRequirementResponder();
  const negotiation = new NegotiationService({
    db,
    stages,
    artifacts,
    changes,
    traces,
    dialogue,
    dialogueWindow,
    impactAnalyzer,
    responder: requirementResponder,
  });
  const arbitrator: Arbitrator =
    config.llmMode === 'openai' && config.openai.apiKey
      ? new LlmArbitrator(config)
      : new MockArbitrator();
  const arbitration = new ArbitrationService({ dialogue, arbitrator });

  const ctx: AppContext = {
    config,
    db,
    projects,
    stages,
    artifacts,
    questions,
    traces,
    runs,
    reviews,
    changes,
    dialogue,
    dialogueWindow,
    agentRunner,
    impactAnalyzer,
    semanticReviewer,
    requirementResponder,
    arbitrator,
    arbitration,
    negotiation,
    orchestrator: undefined as unknown as Orchestrator,
  };

  ctx.orchestrator = new Orchestrator({
    db,
    projects,
    stages,
    artifacts,
    questions,
    traces,
    runs,
    reviews,
    changes,
    agentRunner,
    impactAnalyzer,
    dialogue,
    dialogueWindow,
    semanticReviewer,
    negotiation,
    reviewMaxRounds: config.reviewMaxRounds,
  });

  const app = Fastify({
    logger: options.logger ?? defaultLogger(config),
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      request.log.warn({ code: error.code }, error.message);
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      });
    }

    const fastifyError = error as Error & { validation?: unknown };
    if (fastifyError.validation) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: '请求参数不合法',
          details: fastifyError.validation,
        },
      });
    }

    request.log.error(fastifyError);
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: '服务内部错误',
      },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: {
        code: 'NOT_FOUND',
        message: `接口不存在：${request.method} ${request.url}`,
      },
    });
  });

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      mode: ctx.agentRunner.mode,
      time: new Date().toISOString(),
    };
  });

  app.get('/', async () => {
    return {
      name: 'se-agent-backend',
      version: '0.1.0',
      health: '/api/health',
      hint: '先 POST /api/projects 创建项目，再按阶段 run / approve。',
    };
  });

  await projectRoutes(app, ctx);
  await stageRoutes(app, ctx);
  await artifactRoutes(app, ctx);
  await questionRoutes(app, ctx);
  await traceRoutes(app, ctx);
  await changeRoutes(app, ctx);
  await runRoutes(app, ctx);
  await dialogueRoutes(app, ctx);
  await negotiationRoutes(app, ctx);
  await arbitrationRoutes(app, ctx);

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, ctx, config };
}
