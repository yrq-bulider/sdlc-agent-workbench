import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';

let built: BuiltApp;
const servers: http.Server[] = [];

beforeEach(async () => {
  built = await buildApp({ dbPath: ':memory:', llmMode: 'mock', logger: false });
});

afterEach(async () => {
  await built.app.close();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** 五个角色的完整分配，缺一个都会被校验拦住 */
function roles(providerId: string, model: string) {
  return {
    generate: { providerId, model, temperature: 0.3, maxTokens: 8000 },
    review: { providerId, model: `${model}-review`, temperature: 0.1, maxTokens: 2000 },
    arbitrate: { providerId, model: `${model}-pro`, temperature: 0.1, maxTokens: 16000 },
    negotiate: { providerId, model, temperature: 0.2, maxTokens: 2000 },
    compress: { providerId, model, temperature: 0.2, maxTokens: 600 },
  };
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'openai',
    providers: [
      { id: 'p-deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-1234' },
      { id: 'p-glm', name: 'GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4' },
    ],
    defaultProviderId: 'p-deepseek',
    roles: roles('p-deepseek', 'deepseek-flash'),
    stageOverrides: {},
    ...overrides,
  };
}

async function put(body: unknown) {
  return built.app.inject({ method: 'PUT', url: '/api/settings/models', payload: body });
}

describe('模型设置（F13）', () => {
  it('默认状态下把环境变量翻译成等价设置，且不回传明文 Key', async () => {
    const response = await built.app.inject({ method: 'GET', url: '/api/settings/models' });
    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.source).toBe('env');
    expect(body.settings.providers.length).toBeGreaterThan(0);
    // env 里没有 Key，因此是未配置状态
    expect(body.settings.providers[0].keySet).toBe(false);
    expect(body.settings.providers[0].apiKey).toBeUndefined();
    expect(body.presets.map((preset: { id: string }) => preset.id)).toContain('deepseek');
    expect(body.live).toBe(false);
  });

  it('保存后立即生效：角色与阶段覆盖都能通过 /api/models 看到，Key 只回传掩码', async () => {
    const saved = await put(
      payload({ stageOverrides: { design: { model: 'deepseek-v4-pro' } } }),
    );
    expect(saved.statusCode).toBe(200);

    // 明文 Key 绝不能出现在响应里
    expect(saved.body).not.toContain('sk-secret-1234');
    const provider = saved
      .json()
      .settings.providers.find((item: { id: string }) => item.id === 'p-deepseek');
    expect(provider.keySet).toBe(true);
    expect(provider.keyMask).toBe('sk-s…1234');

    // 热更新：/api/models 已经是新模型
    const models = await built.app.inject({ method: 'GET', url: '/api/models' });
    const described = models.json();
    expect(described.mode).toBe('openai');
    expect(described.roles.find((role: { role: string }) => role.role === 'generate').model).toBe(
      'deepseek-flash',
    );
    expect(described.roles.find((role: { role: string }) => role.role === 'review').model).toBe(
      'deepseek-flash-review',
    );
    expect(described.stageOverrides).toEqual([
      expect.objectContaining({ stage: 'design', model: 'deepseek-v4-pro' }),
    ]);
    // 生成与评审不同模型，不应再有自洽性告警
    expect(described.warnings).toEqual([]);
  });

  it('保存后 /api/health 的 mode 切到 openai，说明不用重启就生效', async () => {
    await put(payload());
    const health = await built.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json().mode).toBe('openai');
    expect(health.json().models.generate).toBe('deepseek-flash');
  });

  it('再次保存时未提交 apiKey 的供应商会保留原 Key', async () => {
    await put(payload());
    // 第二次保存：p-deepseek 不带 apiKey 字段，p-glm 带上新 Key
    const second = await put(
      payload({
        providers: [
          { id: 'p-deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1' },
          {
            id: 'p-glm',
            name: 'GLM',
            baseURL: 'https://open.bigmodel.cn/api/paas/v4',
            apiKey: 'glm-key-9999',
          },
        ],
        roles: roles('p-glm', 'glm-5.3'),
      }),
    );
    expect(second.statusCode).toBe(200);
    const providers = second.json().settings.providers;
    expect(providers.find((item: { id: string }) => item.id === 'p-deepseek').keySet).toBe(true);
    expect(providers.find((item: { id: string }) => item.id === 'p-glm').keySet).toBe(true);
  });

  it('可以清空 Key：显式传空串即视为未配置', async () => {
    await put(payload());
    const cleared = await put(
      payload({
        providers: [
          { id: 'p-deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: '' },
          { id: 'p-glm', name: 'GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4' },
        ],
      }),
    );
    const provider = cleared
      .json()
      .settings.providers.find((item: { id: string }) => item.id === 'p-deepseek');
    expect(provider.keySet).toBe(false);
  });

  it('引用不存在的供应商返回 400，且不会污染已生效配置', async () => {
    await put(payload());
    const bad = await put(
      payload({ roles: roles('p-不存在', 'deepseek-flash') }),
    );
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('PROVIDER_NOT_FOUND');

    // 之前的配置仍然生效
    const models = await built.app.inject({ method: 'GET', url: '/api/models' });
    expect(models.json().mode).toBe('openai');
  });

  it('缺少角色分配或参数越界返回 400', async () => {
    const missing = await put(payload({ roles: { generate: roles('p-deepseek', 'x').generate } }));
    expect(missing.statusCode).toBe(400);

    const badTemperature = await put(
      payload({
        roles: {
          ...roles('p-deepseek', 'deepseek-flash'),
          review: { providerId: 'p-deepseek', model: 'x', temperature: 9, maxTokens: 100 },
        },
      }),
    );
    expect(badTemperature.statusCode).toBe(400);
  });

  it('重置会退回环境变量配置并删除已保存的设置', async () => {
    const saved = await put(payload());
    expect(saved.statusCode).toBe(200);

    const reset = await built.app.inject({ method: 'DELETE', url: '/api/settings/models' });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().source).toBe('env');
    expect(reset.json().settings.mode).toBe('mock');

    const models = await built.app.inject({ method: 'GET', url: '/api/models' });
    expect(models.json().mode).toBe('mock');
  });

  it('连通性测试能连上真实接口并回显延迟，Key 错误时给出可读原因', async () => {
    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      if (!auth.includes('good-key')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'auth' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: 0,
          model: 'stub-model',
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 },
        }),
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseURL = `http://127.0.0.1:${port}/v1`;

    const ok = await built.app.inject({
      method: 'POST',
      url: '/api/settings/models/test',
      payload: { baseURL, apiKey: 'good-key', model: 'stub-model' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().ok).toBe(true);
    expect(ok.json().reply).toBe('OK');
    expect(ok.json().usage.inputTokens).toBe(7);

    const bad = await built.app.inject({
      method: 'POST',
      url: '/api/settings/models/test',
      payload: { baseURL, apiKey: 'bad-key', model: 'stub-model' },
    });
    expect(bad.statusCode).toBe(200);
    expect(bad.json().ok).toBe(false);
    expect(bad.json().status).toBe(401);
    expect(bad.json().message).toContain('Incorrect API key');
  });

  it('连通性测试缺 Key 时直接 400，不去打网络', async () => {
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/settings/models/test',
      payload: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('API_KEY_REQUIRED');
  });
});
