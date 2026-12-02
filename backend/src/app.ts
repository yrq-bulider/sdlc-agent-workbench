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
import { RoleModelRouter } from './agents/modelRouter';
import { LlmCompressor } from './agents/compressorAgent';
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
import { MaterialRepo } from './db/materialRepo';
import { SettingsRepo } from './db/settingsRepo';
import type { ModelSettings } from './domain/modelSettings';
import { settingsFromConfig } from './domain/modelSettings';
import { DeterministicCompressor, DialogueWindow, type Compressor } from './services/dialogueWindow';
import { ImpactAnalyzer } from './services/impactAnalyzer';
import { NegotiationService } from './services/negotiation';
import { ArbitrationService } from './services/arbitration';
import { AnchoringService } from './services/anchoring';
import { AutopilotService } from './services/autopilot';
import { AutopilotRepo, InterventionRepo } from './db/autopilotRepo';
import { CodegenService } from './services/codegen';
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
import { modelRoutes } from './routes/models';
import { anchoringRoutes } from './routes/anchoring';
import { autopilotRoutes } from './routes/autopilot';
import { interventionRoutes } from './routes/interventions';
import { codegenRoutes } from './routes/codegen';
import { materialRoutes } from './routes/materials';
import { settingsRoutes } from './routes/settings';

export interface BuildAppOptions {
  dbPath?: string;
  llmMode?: LlmMode;
  logger?: boolean | Record<string, unknown>;
  /** 代码落盘根目录；测试传临时目录，避免污染仓库 */
  codegenRoot?: string;
  /** 阶段材料落盘根目录；测试传临时目录，避免污染仓库 */
  uploadsRoot?: string;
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
  const materials = new MaterialRepo(
    db,
    options.uploadsRoot ? { rootDir: options.uploadsRoot } : {},
  );
  const modelRouter = new RoleModelRouter(config);
  const settingsRepo = new SettingsRepo(db);
  // 界面保存过的设置优先于环境变量；读不出来就回落 env，保证服务起得来
  const storedSettings = settingsRepo.get<ModelSettings>('models');
  if (storedSettings) {
    try {
      modelRouter.applySettings(storedSettings);
    } catch (error) {
      console.warn('[model-router] 已保存的模型设置无效，回退到环境变量配置：', error);
    }
  }

  // 两套实现都备好，每次调用按"当前是否可用"选择，界面改完无需重启
  const llmReviewer = new LlmSemanticReviewer(modelRouter);
  const mockReviewer = new MockSemanticReviewer();
  const semanticReviewer: SemanticReviewer = {
    get name() {
      return (modelRouter.live ? llmReviewer : mockReviewer).name;
    },
    review: (request) =>
      modelRouter.live ? llmReviewer.review(request) : mockReviewer.review(request),
  };

  const llmResponder = new LlmRequirementResponder(modelRouter);
  const mockResponder = new MockRequirementResponder();
  const requirementResponder: RequirementResponder = {
    get name() {
      return (modelRouter.live ? llmResponder : mockResponder).name;
    },
    respond: (request) =>
      modelRouter.live ? llmResponder.respond(request) : mockResponder.respond(request),
  };

  const llmArbitrator = new LlmArbitrator(modelRouter);
  const mockArbitrator = new MockArbitrator();
  const arbitrator: Arbitrator = {
    get name() {
      return (modelRouter.live ? llmArbitrator : mockArbitrator).name;
    },
    arbitrate: (request) =>
      modelRouter.live ? llmArbitrator.arbitrate(request) : mockArbitrator.arbitrate(request),
  };

  const llmCompressor = new LlmCompressor(modelRouter);
  const deterministicCompressor = new DeterministicCompressor();
  const compressor: Compressor = {
    get name() {
      return (modelRouter.live ? llmCompressor : deterministicCompressor).name;
    },
    compress: (input) =>
      modelRouter.live ? llmCompressor.compress(input) : deterministicCompressor.compress(input),
  };

  const dialogueWindow = new DialogueWindow(dialogue, compressor);
  const agentRunner = new AgentRunner(config, modelRouter);
  const impactAnalyzer = new ImpactAnalyzer();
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
  const arbitration = new ArbitrationService({ dialogue, arbitrator });
  const anchoring = new AnchoringService({ projects, stages, artifacts });
  const jobs = new AutopilotRepo(db);
  const interventions = new InterventionRepo(db);
  const codegen = new CodegenService(
    options.codegenRoot ? { rootDir: options.codegenRoot } : {},
  );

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
    materials,
    settings: settingsRepo,
    dialogueWindow,
    agentRunner,
    modelRouter,
    impactAnalyzer,
    semanticReviewer,
    requirementResponder,
    arbitrator,
    arbitration,
    negotiation,
    anchoring,
    jobs,
    interventions,
    codegen,
    autopilot: undefined as unknown as AutopilotService,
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
    materials,
    semanticReviewer,
    negotiation,
    interventions,
    codegen,
    reviewMaxRounds: config.reviewMaxRounds,
  });

  ctx.autopilot = new AutopilotService({
    projects,
    stages,
    questions,
    jobs,
    interventions,
    anchoring,
    orchestrator: ctx.orchestrator,
  });

  const app = Fastify({
    logger: options.logger ?? defaultLogger(config),
    bodyLimit: 8 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
  });

  // 模型路由风险在启动时就说清楚，避免演示时才发现评审与生成同模型（ADR B4）
  for (const warning of modelRouter.warnings()) {
    app.log.warn(`[model-router] ${warning}`);
  }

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

    const fastifyError = error as Error & { validation?: unknown; code?: string };
    if (fastifyError.validation) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: '请求参数不合法',
          details: fastifyError.validation,
        },
      });
    }
    // 声明了 application/json 但没带 body：属于客户端请求错误，不该报 500
    if (fastifyError.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: '请求体为空，请发送 {} 或具体字段' },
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
    const routing = modelRouter.describe();
    return {
      status: 'ok',
      mode: ctx.agentRunner.mode,
      models: {
        generate: routing.roles.find((role) => role.role === 'generate')?.model ?? null,
        review: routing.roles.find((role) => role.role === 'review')?.model ?? null,
        arbitrate: routing.roles.find((role) => role.role === 'arbitrate')?.model ?? null,
      },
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
  await modelRoutes(app, ctx);
  await anchoringRoutes(app, ctx);
  await autopilotRoutes(app, ctx);
  await interventionRoutes(app, ctx);
  await codegenRoutes(app, ctx);
  await materialRoutes(app, ctx);
  await settingsRoutes(app, ctx);

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, ctx, config };
}
