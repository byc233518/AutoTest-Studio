import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createPlatformDatabase } from '../../server/platform/database.mjs';
import { environmentExecutionContext } from '../../server/platform/environment-context.mjs';
import { createRun, executeRun } from '../../server/platform/runner.mjs';
import { createTestContext } from './helpers/test-context.mjs';

test('种子环境只返回全局变量，没有独立账号密码字段', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');

  const response = await ctx.fetch('/api/environments', { headers: { cookie } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.environments.length >= 2, true);
  assert.deepEqual(
    body.environments.map((env) => env.key).slice(0, 2),
    ['test', 'staging']
  );
  assert.equal(body.environments.every((env) => !['username', 'password', 'passwordMasked'].some((key) => Object.hasOwn(env, key))), true);
  assert.equal(body.environments.every((env) => Array.isArray(env.variables)), true);
  assert.deepEqual(body.environments.find((env) => env.key === 'test').variables, []);
  assert.equal(body.environments.find((env) => env.key === 'test').isDefault, true);
});

test('任意登录用户都可以创建新环境', async (t) => {
  const ctx = await createTestContext(t);
  const testerCookie = await ctx.loginCookie('tester', 'Tester123!');

  const created = await ctx.fetch('/api/environments', {
    method: 'POST',
    headers: { cookie: testerCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      key: 'dev',
      name: '开发环境',
      baseUrl: 'http://127.0.0.1:3000',
      variables: [
        { key: 'warehouseCode', value: 'WH-DEV-01' },
        { key: 'approvalRequired', value: false }
      ],
      sort: 3
    })
  });
  assert.equal(created.status, 201);
  const env = await created.json();
  assert.equal(env.key, 'dev');
  assert.deepEqual(env.variables, [
    { key: 'warehouseCode', value: 'WH-DEV-01' },
    { key: 'approvalRequired', value: false }
  ]);

  const updated = await ctx.fetch(`/api/environments/${env.id}`, {
    method: 'PUT',
    headers: { cookie: testerCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '开发环境 A',
      variables: [{ key: 'tenantId', value: 'TENANT-A' }]
    })
  });
  assert.equal(updated.status, 200);
  assert.deepEqual((await updated.json()).variables, [{ key: 'tenantId', value: 'TENANT-A' }]);

  const renamed = await ctx.fetch(`/api/environments/${env.id}`, {
    method: 'PUT',
    headers: { cookie: testerCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: '开发环境 B' })
  });
  assert.equal(renamed.status, 200);
  assert.deepEqual((await renamed.json()).variables, [{ key: 'tenantId', value: 'TENANT-A' }]);
});

test('账号密码通过全局变量维护，保存后密码不回显且可留空保留、更新或删除', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const headers = { cookie, 'content-type': 'application/json' };
  const base = { key: 'login-env', name: '登录环境', baseUrl: 'http://127.0.0.1:3000' };
  const create = (body) => ctx.fetch('/api/environments', { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await create({ ...base, username: 'old', password: 'old' })).status, 400);
  assert.equal((await create({ ...base, variables: [{ key: 'AUTOTEST_PASSWORD' }] })).status, 400);

  const username = { key: 'AUTOTEST_USERNAME', value: 'automation-user' };
  const password = { key: 'AUTOTEST_PASSWORD', value: '  demo-secret  ' };
  const created = await create({ ...base, variables: [username, password] });
  assert.equal(created.status, 201);
  const env = await created.json();
  const masked = { key: password.key, masked: true };
  assert.deepEqual(env.variables, [username, masked]);
  const context = () => environmentExecutionContext(ctx.app.locals.database.getEnvironmentByKey(base.key));
  assert.deepEqual(context(), {
    username: username.value, password: password.value,
    variables: { [username.key]: username.value, [password.key]: password.value }
  });

  const update = (body) => ctx.fetch(`/api/environments/${env.id}`, { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await update({ password: 'legacy-field' })).status, 400);
  const preserved = await update({ name: '重命名环境', variables: [username, { key: password.key }] });
  assert.equal(preserved.status, 200);
  assert.deepEqual((await preserved.json()).variables, [username, masked]);
  assert.equal(context().password, password.value);

  const listed = await ctx.fetch('/api/environments', { headers });
  assert.deepEqual((await listed.json()).environments.find((item) => item.id === env.id).variables, [username, masked]);
  const changed = await update({ variables: [username, { ...password, value: 'new-secret' }] });
  assert.equal(changed.status, 200);
  assert.equal(context().password, 'new-secret');
  assert.equal((await update({ variables: [username] })).status, 200);
  assert.equal(context().password, '');
  assert.equal(Object.hasOwn(context().variables, password.key), false);
});

test('环境全局变量拒绝非法标识、危险键、重名和非标量值', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const cases = [
    ['非数组', { tenantId: 'A' }],
    ['空值', null],
    ['非法标识', [{ key: 'tenant-id', value: 'A' }]],
    ['危险键', [{ key: '__proto__', value: 'A' }]],
    ['重名', [{ key: 'tenantId', value: 'A' }, { key: 'tenantId', value: 'B' }]],
    ['缺少值', [{ key: 'tenantId' }]],
    ['非标量值', [{ key: 'tenantId', value: { nested: true } }]]
  ];

  for (const [label, variables] of cases) {
    await t.test(label, async () => {
      const response = await ctx.fetch('/api/environments', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          key: `invalid-${label}`,
          name: label,
          baseUrl: 'http://127.0.0.1:3000',
          variables
        })
      });
      assert.equal(response.status, 400);
    });
  }
});

test('旧数据库环境表自动补充 variables_json 并迁移旧账号密码', async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'autotest-env-migration-'));
  const databasePath = path.resolve(rootDir, 'legacy.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE environments (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      username TEXT NOT NULL,
      password TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO environments
      (id, key, name, base_url, username, password, is_default, sort, created_at, updated_at)
    VALUES
      ('ENV-LEGACY', 'legacy', '旧环境', 'http://127.0.0.1', 'tester', 'secret', 1, 1, '2026-01-01', '2026-01-01'),
      ('ENV-EMPTY', 'legacy-empty', '旧空环境', 'http://127.0.0.1', '', '', 0, 2, '2026-01-01', '2026-01-01');
  `);
  legacy.close();

  const database = createPlatformDatabase(databasePath);
  t.after(async () => {
    database.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  const columns = database.raw.prepare('PRAGMA table_info(environments)').all().map((column) => column.name);
  assert.equal(columns.includes('variables_json'), true);
  const migrated = database.getEnvironmentByKey('legacy');
  assert.equal(migrated.username, '');
  assert.equal(migrated.password, '');
  assert.deepEqual(JSON.parse(migrated.variables_json), [
    { key: 'AUTOTEST_USERNAME', value: 'tester' }, { key: 'AUTOTEST_PASSWORD', value: 'secret' }
  ]);
  assert.equal(database.getEnvironmentByKey('legacy-empty').variables_json, '[]');

  database.raw.prepare('UPDATE environments SET username = ?, password = ?, variables_json = ? WHERE id = ?')
    .run('legacy-user', 'legacy-password', JSON.stringify([
      { key: 'tenantId', value: 42 },
      { key: 'AUTOTEST_USERNAME', value: 'new-user' },
      { key: 'AUTOTEST_PASSWORD', value: '' }
    ]), migrated.id);
  const reopened = createPlatformDatabase(databasePath);
  try {
    const row = reopened.getEnvironmentByKey('legacy');
    assert.equal(row.username, '');
    assert.equal(row.password, '');
    assert.deepEqual(environmentExecutionContext(row), {
      username: 'new-user', password: '',
      variables: { tenantId: 42, AUTOTEST_USERNAME: 'new-user', AUTOTEST_PASSWORD: '' }
    });
  } finally { reopened.close(); }
});

test('默认环境始终保留且环境改名会同步所有执行引用', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const createdResponse = await ctx.fetch('/api/environments', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      key: 'plan-env',
      name: '计划环境',
      baseUrl: 'http://127.0.0.1:3001',
      isDefault: true
    })
  });
  assert.equal(createdResponse.status, 201);
  const createdEnvironment = await createdResponse.json();

  const unsetDefault = await ctx.fetch(`/api/environments/${createdEnvironment.id}`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ isDefault: false })
  });
  assert.equal(unsetDefault.status, 409);
  const afterUnset = await (await ctx.fetch('/api/environments', { headers: { cookie } })).json();
  assert.equal(afterUnset.environments.filter((item) => item.isDefault).length, 1);
  const originalDefault = afterUnset.environments.find((item) => item.key === 'test');
  const restoreDefault = await ctx.fetch(`/api/environments/${originalDefault.id}`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ isDefault: true })
  });
  assert.equal(restoreDefault.status, 200);

  const catalog = await (await ctx.fetch('/api/scenarios', { headers: { cookie } })).json();
  const scenario = catalog.scenarios[0];
  const planResponse = await ctx.fetch('/api/test-plans', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '环境引用计划',
      environment: 'plan-env',
      executionMode: 'headless',
      items: [{ scenarioId: scenario.id }]
    })
  });
  assert.equal(planResponse.status, 201);
  const plan = await planResponse.json();
  const database = ctx.app.locals.database;
  const referencedRun = database.createRun({
    id: database.nextId('RUN'),
    scenarioId: scenario.id,
    datasetId: 'DST-ENV-REFERENCE',
    environment: 'plan-env',
    executionMode: 'headless',
    status: 'queued',
    triggeredBy: 'tester',
    summary: {}
  });
  const referencedPlanRun = database.createTestPlanRun({
    id: database.nextId('TPR'),
    testPlanId: plan.id,
    environment: 'plan-env',
    executionMode: 'headless',
    status: 'queued',
    triggeredBy: 'tester',
    planSnapshot: {}
  }, []);

  const renamed = await ctx.fetch(`/api/environments/${createdEnvironment.id}`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'plan-env-renamed' })
  });
  assert.equal(renamed.status, 200);
  const renamedPlan = await (await ctx.fetch(`/api/test-plans/${plan.id}`, { headers: { cookie } })).json();
  assert.equal(renamedPlan.environment, 'plan-env-renamed');
  assert.equal(database.getRunById(referencedRun.id).environment, 'plan-env-renamed');
  assert.equal(database.getTestPlanRunById(referencedPlanRun.id).environment, 'plan-env-renamed');

  const blockedDelete = await ctx.fetch(`/api/environments/${createdEnvironment.id}`, {
    method: 'DELETE',
    headers: { cookie }
  });
  assert.equal(blockedDelete.status, 409);
  assert.deepEqual(await blockedDelete.json().then(({ testPlanCount, activeRunCount, activePlanRunCount }) => ({
    testPlanCount,
    activeRunCount,
    activePlanRunCount
  })), { testPlanCount: 1, activeRunCount: 1, activePlanRunCount: 1 });

  assert.equal((await ctx.fetch(`/api/test-plans/${plan.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
  database.updateRun(referencedRun.id, { status: 'passed' });
  database.updateTestPlanRun(referencedPlanRun.id, { status: 'passed' });
  assert.equal((await ctx.fetch(`/api/environments/${createdEnvironment.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
  const finalEnvironments = await (await ctx.fetch('/api/environments', { headers: { cookie } })).json();
  assert.equal(finalEnvironments.environments.filter((item) => item.isDefault).length, 1);
});

test('环境存在排队或运行中的普通执行时禁止删除', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const created = await ctx.fetch('/api/environments', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      key: 'active-run-env',
      name: '普通执行环境',
      baseUrl: 'http://127.0.0.1:3002'
    })
  });
  assert.equal(created.status, 201);
  const environment = await created.json();
  const database = ctx.app.locals.database;
  const scenario = database.listScenarios()[0];
  const run = database.createRun({
    id: database.nextId('RUN'),
    scenarioId: scenario.id,
    datasetId: 'DST-ACTIVE-REFERENCE',
    environment: environment.key,
    executionMode: 'headless',
    status: 'running',
    triggeredBy: 'tester',
    summary: {}
  });

  const blocked = await ctx.fetch(`/api/environments/${environment.id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(blocked.status, 409);
  assert.deepEqual(await blocked.json().then(({ testPlanCount, activeRunCount, activePlanRunCount }) => ({
    testPlanCount,
    activeRunCount,
    activePlanRunCount
  })), { testPlanCount: 0, activeRunCount: 1, activePlanRunCount: 0 });

  database.updateRun(run.id, { status: 'passed' });
  assert.equal((await ctx.fetch(`/api/environments/${environment.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
});

test('环境存在排队或运行中的测试计划批次时禁止删除', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const created = await ctx.fetch('/api/environments', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      key: 'active-plan-run-env',
      name: '计划批次环境',
      baseUrl: 'http://127.0.0.1:3003'
    })
  });
  assert.equal(created.status, 201);
  const environment = await created.json();
  const database = ctx.app.locals.database;
  const planRun = database.createTestPlanRun({
    id: database.nextId('TPR'),
    testPlanId: 'TPL-ACTIVE-REFERENCE',
    environment: environment.key,
    executionMode: 'headless',
    status: 'queued',
    triggeredBy: 'tester',
    planSnapshot: {}
  }, []);

  const blocked = await ctx.fetch(`/api/environments/${environment.id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(blocked.status, 409);
  assert.deepEqual(await blocked.json().then(({ testPlanCount, activeRunCount, activePlanRunCount }) => ({
    testPlanCount,
    activeRunCount,
    activePlanRunCount
  })), { testPlanCount: 0, activeRunCount: 0, activePlanRunCount: 1 });

  database.updateTestPlanRun(planRun.id, { status: 'passed' });
  assert.equal((await ctx.fetch(`/api/environments/${environment.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
});

test('执行任务引用不存在的环境时直接失败', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const uploaded = await ctx.uploadCustomerDataset(cookie);
  const database = ctx.app.locals.database;
  const scenario = database.getScenarioByKey('sample-form-submit');
  const dataset = database.getDatasetById(uploaded.id);
  const run = createRun(database, {
    scenario,
    dataset,
    environment: 'missing-environment',
    executionMode: 'headless',
    triggeredBy: 'tester'
  });

  await executeRun(ctx.app, run.id);

  const failed = database.getRunById(run.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /执行环境不存在：missing-environment/);
});

test('旧数据库存在多个或没有默认环境时启动会修复为一个默认环境', async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'autotest-env-default-repair-'));
  const databasePath = path.resolve(rootDir, 'legacy.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE environments (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      username TEXT NOT NULL,
      password TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO environments
      (id, key, name, base_url, username, password, is_default, sort, created_at, updated_at)
    VALUES
      ('ENV-A', 'env-a', '环境 A', 'http://a', 'tester', 'secret', 1, 2, '2026-01-01', '2026-01-01'),
      ('ENV-B', 'env-b', '环境 B', 'http://b', 'tester', 'secret', 1, 1, '2026-01-01', '2026-01-01');
  `);
  legacy.close();

  let database = createPlatformDatabase(databasePath);
  assert.deepEqual(database.listEnvironments().filter((item) => item.is_default).map((item) => item.key), ['env-b']);
  database.close();

  const mutate = new DatabaseSync(databasePath);
  mutate.exec('UPDATE environments SET is_default = 0');
  mutate.close();
  database = createPlatformDatabase(databasePath);
  t.after(async () => {
    database.close();
    await rm(rootDir, { recursive: true, force: true });
  });
  assert.deepEqual(database.listEnvironments().filter((item) => item.is_default).map((item) => item.key), ['env-b']);
});

test('执行环境仅以顶栏选择为准，录制沿用该环境作为初始值', async () => {
  const [app, store, runDialog, batchDialog, scenarioDrawer, plans] = await Promise.all([
    readFile('frontend/src/App.vue', 'utf8'),
    readFile('frontend/src/stores/platform.js', 'utf8'),
    readFile('frontend/src/components/RunDialog.vue', 'utf8'),
    readFile('frontend/src/components/ScenarioBatchRunDialog.vue', 'utf8'),
    readFile('frontend/src/components/ScenarioDrawer.vue', 'utf8'),
    readFile('frontend/src/views/TestPlansView.vue', 'utf8')
  ]);
  assert.match(app, /class="workspace-environment"\s+:model-value="store\.activeEnvironmentKey"/);
  assert.match(app, /@update:model-value="store\.selectEnvironment"/);
  assert.doesNotMatch(app, /store\.user\.displayName/);
  assert.match(store, /environments\.value\.find\(\(item\) => item\.isDefault\)\s+\|\| environments\.value\[0\]/);
  assert.match(runDialog, /<el-select :model-value="form\.environment"[^>]* disabled>/);
  for (const view of [batchDialog, plans]) {
    assert.match(view, /<el-select\s+:model-value="store\.activeEnvironmentKey"[^>]*\sdisabled\s*>/);
  }
  for (const view of [runDialog, batchDialog, plans]) {
    assert.match(view, /const environment = store\.activeEnvironmentKey/);
    assert.match(view, /^\s+environment,$/m);
  }
  assert.match(runDialog, /environment=\$\{encodeURIComponent\(environment\)\}/);
  assert.match(scenarioDrawer, /environment\.value = store\.activeEnvironmentKey/);
  assert.doesNotMatch(plans, /runConfig\.environment|environmentOverrideKey/);
});
