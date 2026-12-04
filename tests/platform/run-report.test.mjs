import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createTestContext } from './helpers/test-context.mjs';

const reportUrl = (runId, query = '') => `/api/runs/${runId}/report${query}`;

test('单次执行可使用自定义报告模板导出三种格式，不修改原始报告与模板设置', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const headers = { cookie };
  const dataset = await ctx.uploadCustomerDataset(cookie);
  const { runId } = await ctx.createRun(cookie, dataset.scenarioId, dataset.id);
  const run = await ctx.waitForRun(runId);
  assert.equal(run.status, 'passed');
  const originalReport = path.join(run.reportPath, 'index.html');
  const originalContent = await readFile(originalReport, 'utf8');

  const settingsUrl = '/api/settings/report-templates';
  const settings = await ctx.fetch(settingsUrl, { headers }).then((response) => response.json());
  const custom = {
    id: 'run-custom', name: '项目单次执行模板',
    modules: ['result', 'images'], includeImages: false, outputFormat: 'html'
  };
  const settingsResponse = await ctx.fetch(settingsUrl, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...settings, templates: [...settings.templates, custom] })
  });
  assert.equal(settingsResponse.status, 200);
  await settingsResponse.json();

  const defaultReport = await ctx.fetch(reportUrl(runId), { headers });
  assert.equal(defaultReport.status, 200);
  assert.ok((await defaultReport.text()).includes(`执行编号：${runId}`));

  for (const [format, extension, contentType] of [
    ['markdown', 'md', 'text/markdown'], ['html', 'html', 'text/html'], ['word', 'doc', 'application/msword']
  ]) {
    const response = await ctx.fetch(reportUrl(runId, `?templateId=${custom.id}&format=${format}`), { headers });
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(contentType));
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="${runId}-report.${extension}"`);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.text();
    assert.match(body, /执行状态：通过/);
    assert.match(body, /数据总数：1/);
    assert.match(body, /data:image\/svg\+xml;base64,/);
    assert.doesNotMatch(body, /报告信息|用例明细/);
    if (format === 'word') assert.match(body, /urn:schemas-microsoft-com:office:word/);
  }

  assert.equal(await readFile(originalReport, 'utf8'), originalContent);
  const loadedSettings = await ctx.fetch(settingsUrl, { headers }).then((response) => response.json());
  assert.equal(loadedSettings.activeTemplateId, settings.activeTemplateId);
  assert.equal(loadedSettings.templates.find(({ id }) => id === custom.id).outputFormat, 'html');
});

test('无报告附件的历史失败或跳过记录仍可导出，并拒绝无效参数与未完成执行', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const headers = { cookie };
  const database = ctx.app.locals.database;
  const create = (status, overrides = {}) => database.createRun({
    id: `RUN-${status.toUpperCase()}`,
    scenarioId: 'SCN-REMOVED',
    scenarioName: '历史用例 <示例>',
    datasetId: '',
    environment: 'test',
    status,
    triggeredBy: 'USR-TESTER',
    ...overrides
  }).id;
  const failedId = create('failed', { error: '浏览器未启动 \u001b[31m<失败>\u001b[0m' });
  const skippedId = create('skipped', { summary: { total: 2, skipped: 2 } });
  const queuedId = create('queued');
  const runningId = create('running');

  assert.equal((await ctx.fetch(reportUrl(failedId))).status, 401);
  assert.equal((await ctx.fetch(reportUrl('RUN-UNKNOWN'), { headers })).status, 404);
  assert.equal((await ctx.fetch(reportUrl(queuedId), { headers })).status, 409);
  assert.equal((await ctx.fetch(reportUrl(runningId), { headers })).status, 409);
  assert.equal((await ctx.fetch(reportUrl(failedId, '?templateId=unknown'), { headers })).status, 404);
  assert.equal((await ctx.fetch(reportUrl(failedId, '?format=pdf'), { headers })).status, 400);
  assert.equal((await ctx.fetch(reportUrl(failedId, '?format=html&format=word'), { headers })).status, 400);

  const failed = await ctx.fetch(reportUrl(failedId, '?templateId=tpl-visual'), { headers });
  assert.equal(failed.status, 200);
  assert.match(failed.headers.get('content-disposition'), /\.html"/);
  const html = await failed.text();
  assert.match(html, /历史用例 &lt;示例&gt;执行报告/);
  assert.match(html, /浏览器未启动 &lt;失败&gt;/);
  assert.match(html, /暂无截图/);
  assert.doesNotMatch(html, /\u001b/);

  const skipped = await ctx.fetch(reportUrl(skippedId, '?format=markdown'), { headers });
  assert.equal(skipped.status, 200);
  const markdown = await skipped.text();
  assert.match(markdown, /执行状态：已跳过/);
  assert.match(markdown, /跳过：2/);
  assert.doesNotMatch(markdown, /<示例>/);
});

test('分批读取相同创建时间的历史执行，超过前 100 条的记录可导出', async (t) => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const headers = { cookie };
  const db = ctx.app.locals.database;
  const scenario = db.getScenarioByKey('sample-open-page');
  for (let number = 0; number < 101; number += 1) {
    db.createRun({
      id: `RUN-HISTORY-${String(number).padStart(3, '0')}`, scenarioId: scenario.id,
      datasetId: '', environment: 'test', status: 'passed', triggeredBy: 'USR-TESTER'
    });
  }
  db.raw.prepare("UPDATE runs SET created_at = ?").run('2026-11-27T08:00:00.000Z');

  const latest = await ctx.fetch('/api/runs', { headers }).then((response) => response.json());
  assert.equal(latest.length, 100);
  assert.equal(latest.at(-1).runId, 'RUN-HISTORY-001');
  const older = await ctx.fetch(`/api/runs?before=${latest.at(-1).runId}`, { headers });
  assert.equal(older.status, 200);
  const history = await older.json();
  assert.deepEqual(history.map(({ runId }) => runId), ['RUN-HISTORY-000']);
  const report = await ctx.fetch(reportUrl(history[0].runId), { headers });
  assert.equal(report.status, 200);
  assert.ok((await report.text()).includes('RUN-HISTORY-000'));
});
