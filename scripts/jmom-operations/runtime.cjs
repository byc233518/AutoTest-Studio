const { expect, test } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { randomBytes } = require('node:crypto');

const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const exact = (value) => new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
const buttons = (scope, label) => scope.locator('button:visible').filter({ hasText: exact(label) });
const input = (page, value) => page.getByPlaceholder(value, { exact: true }).and(page.locator(':visible'));
const wrappers = '.vxe-table--main-wrapper:visible, .el-table:visible';
const emptyState = '.vxe-table--empty-content:visible, .vxe-table--empty-placeholder:visible, .el-table__empty-text:visible, .el-empty:visible';
const dialogSelector = '.el-dialog:visible,.el-drawer:visible';
const unavailable = /找不到该报表|报表状态为不可用|页面不存在|页面未找到/;

async function signIn(page, { baseUrl, username, password }) {
  if (!baseUrl || !username || !password) {
    throw new Error('请在项目环境选择 JMOM，并维护 AUTOTEST_USERNAME 和 AUTOTEST_PASSWORD');
  }
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await input(page, '用户名').fill(username);
  await input(page, '密码').fill(password);
  await page.getByRole('button', { name: /^登\s*录/ }).click();
  await page.waitForFunction(() => document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header?.length > 2);
}

function pageUrl(baseUrl, route) {
  if (!route?.startsWith('/') || route === '/' || route.startsWith('//')) return null;
  const url = new URL(baseUrl);
  url.hash = route;
  return url;
}

async function assertMenu(page, id, route) {
  await page.waitForFunction(({ id, route }) => {
    const nodes = document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header;
    function matches(items = []) {
      return items.some((item) => String(item.id) === id && item.path === route || matches(item.children));
    }
    return !!nodes && matches(nodes);
  }, { id, route }, { timeout: 12000 });
}

async function settle(page) {
  await page.locator('.el-loading-mask:visible').first().waitFor({ state: 'hidden', timeout: 12000 });
}

async function verifyPage(page, entry) {
  const observed = await page.waitForFunction(({ evidence }) => {
    const visible = (node) => {
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden';
    };
    const text = (node) => String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
    const has = (selector, permitted, getValue = text) => permitted.length && [...document.querySelectorAll(selector)]
      .some((node) => visible(node) && permitted.includes(getValue(node)));
    const header = (node) => {
      const title = node.querySelector('.vxe-cell--title,.cell');
      return String(title?.firstChild?.textContent || text(node)).replace(/\s+/g, ' ').trim().replace(/\s*无数据$/, '');
    };
    if (/找不到该报表|报表状态为不可用|页面不存在|页面未找到/.test(document.body.innerText)) return 'unavailable';
    return has('thead th', evidence.headers, header) ||
      has('input,textarea', evidence.inputs, (node) => node.placeholder) ||
      has('.el-form-item label, .design-header-title-text, .el-tabs__item.is-active, .el-switch__label, span, label', evidence.labels) ||
      (evidence.frame?.length && [...document.querySelectorAll('iframe[src]')].some((frame) =>
        visible(frame) && frame.getAttribute('src') !== 'about:blank')) ||
      has('button', evidence.buttons) ? 'ready' : false;
  }, { evidence: entry.evidence }, { timeout: 14000 });
  expect(await observed.jsonValue(), '应显示业务区').toBe('ready');
  await settle(page);
}

async function findTable(page, query) {
  const tables = page.locator(wrappers);
  let match;
  await expect.poll(async () => {
    const columnSets = await tables.evaluateAll((nodes) => nodes.map((node) => {
      const headers = [...node.querySelectorAll('thead tr')].at(-1)?.querySelectorAll('th') || [];
      return [...headers].map((cell) => {
        const title = cell.querySelector('.vxe-cell--title,.cell');
        return String(title?.firstChild?.textContent || cell.textContent).replace(/\s+/g, ' ').trim().replace(/\s*无数据$/, '');
      });
    }));
    const index = columnSets.findIndex((columns) =>
      columns.includes(query.column) && query.tableHeaders.every((header) => columns.includes(header)));
    if (index < 0) return false;
    match = { table: tables.nth(index), columnIndex: columnSets[index].indexOf(query.column) };
    return true;
  }, { timeout: 8000, message: `定位包含「${query.column}」的业务列表` }).toBe(true);
  const rows = match.table.locator('tbody > tr.vxe-body--row, tbody > tr.el-table__row');
  return { ...match, rows, cells: rows.locator(`td:nth-child(${match.columnIndex + 1})`) };
}

async function onSearch(page, field, button, value, rows) {
  const before = await rows.allTextContents();
  await field.fill(value);
  const response = page.waitForResponse((res) => {
    const req = res.request();
    return ['xhr', 'fetch'].includes(req.resourceType()) &&
      (req.url().includes(encodeURIComponent(value)) || (req.postData() || '').includes(value));
  }, { timeout: 6500 }).catch(() => null);
  await button.click();
  const result = await response;
  await settle(page);
  if (result) {
    expect(result.ok(), `查询请求应成功，HTTP ${result.status()}`).toBe(true);
    const payload = await result.json().catch(() => null);
    expect(payload?.success === false || payload?.Success === false || payload?.succeeded === false, '查询不应返回业务错误').toBe(false);
  } else {
    expect(JSON.stringify(await rows.allTextContents()) !== JSON.stringify(before), '未观察到带查询值的业务请求或列表变化').toBe(true);
  }
}

async function verifyAddForm(page, entry) {
  if (entry.inlineField) {
    const field = page.locator('.el-form-item label:visible').filter({ hasText: exact(entry.inlineField) }).first();
    await expect(field).toBeVisible();
    await buttons(page, '新增').first().click();
    const prompt = page.locator('.el-message-box:visible').filter({ hasText: '即将清空表单数据' });
    await expect(prompt).toBeVisible();
    await buttons(prompt, '取消').click();
    await expect(prompt).toBeHidden();
    await expect(field).toBeVisible();
    return;
  }
  if (entry.id === '1706') {
    await buttons(page, '新增').first().click();
    for (const field of ['BcdType', 'Separator']) {
      const label = page.locator(`label[for="${field}"]:visible`);
      await expect(label).toBeVisible();
      if (entry.action === 'required') {
        await expect(label.locator('xpath=..')).toHaveClass(/\bis-required\b/);
      }
    }
    await buttons(page, '返回').last().click();
    const confirmation = page.locator('.el-message-box:visible').filter({ hasText: '您确定要返回吗' });
    await expect(confirmation).toBeVisible();
    await buttons(confirmation, '确认').click();
    await expect(page.locator('label[for="BcdType"]:visible')).toHaveCount(0);
    await expect(input(page, '请输入标签类型').first()).toBeVisible();
    return;
  }
  const dialogs = page.locator(dialogSelector);
  const count = await dialogs.count();
  await buttons(page, '新增').first().click();
  await expect(dialogs, '新增后应打开业务编辑表单').toHaveCount(count + 1, { timeout: 6000 });
  const opened = dialogs.last();
  await expect(opened.locator('input:not([type="hidden"]):visible, textarea:visible, .el-form-item:visible').first()).toBeVisible();
  const cancel = buttons(opened, '取消');
  if (await cancel.first().isVisible()) await cancel.first().click();
  else await opened.locator('.el-dialog__headerbtn,.el-drawer__close-btn').first().click();
  await expect(dialogs).toHaveCount(count);
}

async function operation(page, entry, baseUrl, data = {}, capture = async () => {}) {
  page.setDefaultTimeout(9000);
  const target = pageUrl(baseUrl, entry.route);
  // A fresh document keeps isolated operation pages from sharing open tabs and form state.
  if (target) {
    await page.goto('about:blank');
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 18000 });
    if (!entry.blocked) {
      await assertMenu(page, entry.id, entry.route);
      await expect.poll(() => new URL(page.url()).hash, { timeout: 12000 }).toBe(target.hash);
    }
  }
  if (entry.blocked) {
    if (target) await page.getByText(unavailable).first().waitFor({ timeout: 3000 }).catch(() => {});
    await capture('受阻现场');
    return { status: 'blocked', reason: entry.blocked };
  }

  await verifyPage(page, entry);
  if (entry.pending) {
    await capture('待联调入口');
    return { status: 'pending', reason: entry.pending };
  }
  if (entry.action === 'add-form' || entry.action === 'required') await verifyAddForm(page, entry);
  if (entry.query) {
    const field = input(page, entry.query.field).first();
    const prefix = String(data.prefix || 'ATP');
    expect(prefix, '唯一查询标识前缀').toMatch(/^[A-Za-z][A-Za-z0-9]{0,5}$/);
    const marker = (prefix + Date.now().toString(36).slice(-6) + randomBytes(2).toString('hex')).toUpperCase();
    if (entry.action === 'reset') {
      await findTable(page, entry.query);
      // The page can initialize its search form again when the first grid load completes.
      await expect(async () => {
        await field.fill(marker);
        await expect(field).toHaveValue(marker, { timeout: 750 });
      }).toPass({ timeout: 7000 });
      await buttons(page, '重置').first().click();
      await expect(field).toHaveValue('');
    } else {
      const { rows, cells, table } = await findTable(page, entry.query);
      const search = buttons(page, entry.query.button).first();
      if (entry.action === 'query') {
        const candidates = (await cells.allTextContents()).map(normalize);
        const configured = normalize(data.searchValue);
        const sample = configured && configured !== 'AUTO' ? configured :
          candidates.find((value) => value && value.length < 80 && !/^[-—]+$/.test(value));
        if (!sample) {
          await capture('无查询样本');
          return { status: 'blocked', reason: `当前列表「${entry.query.column}」没有可回查样本` };
        }
        await onSearch(page, field, search, sample, rows);
        await expect.poll(async () => {
          const values = (await cells.allTextContents()).map(normalize);
          return values.includes(sample) && values.every((value) => value.toLowerCase().includes(sample.toLowerCase()));
        }, { message: `返回的「${entry.query.column}」应符合查询条件` }).toBe(true);
      } else {
        await onSearch(page, field, search, marker, rows);
        await expect(rows, '无匹配条件应返回空列表').toHaveCount(0);
        // VXE renders its empty slot alongside the main header/body wrappers.
        const vxe = table.locator('xpath=ancestor-or-self::*[contains(concat(" ",normalize-space(@class)," ")," vxe-table ")][1]');
        const empty = await vxe.count() ? vxe.locator(emptyState) : table.locator(emptyState);
        await expect(empty.first()).toBeVisible();
      }
    }
  }
  await capture('业务结果');
  return { status: 'passed' };
}

function registerCase(entry) {
  test(entry.title, async ({ page }, testInfo) => {
    test.setTimeout(95000);
    const baseUrl = process.env.AUTOTEST_BASE_URL;
    let result;
    try {
      await signIn(page, { baseUrl, username: process.env.AUTOTEST_USERNAME, password: process.env.AUTOTEST_PASSWORD });
      const data = process.env.AUTOTEST_DATASET_PATH ?
        JSON.parse(await readFile(process.env.AUTOTEST_DATASET_PATH, 'utf8'))[0] || {} : {};
      result = await operation(page, entry, baseUrl, data, async (label) =>
        testInfo.attach(label, { body: await page.screenshot(), contentType: 'image/png' }));
    } catch (error) {
      const screenshot = await page.screenshot({ timeout: 4000 }).catch(() => null);
      if (screenshot) await testInfo.attach('异常现场', { body: screenshot, contentType: 'image/png' });
      throw error;
    }
    test.skip(result.status !== 'passed', result.reason);
  });
}

module.exports = { signIn, operation, registerCase };
