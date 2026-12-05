import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { environmentExecutionContext } from '../../server/platform/environment-context.mjs';
import { buildCatalog } from './catalog.mjs';
import runtime from './runtime.cjs';

const root = path.resolve('projects/JMOM');
const remaining = process.argv.includes('--remaining');
const batch = remaining ? 'jmom-remaining' : 'jmom-operations';
const input = path.join(root, 'tmp', batch);
const output = path.join(root, 'reports', batch);
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const menu = await json(path.join(input, 'menu.json'));
const inspection = await json(path.join(input, 'inspection.json'));
const [target = remaining ? '品质管理' : '条码管理', actions = 'open,query,empty,reset,add-form,required'] =
  process.argv.slice(2).filter((value) => !value.startsWith('--'));
const targets = new Set(target.split(','));
const selection = menu.filter((item) => targets.has('全量') || targets.has(item.segments[0]) || targets.has(item.id));
const { definitions } = buildCatalog(selection, inspection, { remaining });
const actionFilter = new Set(actions.split(','));
const entries = definitions.filter((entry) => actionFilter.has(entry.action));
if (!entries.length) throw new Error('没有可以验证的用例');

const db = new DatabaseSync(path.join(root, '.autotest-studio/project.sqlite'), { readOnly: true });
let environment;
try {
  db.exec('PRAGMA busy_timeout = 5000');
  environment = db.prepare('SELECT * FROM environments WHERE is_default = 1').get();
} finally {
  db.close();
}
const { username, password } = environmentExecutionContext(environment);
const group = path.join(output, `执行-${targets.size > 1 ? '抽检' : target}-${new Date().toISOString().replaceAll(':', '-')}`);
await mkdir(group, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const results = [];
let persisted = Promise.resolve();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await context.newPage();
  await runtime.signIn(login, { baseUrl: environment.base_url, username, password });
  const storageState = await context.storageState();
  await context.close();
  let position = 0;
  const run = async () => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    for (let entry; (entry = entries[position++]);) {
      const outcome = { key: entry.key, title: entry.title, directory: entry.directory };
      const capture = async () => {
        const screenshot = `${entry.key}.png`;
        await page.screenshot({ path: path.join(group, screenshot), timeout: 4000 });
        outcome.screenshot = screenshot;
      };
      try {
        Object.assign(outcome, await runtime.operation(page, entry, environment.base_url, {}, capture));
      } catch (error) {
        outcome.status = 'failed';
        outcome.reason = error.message.replace(/\x1B\[[0-9;]*m/g, '').slice(0, 1600);
        await capture().catch(() => {});
      }
      results.push(outcome);
      persisted = persisted.then(() => writeFile(path.join(group, '执行结果.json'), JSON.stringify(results, null, 2)));
      await persisted;
      console.log(`${results.length}/${entries.length}`, outcome.status, outcome.title,
        windowlessReason(outcome.reason));
    }
    await context.close();
  };
  await Promise.all(Array.from({ length: Math.min(2, entries.length) }, run));
} finally {
  await browser.close();
}
console.log({
  output: group, results: results.reduce((counts, result) => ({ ...counts, [result.status]: (counts[result.status] || 0) + 1 }), {})
});

function windowlessReason(reason) {
  return reason ? reason.split('\n')[0] : '';
}
