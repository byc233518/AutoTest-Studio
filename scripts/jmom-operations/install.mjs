import path from 'node:path';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { snapshotSqliteFile } from '../../desktop/project-archive.mjs';
import { resolveScenarioScriptPath } from '../../server/platform/scenario-scripts.mjs';
import { buildCatalog, datasetFor } from './catalog.mjs';

const root = path.resolve('projects/JMOM');
const remaining = process.argv.includes('--remaining');
const batch = remaining ? 'jmom-remaining' : 'jmom-operations';
const output = path.join(root, 'tmp', batch);
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const menu = await json(path.join(output, 'menu.json'));
const inspection = await json(path.join(output, 'inspection.json'));
const filter = process.argv.slice(3).find((value) => !value.startsWith('--'));
const selected = filter ? menu.filter((item) => item.segments[0] === filter || item.id === filter) : menu;
if (!selected.length || selected.some((item) => inspection[item.id]?.version !== 2)) {
  throw new Error('请先采集本批菜单的实际页面');
}
const { definitions, coverage } = buildCatalog(selected, inspection, { remaining });
const runtime = await readFile(new URL('./runtime.cjs', import.meta.url), 'utf8');
const origin = new URL(process.argv[2] || '');
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port) {
  throw new Error('请指定 JMOM 当前桌面服务的本地端口');
}
async function request(route, method = 'GET', body) {
  const response = await fetch(new URL(route, origin), {
    method, signal: AbortSignal.timeout(20000),
    ...(body instanceof FormData ? { body } : body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  });
  const payload = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(`${method} ${route} HTTP ${response.status}: ${payload?.message}`);
  return payload;
}

const catalog = await request('/api/scenarios');
const allCases = [...catalog.scenarios, ...catalog.archivedScenarios];
const db = new DatabaseSync(path.join(root, '.autotest-studio/project.sqlite'), { readOnly: true });
const existingKey = 'jmom-barcode-report-scan-list';
let existingId;
try {
  db.exec('PRAGMA busy_timeout = 5000');
  existingId = db.prepare('SELECT id FROM scenarios WHERE key = ?').get(existingKey)?.id;
  for (const table of ['runs', 'test_plan_runs']) {
    if (db.prepare(`SELECT id FROM ${table} WHERE status IN ('queued', 'running') LIMIT 1`).get()) {
      throw new Error('项目仍有执行任务，请在任务结束后导入');
    }
  }
} finally {
  db.close();
}
if (catalog.project.name !== 'JMOM' || !existingId || !allCases.some((item) => item.id === existingId && item.key === existingKey)) {
  throw new Error('指定的桌面服务未打开当前 JMOM 项目');
}

const stateFile = path.join(root, '.autotest-studio', `${batch}-import.json`);
const state = await json(stateFile).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  return { cases: {}, plans: {} };
});
const persist = () => writeFile(stateFile, JSON.stringify(state, null, 2) + '\n');
if (!state.backup) {
  const backup = path.resolve(root, '..', '_backups', `JMOM-before-${remaining ? 'remaining' : 'operations'}-${new Date().toISOString().replaceAll(':', '-')}`);
  const dbRelative = '.autotest-studio/project.sqlite';
  const dbSnapshot = path.join(backup, dbRelative);
  // Only cases, default data and project metadata are changed by this import.
  await snapshotSqliteFile(path.join(root, dbRelative), dbSnapshot);
  for (const entry of ['.autotest-studio/project.json', 'cases', 'data']) {
    await cp(path.join(root, entry), path.join(backup, entry), { recursive: true, errorOnExist: true, force: false });
  }
  if ((await stat(dbSnapshot)).size < 1000) throw new Error('项目备份文件无效');
  state.backup = backup;
  await persist();
}

const byKey = new Map(allCases.map((item) => [item.key, item]));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const cases = [];
for (const definition of definitions) {
  const { key, action } = definition;
  let stored = byKey.get(key);
  const created = !stored;
  const data = datasetFor(action);
  if (!stored) {
    stored = await request('/api/scenarios', 'POST', {
      key, name: definition.title, module: definition.directory, description: definition.description,
      priority: ['blocked', 'integration'].includes(action) ? 'P3' : 'P2',
      ...(data ? { dataSchema: data.schema } : {})
    });
    state.cases[key] = { id: stored.id };
    await persist();
  }
  const owned = state.cases[key];
  if (owned?.id === stored.id && owned.scriptHash && definition.inlineField && !stored.archived &&
      stored.name === definition.title && stored.module === definition.directory) {
    const priorDescription = definition.description.replace(
      `点击「新增」，核对清空表单提示并点击「取消」。\n预期：提示关闭，原表单仍可使用，字段「${definition.inlineField}」保持可见。`,
      '点击「新增」，检查出现的业务表单，再关闭或取消。\n预期：新增表单可见，取消后退出编辑。'
    );
    if (stored.description === priorDescription && stored.description !== definition.description &&
        hash((await request(`/api/scenarios/${key}/script`)).content) === owned.scriptHash) {
      stored = await request(`/api/scenarios/${key}`, 'PUT', { description: definition.description });
    }
  }
  if (owned?.id === stored.id && !stored.archived &&
      stored.name === definition.title && stored.module === definition.directory && stored.description === definition.description) {
    const hint = data ? `/* @autotest-data-schema ${JSON.stringify(data.schema)} */\n` : '';
    const content = `${hint}${runtime}\nregisterCase(${JSON.stringify(definition)});\n`;
    const desiredHash = hash(content);
    let currentHash;
    if (stored.scriptEntry && owned.scriptHash !== desiredHash) {
      currentHash = hash((await request(`/api/scenarios/${key}/script`)).content);
    }
    if ((!stored.scriptEntry && !owned.complete) || (currentHash && currentHash === owned.scriptHash)) {
      const script = await request(`/api/scenarios/${key}/script`, 'PUT', { fileName: `${key}.spec.js`, content });
      stored = { ...stored, scriptEntry: script.scriptEntry };
      const resolved = resolveScenarioScriptPath({ workspaceRoot: path.resolve('.'), dataDir: root, scriptEntry: script.scriptEntry });
      const relative = path.relative(path.join(root, 'cases'), resolved);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`脚本路径未落在 JMOM/cases：${key}`);
      owned.scriptHash = desiredHash;
      await persist();
    } else if (currentHash === desiredHash) {
      owned.scriptHash = desiredHash;
      await persist();
    }
    if (data && !owned.complete) {
      const current = await request(`/api/scenarios/${key}/datasets`);
      if (!current.length) {
        const form = new FormData();
        form.append('name', 'JMOM 默认数据');
        form.append('makeDefault', 'true');
        form.append('file', new Blob(['\uFEFF' + data.csv], { type: 'text/csv' }), `${action}-default.csv`);
        await request(`/api/scenarios/${key}/datasets`, 'POST', form);
      }
    }
    owned.complete = true;
    await persist();
  }
  byKey.set(key, stored);
  cases.push({ key, id: stored.id, action, directory: definition.directory, status: created ? 'installed' : 'preserved' });
  if (remaining && cases.length % 100 === 0) console.log(`用例已处理 ${cases.length}/${definitions.length}`);
}

const sectionNames = new Set(menu.map((item) => item.segments[0]));
const latestCatalog = await request('/api/scenarios');
const previousPaths = latestCatalog.directoryOrder || [];
let orderedPaths = [
  ...previousPaths.filter((directory) => !sectionNames.has(directory.split(' / ')[0])),
  ...menu.map((item) => item.segments.join(' / ')),
  ...previousPaths.filter((directory) => sectionNames.has(directory.split(' / ')[0]))
];
if (remaining) {
  const liveMenu = await json(path.join(output, 'all-menu.json'));
  const importedPaths = new Set([...previousPaths, ...latestCatalog.scenarios.map((item) => item.module)]);
  orderedPaths = [...liveMenu.map((item) => item.segments.join(' / ')).filter((directory) => importedPaths.has(directory)), ...previousPaths];
}
const paths = [...new Set(orderedPaths)];
if (JSON.stringify(previousPaths) !== JSON.stringify(paths)) {
  await request('/api/settings/scenario-directories', 'PUT', { paths });
}

const existingPlans = (await request('/api/test-plans')).testPlans;
const planSections = filter && selected[0].id === filter ? [] : [...new Set(selected.map((item) => item.segments[0]))];
for (const section of planSections) {
  const items = definitions.filter((entry) => entry.segments[0] === section && !entry.pending && !entry.blocked)
    .map((entry) => byKey.get(entry.key)).filter((item) => !item.archived && item.scriptEntry)
    .map((item) => ({ scenarioId: item.id, datasetId: null }));
  const chunkSize = Math.ceil(items.length / Math.max(1, Math.ceil(items.length / 200)));
  const chunks = chunkSize ? Array.from({ length: Math.ceil(items.length / chunkSize) }, (_, index) =>
    items.slice(index * chunkSize, (index + 1) * chunkSize)) : [];
  for (const [index, chunk] of chunks.entries()) {
    if (!chunk.length) continue;
    const sectionKey = chunks.length === 1 ? section : `${section} ${index + 1}`;
    const name = `JMOM－${section}回归${chunks.length > 1 ? `（${index + 1}/${chunks.length}）` : ''}`;
    const description = `按 JMOM 菜单顺序执行${section}下的页面、条件查询和可安全验证的业务入口。`;
    const existing = existingPlans.find((plan) => plan.name === name || plan.id === state.plans[sectionKey]);
    if (existing) {
      // Migrate the first barcode plan only if it still matches the exact initial generated plan.
      const requiredId = byKey.get('jmom-1706-required')?.id;
      const prior = chunk.filter((item) => item.scenarioId !== requiredId);
      if (section === '条码管理' && requiredId && existing.id === state.plans[sectionKey] &&
          existing.name === name && existing.description === description && existing.environment === 'test' &&
          existing.executionMode === 'headless' && JSON.stringify(existing.items) === JSON.stringify(prior) &&
          prior.length !== chunk.length) {
        await request(`/api/test-plans/${existing.id}`, 'PUT', { items: chunk });
      }
      continue;
    }
    const plan = await request('/api/test-plans', 'POST', {
      name, description, environment: 'test', executionMode: 'headless', items: chunk
    });
    state.plans[sectionKey] = plan.id;
    await persist();
  }
}

const reportDir = path.join(root, 'reports', batch);
await mkdir(reportDir, { recursive: true });
const filename = filter || '全量';
await writeFile(path.join(reportDir, `导入清单-${filename}.json`), JSON.stringify({ cases, coverage, plans: state.plans }, null, 2));
console.log({ plans: state.plans, total: cases.length, installed: cases.filter((item) => item.status === 'installed').length, backup: state.backup });
