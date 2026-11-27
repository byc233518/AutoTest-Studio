import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startDevRenderer } from '../../desktop/dev-renderer.mjs';

test('desktop Vite renderer serves the HMR client and proxies to the current project', async (t) => {
  const backend = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end(request.url);
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const { port } = backend.address();
  const projectOrigin = `http://127.0.0.1:${port}`;
  const root = await mkdtemp(path.join(tmpdir(), 'autotest-dev-renderer-'));
  let renderer;
  t.after(async () => {
    try {
      await renderer?.close();
    } finally {
      await new Promise((resolve) => backend.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  });

  // Reproduce both the browser-only proxy defaults and an occupied dev port.
  await writeFile(path.join(root, 'vite.config.js'), `export default {
    logLevel: 'silent',
    server: { port: ${port}, proxy: { '/api': 'http://127.0.0.1:1', '/reports': 'http://127.0.0.1:1' } }
  }`);
  const frontend = path.join(root, 'frontend');
  await mkdir(frontend);
  await writeFile(path.join(frontend, 'index.html'), '<!doctype html><html><head><title>Desktop dev</title></head><body></body></html>');
  renderer = await startDevRenderer(root, projectOrigin);
  assert.notEqual(renderer.origin, projectOrigin);
  assert.equal(new URL(renderer.origin).hostname, '127.0.0.1');

  const index = await fetch(renderer.origin, { headers: { Accept: 'text/html' } });
  assert.equal(index.status, 200);
  assert.match(await index.text(), /src="\/@vite\/client"/);
  for (const route of ['/api/health?probe=1', '/reports/preview.html']) {
    const response = await fetch(`${renderer.origin}${route}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), route);
  }

  await renderer.close();
  await assert.rejects(fetch(renderer.origin));
  renderer = null;
});
