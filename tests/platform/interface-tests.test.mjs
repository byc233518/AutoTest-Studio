import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createTestContext } from './helpers/test-context.mjs';

test('接口测试支持保存、发送、断言和删除', async (t) => {
  const upstream = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true, value: 'hello' }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester', 'Tester123!');
  const createdResponse = await ctx.fetch('/api/interface-tests', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '接口回显',
      method: 'GET',
      url: `http://127.0.0.1:${upstream.address().port}/echo`,
      assertions: [
        { type: 'status', expected: '200' },
        { type: 'text', expected: 'hello' },
        { type: 'jsonpath', path: '$.ok', expected: 'true' }
      ]
    })
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const sent = await ctx.fetch(`/api/interface-tests/${created.id}/send`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(sent.status, 200);
  const result = await sent.json();
  assert.equal(result.status, 200);
  assert.equal(result.assertions.every((item) => item.passed), true);

  const deleted = await ctx.fetch(`/api/interface-tests/${created.id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(deleted.status, 204);
});
