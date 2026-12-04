import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers/test-context.mjs';

test('场景列表返回就绪度、质量指标和建议动作', async (t) => {
  const context = await createTestContext(t);
  const cookie = await context.loginCookie('tester', 'Tester123!');
  const response = await context.fetch('/api/scenarios', { headers: { cookie } });
  assert.equal(response.status, 200);
  const body = await response.json();
  const customer = body.scenarios.find((item) => item.key === 'sample-form-submit');
  assert.ok(customer.readiness);
  assert.equal(typeof customer.readiness.ready, 'boolean');
  assert.ok(Array.isArray(customer.readiness.checks));
  assert.ok(customer.quality);
  assert.equal(typeof customer.quality.passRate, 'number');
  assert.ok(Array.isArray(body.recommendations));
});

test('执行预检返回脚本、数据、环境和依赖检查', async (t) => {
  const context = await createTestContext(t);
  const cookie = await context.loginCookie('tester', 'Tester123!');
  const response = await context.fetch('/api/scenarios/sample-form-submit/preflight?environment=test', { headers: { cookie } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.checks.map((item) => item.type), ['script', 'dataset', 'environment', 'dependencies']);
  assert.deepEqual(body.checks.map((item) => item.label), ['已绑定自动化脚本', '已有有效样本数据', '执行环境可用', '前置依赖已完成']);
  assert.deepEqual(body.checks.map((item) => item.action), ['上传脚本', '上传数据', '配置环境', '执行依赖链']);
  assert.equal(body.ready, false);
  assert.equal(body.blockers.includes('dataset'), true);
});

test('保存的用例无需发布即可运行，且临时数据不会替换默认数据', async (t) => {
  const context = await createTestContext(t);
  const cookie = await context.loginCookie('tester', 'Tester123!');
  const key = 'saved-case';
  const endpoint = `/api/scenarios/${key}`;
  const request = async (path, method, body, status) => {
    const options = body instanceof FormData ? { headers: { cookie }, body } : {
      headers: { cookie, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    };
    const response = await context.fetch(path, { method, ...options });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const scenario = await request('/api/scenarios', 'POST', {
    key, name: '保存即生效', module: '示例 / 流程',
    dataSchema: { columns: ['code'], required: ['code'], example: { code: '01' } }
  }, 201);
  assert.equal(scenario.module, '示例 / 流程');
  assert.deepEqual((await request(`${endpoint}/preflight`, 'GET', null, 200)).blockers, ['script', 'dataset']);
  await request(`${endpoint}/script`, 'PUT', {
    content: "import { test } from '@playwright/test';\ntest('saved', async () => {});\n"
  }, 200);
  async function upload(code, makeDefault = false) {
    const body = new FormData();
    body.append('name', code);
    body.append('file', new Blob([JSON.stringify([{ code }])]), 'manual.json');
    if (makeDefault) body.append('makeDefault', 'true');
    return request(`${endpoint}/datasets`, 'POST', body, 201);
  }
  const defaultDataset = await upload('default', true);
  const temporary = await upload('temporary');
  const datasets = await request(`${endpoint}/datasets`, 'GET', null, 200);
  assert.equal(datasets.find((item) => item.isDefault)?.id, defaultDataset.id);
  assert.equal((await request(`${endpoint}/preflight`, 'GET', null, 200)).ready, true);
  assert.deepEqual(await request(`${endpoint}/releases`, 'GET', null, 200), []);
  const run = await context.createRun(cookie, scenario.id);
  assert.equal(run.datasetId, defaultDataset.id);
  assert.equal((await context.waitForRun(run.runId)).status, 'passed');
  await request(`${endpoint}/datasets/default`, 'PUT', { datasetId: temporary.id }, 200);
  const plan = await request('/api/test-plans', 'POST', {
    name: '默认数据计划', environment: 'test', items: [{ scenarioId: scenario.id }]
  }, 201);
  const batch = await request(`/api/test-plans/${plan.id}/run`, 'POST', {}, 202);
  assert.equal(batch.items[0].datasetId, temporary.id);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const current = await request(`/api/test-plan-runs/${batch.id}`, 'GET', null, 200);
    if (!['queued', 'running'].includes(current.status)) {
      assert.equal(current.status, 'passed');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail('测试计划未结束');
});

test('没有数据字段的用例执行预检不要求数据集且可直接启动', async (t) => {
  const context = await createTestContext(t);
  const cookie = await context.loginCookie('tester', 'Tester123!');
  const catalog = await (await context.fetch('/api/scenarios', { headers: { cookie } })).json();
  const scenario = catalog.scenarios.find((item) => item.key === 'sample-open-page');
  assert.equal(scenario.requiresDataset, false);
  assert.equal(scenario.readiness.ready, true);
  assert.equal(scenario.readiness.blockers.includes('dataset'), false);

  const preflight = await context.fetch('/api/scenarios/sample-open-page/preflight?environment=test', { headers: { cookie } });
  assert.equal(preflight.status, 200);
  const body = await preflight.json();
  const datasetCheck = body.checks.find((item) => item.type === 'dataset');
  assert.equal(datasetCheck.ready, true);
  assert.equal(datasetCheck.label, '本用例不需要测试数据');
  assert.equal(body.ready, true);

  const run = await context.fetch('/api/runs', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ scenarioId: scenario.id, environment: 'test' })
  });
  assert.equal(run.status, 202);
  const created = await run.json();
  const finished = await context.waitForRun(created.runId);
  assert.equal(finished.status, 'passed');
});

test('平台提供测试套件、调度计划、通知和审计接口', async (t) => {
  const context = await createTestContext(t);
  const admin = await context.loginCookie('admin', 'Admin123!');
  for (const endpoint of ['/api/suites', '/api/schedules', '/api/notifications', '/api/audit-logs']) {
    const response = await context.fetch(endpoint, { headers: { cookie: admin } });
    assert.equal(response.status, 200, endpoint);
    assert.ok(Array.isArray(await response.json()), endpoint);
  }
});

test('运行详情提供业务摘要并支持失败行 CSV 下载', async (t) => {
  const context = await createTestContext(t);
  const cookie = await context.loginCookie('tester', 'Tester123!');
  const dataset = await context.uploadCustomerDataset(cookie);
  const catalog = await (await context.fetch('/api/scenarios', { headers: { cookie } })).json();
  const scenario = catalog.scenarios.find((item) => item.key === 'sample-form-submit');
  const run = await context.createRun(cookie, scenario.id, dataset.id);
  const finished = await context.waitForRun(run.runId);
  assert.ok(finished.businessSummary);
  assert.equal(typeof finished.businessSummary.totalRows, 'number');
  assert.equal(finished.businessSummary.totalRows, finished.businessSummary.passedRows + finished.businessSummary.failedRows + finished.businessSummary.skippedRows);
  const csv = await context.fetch(`/api/runs/${run.runId}/failed-rows.csv`, { headers: { cookie } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
});
