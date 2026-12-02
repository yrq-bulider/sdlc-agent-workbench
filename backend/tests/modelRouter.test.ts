import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type OpenAI from 'openai';
import { loadConfig } from '../src/config';
import { RoleModelRouter, providerOf } from '../src/agents/modelRouter';
import { LlmCompressor } from '../src/agents/compressorAgent';
import { AppError } from '../src/lib/errors';
import { buildApp } from '../src/app';
import type { AgentMessage } from '../src/domain/dialogue';
import type { ModelRouter, ModelTarget } from '../src/agents/modelRouter';

/**
 * 环境变量在进程内是共享状态，测试必须严格隔离，
 * 否则「按角色覆盖」的用例会污染别的用例（尤其 CI 并行）。
 */
let snapshot: Record<string, string> = {};

beforeEach(() => {
  snapshot = {};
  for (const key of Object.keys(process.env)) {
    if (/^(OPENAI_|LLM_)/.test(key)) {
      snapshot[key] = process.env[key] as string;
      delete process.env[key];
    }
  }
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(OPENAI_|LLM_)/.test(key)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(snapshot)) {
    process.env[key] = value;
  }
  snapshot = {};
});

function router(): RoleModelRouter {
  return new RoleModelRouter(loadConfig({ llmMode: 'openai' }));
}

function roleOf(instance: RoleModelRouter, role: 'generate' | 'review' | 'arbitrate') {
  return instance.describe().roles.find((item) => item.role === role)!;
}

describe('RoleModelRouter（F6）', () => {
  it('没有按角色配置时，所有角色回落到全局默认模型', () => {
    process.env.OPENAI_API_KEY = 'sk-default-key';
    process.env.OPENAI_MODEL = 'deepseek-chat';

    const instance = router();
    const described = instance.describe();

    expect(described.mode).toBe('openai');
    expect(described.roles).toHaveLength(5);
    expect(described.roles.every((role) => role.model === 'deepseek-chat')).toBe(true);
    expect(described.roles.every((role) => role.provider === 'deepseek')).toBe(true);
    expect(described.roles.every((role) => role.configured)).toBe(true);
  });

  it('按角色覆盖模型，并保留各自的温度与输出上限', () => {
    process.env.OPENAI_API_KEY = 'sk-default-key';
    process.env.OPENAI_MODEL = 'deepseek-chat';
    process.env.LLM_MODEL_REVIEW = 'deepseek-reasoner';
    process.env.LLM_MODEL_ARBITRATE = 'qwen-max';
    process.env.LLM_TEMPERATURE_COMPRESS = '0.5';

    const instance = router();
    expect(roleOf(instance, 'generate').model).toBe('deepseek-chat');
    expect(roleOf(instance, 'review').model).toBe('deepseek-reasoner');
    expect(roleOf(instance, 'arbitrate').model).toBe('qwen-max');

    const target = instance.resolve('review');
    expect(target.temperature).toBe(0.1);
    expect(target.maxTokens).toBe(2000);
    expect(instance.resolve('compress').temperature).toBe(0.5);
    expect(instance.resolve('compress').maxTokens).toBe(600);
  });

  it('兼容旧变量：OPENAI_REVIEW_MODEL 仍生效，但 LLM_MODEL_REVIEW 优先', () => {
    process.env.OPENAI_API_KEY = 'sk-default-key';
    process.env.OPENAI_REVIEW_MODEL = 'legacy-review';
    expect(roleOf(router(), 'review').model).toBe('legacy-review');

    process.env.LLM_MODEL_REVIEW = 'new-review';
    expect(roleOf(router(), 'review').model).toBe('new-review');
  });

  it('生成模型支持按阶段覆盖，其他阶段不受影响', () => {
    process.env.OPENAI_API_KEY = 'sk-default-key';
    process.env.OPENAI_MODEL = 'deepseek-chat';
    process.env.LLM_STAGE_MODEL_DESIGN = 'deepseek-reasoner';

    const instance = router();
    const design = instance.resolve('generate', { stageKey: 'design' });
    const requirements = instance.resolve('generate', { stageKey: 'requirements' });

    expect(design.model).toBe('deepseek-reasoner');
    expect(design.source).toBe('stage-override');
    expect(requirements.model).toBe('deepseek-chat');
    expect(requirements.source).toBe('role');
    expect(instance.describe().stageOverrides).toEqual([
      { stage: 'design', model: 'deepseek-reasoner', provider: 'deepseek' },
    ]);

    // 阶段覆盖撞上评审模型时同样要告警：设计由 A 生成、又由 A 评审
    process.env.LLM_MODEL_REVIEW = 'deepseek-reasoner';
    expect(router().warnings().some((warning) => warning.includes('阶段 design'))).toBe(true);
  });

  it('按角色配置不同供应商时，使用不同的客户端与供应商标签', () => {
    process.env.OPENAI_API_KEY = 'sk-deepseek-key';
    process.env.OPENAI_MODEL = 'deepseek-chat';
    process.env.LLM_BASE_URL_REVIEW = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    process.env.LLM_API_KEY_REVIEW = 'sk-qwen-key';
    process.env.LLM_MODEL_REVIEW = 'qwen-plus';

    const instance = router();
    const review = instance.resolve('review');
    const generate = instance.resolve('generate');

    expect(review.provider).toBe('qwen');
    expect(generate.provider).toBe('deepseek');
    expect(review.client).not.toBe(generate.client);
    // 同一角色重复解析复用同一个客户端实例
    expect(instance.resolve('review').client).toBe(review.client);
  });

  it('角色缺少 Key 时解析阶段就报 503，而不是等到调用模型', () => {
    // 只给评审配了专用 Key，其余角色没有可回落的全局 Key
    process.env.LLM_API_KEY_REVIEW = 'sk-only-review';
    process.env.LLM_BASE_URL_REVIEW = 'https://api.moonshot.cn/v1';

    const instance = router();
    let error: unknown;
    try {
      instance.resolve('generate');
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(503);
    expect((error as AppError).code).toBe('LLM_NOT_CONFIGURED');
    expect(instance.describe().warnings.some((warning) => warning.includes('generate'))).toBe(
      true,
    );
    // 配了 Key 的角色照常可用
    expect(instance.resolve('review').provider).toBe('moonshot');
  });

  it('评审与生成同模型时给出自洽性偏差告警', () => {
    process.env.OPENAI_API_KEY = 'sk-default-key';
    process.env.OPENAI_MODEL = 'deepseek-chat';
    const same = router().warnings();
    expect(same.some((warning) => warning.includes('自洽性偏差'))).toBe(true);

    process.env.LLM_MODEL_REVIEW = 'deepseek-reasoner';
    process.env.LLM_MODEL_ARBITRATE = 'qwen-max';
    expect(router().warnings().some((warning) => warning.includes('自洽性偏差'))).toBe(false);
  });

  it('providerOf 能识别常见兼容服务', () => {
    expect(providerOf('https://api.deepseek.com/v1')).toBe('deepseek');
    expect(providerOf('https://api.openai.com/v1')).toBe('openai');
    expect(providerOf('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe('qwen');
    expect(providerOf('http://localhost:11434/v1')).toBe('local');
    expect(providerOf('不是URL')).toBe('unknown');
  });
});

function fakeRouter(create: (request: unknown) => Promise<unknown>): ModelRouter {
  const client = { chat: { completions: { create } } } as unknown as OpenAI;
  const target: ModelTarget = {
    role: 'compress',
    model: 'cheap-model',
    temperature: 0.2,
    maxTokens: 600,
    provider: 'fake',
    baseURL: 'https://fake.local/v1',
    apiKey: 'sk-fake',
    client,
    source: 'role',
  };
  return {
    mode: 'openai',
    resolve: () => target,
    describe: () => ({ mode: 'openai', roles: [], stageOverrides: [], warnings: [] }),
  };
}

function message(content: string, seq: number): AgentMessage {
  return {
    id: `m-${seq}`,
    projectId: 'p1',
    threadId: 't1',
    stageKey: 'design',
    runId: null,
    seq,
    from: 'reviewer',
    to: 'design',
    kind: 'critique',
    round: 1,
    content,
    payload: {},
    tokenEstimate: 0,
    inWindow: true,
    createdAt: new Date().toISOString(),
  };
}

describe('LlmCompressor（F2 遗留项）', () => {
  it('走 compress 角色模型，并把结果裁到 200 字以内', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const compressor = new LlmCompressor(
      fakeRouter(async (request) => {
        requests.push(request as Record<string, unknown>);
        return { choices: [{ message: { content: '甲'.repeat(500) } }] };
      }),
    );

    const summary = await compressor.compress({
      previousSummary: '前情提要',
      messages: [message('设计缺少 FR-001 的落点', 1), message('已补充接口', 2)],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.model).toBe('cheap-model');
    expect(summary.length).toBeLessThanOrEqual(200);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('模型故障时退回确定性压缩，不抛出（不能因为省 token 丢上下文）', async () => {
    const compressor = new LlmCompressor(
      fakeRouter(async () => {
        throw new Error('429 rate limited');
      }),
    );

    const summary = await compressor.compress({
      previousSummary: '',
      messages: [message('设计缺少 FR-001 的落点', 1)],
    });

    expect(summary).toContain('设计缺少 FR-001 的落点');
  });
});

describe('GET /api/models', () => {
  it('返回角色路由且不泄露 API Key', async () => {
    process.env.OPENAI_API_KEY = 'sk-should-not-leak';
    const built = await buildApp({ dbPath: ':memory:', llmMode: 'mock', logger: false });

    const response = await built.app.inject({ method: 'GET', url: '/api/models' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.mode).toBe('mock');
    expect(body.roles).toHaveLength(5);
    expect(body.roles.map((role: { role: string }) => role.role)).toEqual([
      'generate',
      'review',
      'arbitrate',
      'negotiate',
      'compress',
    ]);
    expect(response.body).not.toContain('sk-should-not-leak');

    const single = await built.app.inject({ method: 'GET', url: '/api/models/review' });
    expect(single.statusCode).toBe(200);
    expect(single.json().role).toBe('review');

    const unknown = await built.app.inject({ method: 'GET', url: '/api/models/unknown' });
    expect(unknown.statusCode).toBe(404);

    await built.app.close();
  });
});
