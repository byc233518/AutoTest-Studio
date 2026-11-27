import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createTestContext } from './helpers/test-context.mjs';

async function setupRun(t) {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const scenario = ctx.app.locals.database.getScenarioByKey('sample-open-page');
  return {
    ctx,
    start: (startDelaySeconds) => ctx.fetch('/api/runs', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ scenarioId: scenario.id, environment: 'test', startDelaySeconds })
    }),
    detail: async (runId) => {
      const response = await ctx.fetch(`/api/runs/${runId}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      return response.json();
    }
  };
}

test('a delayed run stays queued until its startup delay elapses', async (t) => {
  const { ctx, start, detail } = await setupRun(t);
  try {
    const delaySeconds = 2;
    const submittedAt = Date.now();
    const response = await start(delaySeconds);
    assert.equal(response.status, 202);
    const { runId } = await response.json();
    const queued = await detail(runId);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.startedAt, null);

    const finished = await ctx.waitForRun(runId);
    assert.equal(finished.status, 'passed');
    assert.ok(Date.parse(finished.startedAt) - submittedAt >= delaySeconds * 1000 - 20);
  } finally {
    await ctx.app.locals.shutdown();
  }
});

test('startup delay must be an integer number of seconds in range', async (t) => {
  const { ctx, start } = await setupRun(t);
  for (const delay of [-1, 0.5, 3601, '10', null]) {
    const response = await start(delay);
    assert.equal(response.status, 400, `delay: ${JSON.stringify(delay)}`);
    await response.json();
  }
  assert.equal(ctx.app.locals.database.listRuns().length, 0);
});

test('shutdown cancels queued startup timers before the runner starts', async (t) => {
  const { ctx, start, detail } = await setupRun(t);
  try {
    const response = await start(1);
    assert.equal(response.status, 202);
    const { runId } = await response.json();

    await ctx.app.locals.shutdown();
    const cancelled = await detail(runId);
    assert.equal(cancelled.status, 'failed');
    assert.equal(cancelled.startedAt, null);
    await wait(1100);
    const afterDelay = await detail(runId);
    assert.equal(afterDelay.status, 'failed');
    assert.equal(afterDelay.startedAt, null);
  } finally {
    await ctx.app.locals.shutdown();
  }
});
