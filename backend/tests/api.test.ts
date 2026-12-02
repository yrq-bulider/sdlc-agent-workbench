import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app';

let built: BuiltApp;

beforeEach(async () => {
  built = await buildApp({
    dbPath: ':memory:',
    llmMode: 'mock',
    logger: false,
  });
});

afterEach(async () => {
  await built.app.close();
});

const projectPayload = {
  name: '校园二手交易平台',
  oneLiner: '面向本校学生的二手商品发布、搜索、下单和模拟支付平台。',
  goals: ['完成商品发布到下单的核心闭环', '支持管理员审核'],
  constraints: { tech: 'Next.js + SQLite', team: '3 人', period: '3 周' },
  glossary: { 商品: '学生发布的二手物品', 订单: '购买记录' },
};

async function createProject() {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: projectPayload,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

async function runStage(projectId: string, stage: string) {
  return built.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/stages/${stage}/run`,
    payload: {},
  });
}

async function approveStage(projectId: string, stage: string) {
  return built.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/stages/${stage}/approve`,
    payload: {},
  });
}

describe('health and project lifecycle', () => {
  it('returns health and creates six stages', async () => {
    const health = await built.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');
    expect(health.json().mode).toBe('mock');

    const detail = await createProject();
    expect(detail.project.name).toBe(projectPayload.name);
    expect(detail.stages).toHaveLength(6);
    expect(detail.stages.map((stage: { key: string }) => stage.key)).toEqual([
      'initiation',
      'requirements',
      'design',
      'test',
      'implementation',
      'deployment',
    ]);
    expect(detail.progress.percent).toBe(0);
  });

  it('rejects a downstream stage before upstream approval', async () => {
    const detail = await createProject();
    const response = await runStage(detail.project.id, 'requirements');
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('UPSTREAM_NOT_APPROVED');
  });
});

describe('full stage flow', () => {
  it('runs initiation, requirements, design with a blocking question, then test', async () => {
    const detail = await createProject();
    const projectId = detail.project.id;

    const initiation = await runStage(projectId, 'initiation');
    expect(initiation.statusCode).toBe(200);
    expect(initiation.json().stage.status).toBe('awaiting_approval');
    expect(initiation.json().artifacts[0].currentVersion.markdown).toContain('可行性分析报告');

    const initiationApproval = await approveStage(projectId, 'initiation');
    expect(initiationApproval.statusCode).toBe(200);
    expect(initiationApproval.json().stage.status).toBe('approved');

    const requirements = await runStage(projectId, 'requirements');
    expect(requirements.statusCode).toBe(200);
    expect(requirements.json().stage.status).toBe('awaiting_approval');
    expect(requirements.json().artifacts[0].currentVersion.markdown).toContain('FR-001');
    expect(requirements.json().questions).toHaveLength(1);
    expect(requirements.json().questions[0].blocking).toBe(false);

    const requirementsApproval = await approveStage(projectId, 'requirements');
    expect(requirementsApproval.statusCode).toBe(200);

    const firstDesign = await runStage(projectId, 'design');
    expect(firstDesign.statusCode).toBe(200);
    const designBody = firstDesign.json();
    expect(designBody.stage.status).toBe('awaiting_answers');
    const blockingQuestion = designBody.questions.find(
      (question: { blocking: boolean }) => question.blocking,
    );
    expect(blockingQuestion).toBeTruthy();

    const blockedApproval = await approveStage(projectId, 'design');
    expect(blockedApproval.statusCode).toBe(409);
    expect(blockedApproval.json().error.code).toBe('BLOCKING_QUESTIONS');

    const answer = await built.app.inject({
      method: 'POST',
      url: `/api/questions/${blockingQuestion.id}/answer`,
      payload: { answer: '需要，失败回滚' },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().question.status).toBe('answered');
    expect(answer.json().stage.status).toBe('ready');

    const prematureApproval = await approveStage(projectId, 'design');
    expect(prematureApproval.statusCode).toBe(409);
    expect(prematureApproval.json().error.code).toBe('STAGE_NOT_READY');

    const secondDesign = await runStage(projectId, 'design');
    expect(secondDesign.statusCode).toBe(200);
    expect(secondDesign.json().stage.status).toBe('awaiting_approval');
    expect(
      secondDesign.json().questions.filter(
        (question: { blocking: boolean; status: string }) =>
          question.blocking && question.status === 'open',
      ),
    ).toHaveLength(0);
    expect(secondDesign.json().artifacts[0].currentVersion.markdown).toContain('系统架构图');

    const designApproval = await approveStage(projectId, 'design');
    expect(designApproval.statusCode).toBe(200);
    expect(designApproval.json().stage.status).toBe('approved');

    const testStage = await runStage(projectId, 'test');
    expect(testStage.statusCode).toBe(200);
    expect(testStage.json().stage.status).toBe('awaiting_approval');
    expect(testStage.json().artifacts[0].currentVersion.markdown).toContain('TC-001');

    const testApproval = await approveStage(projectId, 'test');
    expect(testApproval.statusCode).toBe(200);
    expect(testApproval.json().stage.status).toBe('approved');

    const trace = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/trace`,
    });
    expect(trace.statusCode).toBe(200);
    const matrix = trace.json().matrix;
    expect(matrix.length).toBeGreaterThanOrEqual(6);
    expect(matrix.every((row: { covered: boolean }) => row.covered)).toBe(true);

    const change = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/change-requests`,
      payload: { description: '增加站内聊天功能，支持未读消息' },
    });
    expect(change.statusCode).toBe(201);
    expect(change.json().impact.stages).toEqual(
      expect.arrayContaining(['requirements', 'design', 'test']),
    );

    const apply = await built.app.inject({
      method: 'POST',
      url: `/api/change-requests/${change.json().id}/apply`,
      payload: {},
    });
    expect(apply.statusCode).toBe(200);
    expect(apply.json().staleStages.length).toBeGreaterThanOrEqual(3);

    const exportResponse = await built.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/export/markdown`,
    });
    expect(exportResponse.statusCode).toBe(200);
    expect(exportResponse.headers['content-type']).toContain('text/markdown');
    expect(exportResponse.body).toContain('校园二手交易平台');
    expect(exportResponse.body).toContain('FR-001');
  });
});

describe('artifact editing', () => {
  it('creates a human version and can restore an older version', async () => {
    const detail = await createProject();
    const projectId = detail.project.id;

    const run = await runStage(projectId, 'initiation');
    const artifact = run.json().artifacts[0];
    const firstVersion = artifact.currentVersion;
    const editedBlocks = firstVersion.blocks.map((block: { type: string; text?: string }) =>
      block.type === 'paragraph'
        ? { ...block, text: '这是人工修改后的可行性说明。' }
        : block,
    );

    const patch = await built.app.inject({
      method: 'PATCH',
      url: `/api/artifacts/${artifact.id}`,
      payload: { blocks: editedBlocks, changeSummary: '人工补充可行性说明' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().currentVersion.version).toBe(2);
    expect(patch.json().currentVersion.markdown).toContain('这是人工修改后的可行性说明。');

    const versions = await built.app.inject({
      method: 'GET',
      url: `/api/artifacts/${artifact.id}/versions`,
    });
    expect(versions.statusCode).toBe(200);
    expect(versions.json().items).toHaveLength(2);

    const rerun = await runStage(projectId, 'initiation');
    expect(rerun.statusCode).toBe(200);
    expect(rerun.json().artifacts[0].currentVersion.version).toBe(3);
    expect(rerun.json().artifacts[0].currentVersion.markdown).toContain(
      '这是人工修改后的可行性说明。',
    );

    const restore = await built.app.inject({
      method: 'POST',
      url: `/api/artifacts/${artifact.id}/restore`,
      payload: { versionId: firstVersion.id },
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().currentVersion.version).toBe(4);
    expect(restore.json().currentVersion.markdown).not.toContain('这是人工修改后的可行性说明。');
  });
});
