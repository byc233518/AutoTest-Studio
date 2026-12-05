import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { environmentExecutionContext } from '../../server/platform/environment-context.mjs';

const root = path.resolve('projects/JMOM');
const remaining = process.argv.includes('--remaining');
const output = path.join(root, 'tmp', remaining ? 'jmom-remaining' : 'jmom-operations');
const menuPath = path.join(output, 'menu.json');
const operations = ['条码管理', '仓库管理', '生产管理'];
const database = new DatabaseSync(path.join(root, '.autotest-studio', 'project.sqlite'), { readOnly: true });
database.exec('PRAGMA busy_timeout = 5000');
const environment = database.prepare('SELECT * FROM environments WHERE is_default = 1').get();
const coveredPaths = remaining ? database.prepare(`
  SELECT DISTINCT module FROM scenarios WHERE COALESCE(archived_at, '') = '' AND script_entry <> ''
`).all().map(({ module }) => module) : [];
database.close();
const credentials = environmentExecutionContext(environment);
const browser = await chromium.launch({ channel: 'chrome' });
const sanitize = (sample) => {
  if (sample.frames?.length) sample.frames = ['iframe'];
  if (sample.microApps) sample.microApps = sample.microApps.map((name) => /^[\w-]{1,32}$/.test(name) ? name : 'iframe');
  return sample;
};

async function inspect(page) {
  return page.evaluate(() => {
    const readable = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      return !!(rect.width && rect.height && getComputedStyle(element).visibility !== 'hidden');
    };
    const distinct = (values) => [...new Set(values.filter(Boolean))];
    const collect = (selector, project) => distinct([...document.querySelectorAll(selector)]
      .filter(visible).map(project)).slice(0, 45);
    const business = (node) => visible(node) && !node.closest('.el-dialog__wrapper, .el-drawer__wrapper, .el-dropdown-menu, .el-message-box__wrapper');
    const main = [...document.querySelectorAll('.vxe-table--main-wrapper, .el-table')].filter(business);
    const tables = main.slice(0, 6).map((table) => {
      const headers = [...table.querySelectorAll('thead tr')].at(-1)?.querySelectorAll('th') || [];
      return [...headers].map((node) => readable(node.querySelector('.vxe-cell--title, .cell')?.firstChild?.textContent || node.textContent).replace(/\s*无数据$/, ''));
    });
    const queryInputs = [...document.querySelectorAll('input[placeholder]')].filter((node) =>
      business(node) && !!node.placeholder && !node.readOnly && !node.disabled
      && !['checkbox', 'radio', 'hidden', 'file'].includes(node.type));
    const queryButtons = [...document.querySelectorAll('button')].filter(business).map((node) => readable(node.innerText));
    const shell = document.querySelector('.d2-theme-container-main-body');
    const frames = [...document.querySelectorAll('iframe')].filter((frame) =>
      business(frame) && frame.getAttribute('src') && frame.getAttribute('src') !== 'about:blank');
    return {
      version: 2,
      actualRoute: location.hash.slice(1),
      tab: collect('.d2-multiple-page-control .is-active, .el-tabs__item.is-active', (node) => readable(node.textContent)),
      filters: collect('input:not([type="checkbox"]):not([type="radio"]), textarea', (node) => {
        return node.placeholder || readable(node.closest('.el-form-item')?.querySelector('label')?.textContent);
      }),
      buttons: collect('button, [role="button"]', (node) => readable(node.innerText)),
      headers: collect('thead th', (node) => readable(node.textContent)),
      labels: collect('.el-form-item label, .design-header-title-text', (node) => readable(node.textContent)),
      empty: collect('.el-table__empty-text, .vxe-table--empty-content', (node) => readable(node.textContent)),
      errors: collect('.el-message--error, .el-notification__content, .page-error, .el-result__title', (node) => readable(node.textContent)),
      microApps: collect('micro-app, iframe', (node) => node.getAttribute('name') || node.tagName),
      frames: frames.length ? ['iframe'] : [],
      pageNotFound: /404 page not found/i.test(shell?.innerText || '') && ![...shell.querySelectorAll('thead, .el-form-item, .el-switch')].some(visible),
      unavailable: /找不到该报表|报表状态为不可用|页面不存在|页面未找到/.test(document.body.innerText),
      queryInputs: distinct(queryInputs.map((node) => node.placeholder)),
      queryButtons: distinct(queryButtons),
      tables
    };
  });
}

try {
  await mkdir(output, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const home = await context.newPage();
  await home.goto(environment.base_url, { waitUntil: 'domcontentloaded' });
  await home.getByPlaceholder('用户名', { exact: true }).fill(credentials.username);
  await home.getByPlaceholder('密码', { exact: true }).fill(credentials.password);
  await home.getByRole('button', { name: /^登\s*录$/ }).click();
  await home.waitForFunction(() => document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header?.length > 2);
  const allMenus = await home.evaluate(() => {
    const results = [];
    function walk(node, ancestors = []) {
      const title = String(node.title || '').trim();
      if (!title) return;
      const segments = [...ancestors, title];
      if (node.children?.length) node.children.forEach((child) => walk(child, segments));
      else results.push({ id: String(node.id), segments, route: node.path, target: node.target, app: node.AppCode });
    }
    document.querySelector('#app').__vue__.$store.state.d2admin.menu.header.forEach((node) => walk(node));
    return results;
  });
  let menus;
  if (remaining) {
    await writeFile(path.join(output, 'all-menu.json'), JSON.stringify(allMenus, null, 2));
    const previous = await readFile(menuPath, 'utf8').then(JSON.parse).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const retained = new Set((process.argv.includes('--fresh') ? [] : previous).map((menu) => menu.id));
    const covered = new Set(coveredPaths);
    menus = allMenus.filter((menu) => {
      if (menu.segments[0] === '首页' || menu.id === '873412722339909' || !menu.id || /^(undefined|null)$/.test(menu.id)) return false;
      return retained.has(menu.id) || !covered.has(menu.segments.join(' / '));
    });
  } else {
    menus = allMenus.filter((menu) => operations.includes(menu.segments[0]));
  }
  await writeFile(menuPath, JSON.stringify(menus, null, 2));
  const roots = Object.groupBy(menus, (menu) => menu.segments[0]);
  console.log(Object.fromEntries(Object.entries(roots).map(([name, entries]) => [name, entries.length])));
  if (process.argv.includes('--menus')) {
    if (!process.argv.includes('--summary')) {
      console.log(menus.map(({ id, segments, route }) => [id, segments.join(' / '), route].join('\t')).join('\n'));
    }
  } else {
    const inspectionPath = path.join(output, 'inspection.json');
    const saved = JSON.parse(await readFile(inspectionPath, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    }));
    for (const sample of Object.values(saved)) sanitize(sample);
    const filter = process.argv.slice(2).find((value) => !value.startsWith('--'));
    const selected = menus.filter((menu) =>
      (!filter || menu.segments[0] === filter || menu.id === filter) &&
      (saved[menu.id]?.version !== 2 || saved[menu.id]?.blocked || saved[menu.id]?.route !== menu.route ||
       process.argv.includes('--refresh') ||
       (process.argv.includes('--retry') && (!saved[menu.id]?.filters?.some((text) => text !== '请选择') &&
         !saved[menu.id]?.headers?.some((text) => text !== '序号')))));
    let cursor = 0;
    let persistence = Promise.resolve();
    async function scan() {
      const page = await context.newPage();
      for (let menu; (menu = selected[cursor++]);) {
      try {
        if (!menu.route?.startsWith('/') || menu.route === '/' || menu.route.startsWith('//')) throw new Error('无可用站内业务路由');
        const url = new URL(environment.base_url);
        url.hash = menu.route;
        // Use a fresh document so previous page controls cannot be mistaken for this page.
        await page.goto('about:blank');
        await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page.waitForFunction(() => {
          const shell = document.querySelector('#app')?.__vue__?.$store?.state?.d2admin;
          return shell?.menu?.header?.length > 2;
        }, null, { timeout: 15000 });
        await page.waitForFunction(() => {
          const candidates = document.querySelectorAll('thead th, .el-form-item, .design-header-title-text, .el-result, .el-empty, .page-error, .native-scan-input, input[placeholder], iframe[src]');
          return [...candidates].some((node) => node.getBoundingClientRect().height && !['序号', ''].includes(node.placeholder || node.getAttribute('src') || node.textContent.trim()));
        }, null, { timeout: process.argv.includes('--retry') ? 12000 : 6500 }).catch(() => {});
        await page.locator('.el-loading-mask:visible').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
        // Some report schemas are applied after the table shell is mounted.
        await page.waitForTimeout(900);
        saved[menu.id] = { ...menu, ...await inspect(page) };
      } catch (error) {
        if (!saved[menu.id] || saved[menu.id].blocked) {
          saved[menu.id] = { ...menu, version: 2, blocked: String(error.message).split('\n')[0] };
        }
      }
      persistence = persistence.then(() => writeFile(inspectionPath, JSON.stringify(saved, null, 2)));
      await persistence;
      const sample = saved[menu.id];
      console.log(menu.id, menu.segments.at(-1), sample.blocked || `${sample.headers?.length || 0} 列, ${sample.filters?.length || 0} 输入`);
      }
      await page.close();
    }
    await Promise.all(Array.from({ length: Math.min(remaining && !process.argv.includes('--retry') ? 4 : 2, selected.length) }, scan));
    if (!selected.length) await writeFile(inspectionPath, JSON.stringify(saved, null, 2));
  }
} finally {
  await browser.close();
}
