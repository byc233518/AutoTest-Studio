import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  ProjectRegistry,
  projectLayout
} from '../../desktop/project-registry.mjs';
import {
  archiveFileName,
  packProjectArchive,
  rewriteProjectIdentity,
  unpackProjectArchive,
  unpackProjectArchiveFile,
  writeProjectArchive
} from '../../desktop/project-archive.mjs';
import { ZipArchiveError, createZipBuffer, readZipBuffer } from '../../desktop/zip-archive.mjs';

const FIXED_TIME = new Date('2026-10-06T06:00:00.000Z');

async function workspace(testContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'autotest-project-archive-'));
  testContext.after(async () => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function seedProject(rootPath, { id = 'project-one', name = '导出项目' } = {}) {
  const registry = new ProjectRegistry(path.join(path.dirname(rootPath), 'registry'), {
    clock: () => FIXED_TIME,
    idFactory: () => id
  });
  await registry.createProject({ name, description: '整包导出', rootPath });
  const layout = projectLayout(rootPath);
  const db = new DatabaseSync(layout.databaseFile);
  db.exec('CREATE TABLE IF NOT EXISTS demo (id TEXT PRIMARY KEY, note TEXT NOT NULL);');
  db.prepare('INSERT INTO demo (id, note) VALUES (?, ?)').run('row-1', 'keep-me');
  db.close();
  await writeFile(path.join(layout.dataDirectory, 'sample.json'), `${JSON.stringify({ ok: true }, null, 2)}\n`, 'utf8');
  await mkdir(path.join(layout.temporaryDirectory, 'scratch'), { recursive: true });
  await writeFile(path.join(layout.temporaryDirectory, 'scratch', 'secret.txt'), 'do-not-export', 'utf8');
  return { registry, layout };
}

test('zip 往返保留文件内容并拒绝越界路径', () => {
  const buffer = createZipBuffer([
    { name: 'cases/open.spec.js', data: 'export const ok = 1;\n' },
    { name: '.autotest-studio/project.json', data: '{"id":"p1"}\n' }
  ], { modifiedAt: FIXED_TIME });
  const entries = Object.fromEntries(readZipBuffer(buffer).map((entry) => [entry.name, entry.data.toString('utf8')]));
  assert.equal(entries['cases/open.spec.js'], 'export const ok = 1;\n');
  assert.throws(() => createZipBuffer([{ name: '../evil.txt', data: 'x' }]), (error) => error.code === 'INVALID_ZIP_PATH');
});

test('项目整包导出包含数据与数据库，并跳过 tmp', async (t) => {
  const root = path.join(await workspace(t), 'source');
  await seedProject(root);
  const buffer = await packProjectArchive(root, { clock: () => FIXED_TIME });
  const names = readZipBuffer(buffer).map((entry) => entry.name).sort();
  assert.equal(names.includes('.autotest-studio/project.json'), true);
  assert.equal(names.includes('.autotest-studio/project.sqlite'), true);
  assert.equal(names.includes('.autotest-studio/archive.json'), true);
  assert.equal(names.includes('data/sample.json'), true);
  assert.equal(names.some((name) => name.startsWith('tmp/')), false);

  const dest = path.join(path.dirname(root), 'imported');
  const unpacked = await unpackProjectArchive(buffer, dest);
  assert.equal(unpacked.manifest.id, 'project-one');
  assert.equal(unpacked.manifest.name, '导出项目');
  assert.equal(JSON.parse(await readFile(path.join(dest, 'data', 'sample.json'), 'utf8')).ok, true);
  const db = new DatabaseSync(projectLayout(dest).databaseFile);
  assert.equal(db.prepare('SELECT note FROM demo WHERE id = ?').get('row-1').note, 'keep-me');
  db.close();
});

test('导入到空目录后可注册；同 ID 冲突时改写清单再注册', async (t) => {
  const dir = await workspace(t);
  const source = path.join(dir, 'source');
  const { registry } = await seedProject(source);
  const archivePath = path.join(dir, archiveFileName('导出项目', () => FIXED_TIME));
  await writeProjectArchive(source, archivePath, { clock: () => FIXED_TIME });

  const firstDest = path.join(dir, 'copy-a');
  await unpackProjectArchiveFile(archivePath, firstDest);
  await assert.rejects(registry.registerProject(firstDest), (error) => error.code === 'DUPLICATE_PROJECT');

  const rewritten = await rewriteProjectIdentity(firstDest, { id: 'project-imported', clock: () => FIXED_TIME });
  assert.equal(rewritten.id, 'project-imported');
  const registered = await registry.registerProject(firstDest);
  assert.equal(registered.id, 'project-imported');
  assert.equal(registered.name, '导出项目');
});

test('流式导出保留历史录像与 WAL 数据，不将目标 ZIP 打包进自身', async (t) => {
  const dir = await workspace(t);
  const root = path.join(dir, 'source');
  const { layout } = await seedProject(root);
  const reportPath = path.join(layout.reportsDirectory, '历史录像.webm');
  const video = Buffer.alloc(2 * 1024 * 1024, 32);
  await writeFile(reportPath, video);
  const archivePath = path.join(root, 'backup.zip');
  await writeFile(archivePath, 'existing backup');
  const db = new DatabaseSync(layout.databaseFile);
  const progress = [];
  let result;
  try {
    db.exec("PRAGMA journal_mode = WAL; INSERT INTO demo VALUES ('wal-only', 'committed');");
    result = await writeProjectArchive(root, archivePath, { onProgress: (state) => progress.push(state) });
  } finally {
    db.close();
  }
  assert.equal(result.bytes, (await stat(archivePath)).size);
  assert.equal(progress[0].completed, 0);
  assert.equal(progress.at(-1).completed, progress.at(-1).total);
  assert.equal(progress.at(-1).bytes, result.bytes);
  // The original buffered reader can still open normal-sized exports.
  const entries = readZipBuffer(await readFile(archivePath));
  assert.equal(entries.some(({ name }) => name === 'backup.zip' || name.startsWith('tmp/') || /\.sqlite-(?:wal|shm)$/.test(name)), false);
  const dest = path.join(dir, 'imported');
  await unpackProjectArchiveFile(archivePath, dest);
  assert.deepEqual(await readFile(path.join(dest, 'reports', '历史录像.webm')), video);
  const imported = new DatabaseSync(projectLayout(dest).databaseFile, { readOnly: true });
  try {
    assert.equal(imported.prepare("SELECT note FROM demo WHERE id = 'wal-only'").get().note, 'committed');
  } finally {
    imported.close();
  }
});

test('按勾选内容导出，轻量包和历史包均能回导且原项目不变', async (t) => {
  const dir = await workspace(t);
  const root = path.join(dir, 'source');
  const { layout } = await seedProject(root);
  const historyTables = ['runs', 'test_plan_runs', 'test_plan_run_items', 'run_artifacts'];
  const fixtures = Object.fromEntries([
    ['cases/example.spec.js', 'test script'],
    ['data/sample.json', '{"ok":true}'],
    ['recordings/REC-1.meta.json', 'saved recording'],
    ['reports/RUN-1/index.html', 'saved report'],
    ['reports/RUN-1/video.webm', 'saved movie'],
    ['reports/RUN-1/trace.zip', 'saved trace'],
    ['runs/RUN-1.json', 'run companion']
  ]);
  for (const [name, data] of Object.entries(fixtures)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  const source = new DatabaseSync(layout.databaseFile);
  try {
    source.exec(`
      CREATE TABLE test_plans (id TEXT PRIMARY KEY);
      CREATE TABLE environments (id TEXT PRIMARY KEY);
      CREATE TABLE runs (id TEXT PRIMARY KEY, summary TEXT, report_path TEXT);
      CREATE TABLE test_plan_runs (id TEXT PRIMARY KEY, report_path TEXT);
      CREATE TABLE test_plan_run_items (run_id TEXT REFERENCES runs(id), test_plan_run_id TEXT REFERENCES test_plan_runs(id));
      CREATE TABLE run_artifacts (run_id TEXT REFERENCES runs(id), file_path TEXT);
      INSERT INTO test_plans VALUES ('PLAN-1');
      INSERT INTO environments VALUES ('ENV-1');
      INSERT INTO runs VALUES ('RUN-1', '{"passed":1,"fixture":"PRIVATE-HISTORICAL-DATA-7247"}', 'reports/RUN-1');
      INSERT INTO test_plan_runs VALUES ('BATCH-1', 'reports/plan-runs/BATCH-1/index.html');
      INSERT INTO test_plan_run_items VALUES ('RUN-1', 'BATCH-1');
      INSERT INTO run_artifacts VALUES ('RUN-1', 'reports/RUN-1/video.webm');
    `);
  } finally {
    source.close();
  }

  for (const [name, selection, expected] of [
    ['core', {}, { history: false, reports: false, recordings: false }],
    ['history', { history: true }, { history: true, reports: false, recordings: false }],
    ['recording', { recordings: true }, { history: false, reports: false, recordings: true }],
    ['reports', { history: false, reports: true }, { history: true, reports: true, recordings: false }],
    ['full', { history: true, reports: true, recordings: true }, { history: true, reports: true, recordings: true }]
  ]) {
    const archive = path.join(dir, `${name}.zip`);
    await writeProjectArchive(root, archive, { contents: selection });
    const entries = new Map(readZipBuffer(await readFile(archive)).map(({ name: entry, data }) => [entry, data]));
    for (const [entry, data] of Object.entries(fixtures)) {
      const [top] = entry.split('/');
      const included = top === 'recordings' ? expected.recordings : ['reports', 'runs'].includes(top) ? expected.reports : true;
      assert.equal(entries.get(entry)?.toString(), included ? data : undefined, `${name}: ${entry}`);
    }
    assert.deepEqual(JSON.parse(entries.get('.autotest-studio/archive.json')).contents, expected);
    if (!expected.history) assert.equal(entries.get('.autotest-studio/project.sqlite').includes('PRIVATE-HISTORICAL-DATA-7247'), false);

    const { rootPath: dest } = await unpackProjectArchiveFile(archive, path.join(dir, `restored-${name}`));
    const imported = new DatabaseSync(projectLayout(dest).databaseFile, { readOnly: true });
    try {
      assert.equal(imported.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(imported.prepare('SELECT id FROM test_plans').get().id, 'PLAN-1');
      assert.equal(imported.prepare('SELECT id FROM environments').get().id, 'ENV-1');
      for (const table of historyTables) {
        const keep = table === 'run_artifacts' ? expected.reports : expected.history;
        assert.equal(imported.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, Number(keep), `${name}: ${table}`);
      }
      if (expected.history) {
        const run = imported.prepare('SELECT summary, report_path FROM runs').get();
        assert.equal(run.report_path, expected.reports ? 'reports/RUN-1' : null);
        assert.equal(JSON.parse(run.summary).passed, 1);
        assert.equal(imported.prepare('SELECT report_path FROM test_plan_runs').get().report_path, expected.reports ? 'reports/plan-runs/BATCH-1/index.html' : null);
      }
    } finally {
      imported.close();
    }
  }

  const unchanged = new DatabaseSync(layout.databaseFile, { readOnly: true });
  try {
    assert.equal(unchanged.prepare('SELECT report_path FROM runs').get().report_path, 'reports/RUN-1');
    assert.equal(unchanged.prepare('SELECT file_path FROM run_artifacts').get().file_path, 'reports/RUN-1/video.webm');
  } finally {
    unchanged.close();
  }
});

test('非法的导出内容选项不会生成项目包', async (t) => {
  const dir = await workspace(t);
  const root = path.join(dir, 'source');
  await seedProject(root);
  const archivePath = path.join(dir, 'backup.zip');
  for (const contents of [null, [], { reports: 'false' }, { unknown: true }]) {
    await assert.rejects(writeProjectArchive(root, archivePath, { contents }), { code: 'INVALID_EXPORT_CONTENTS' });
  }
  await assert.rejects(stat(archivePath), { code: 'ENOENT' });
});

test('导出中源文件消失时保留已有 ZIP 并清理临时文件', async (t) => {
  const dir = await workspace(t);
  const root = path.join(dir, 'source');
  const { layout } = await seedProject(root);
  const archivePath = path.join(dir, 'backup.zip');
  const original = 'existing backup';
  await writeFile(archivePath, original);
  // Move an input out of the way between enumeration and the first stream read.
  await assert.rejects(writeProjectArchive(root, archivePath, {
    onProgress: ({ completed }) => {
      if (completed === 0) unlinkSync(path.join(layout.dataDirectory, 'sample.json'));
    }
  }), { code: 'ENOENT' });
  assert.equal(await readFile(archivePath, 'utf8'), original);
  assert.equal((await readdir(dir)).some((name) => name.startsWith('.autotest-export-')), false);
  assert.deepEqual(await readdir(layout.temporaryDirectory), ['scratch']);
});

test('项目包文件损坏时清理已写入的内容', async (t) => {
  const dir = await workspace(t);
  const root = path.join(dir, 'source');
  await seedProject(root);
  const entries = readZipBuffer(await packProjectArchive(root));
  const data = 'report checksum fixture';
  const corrupted = createZipBuffer([...entries, { name: 'reports/check.txt', data }]);
  const offset = corrupted.indexOf(data);
  assert.ok(offset >= 0);
  corrupted[offset] ^= 1;
  const archivePath = path.join(dir, 'corrupted.zip');
  await writeFile(archivePath, corrupted);
  const dest = path.join(dir, 'imported');
  await assert.rejects(unpackProjectArchiveFile(archivePath, dest), { code: 'INVALID_ZIP' });
  assert.deepEqual(await readdir(dest), []);
});

test('带包装目录的项目包会解压到目标根目录', async (t) => {
  const dir = await workspace(t);
  const source = path.join(dir, 'source');
  await seedProject(source);
  const inner = readZipBuffer(await packProjectArchive(source, { clock: () => FIXED_TIME }));
  const wrapped = createZipBuffer(inner.map((entry) => ({
    name: `bundle/${entry.name}`,
    data: entry.data
  })), { modifiedAt: FIXED_TIME });
  const dest = path.join(dir, 'from-bundle');
  const unpacked = await unpackProjectArchive(wrapped, dest);
  assert.equal(unpacked.manifest.id, 'project-one');
  assert.equal(JSON.parse(await readFile(path.join(dest, '.autotest-studio', 'archive.json'), 'utf8')).kind, 'autotest-studio-project');
});
