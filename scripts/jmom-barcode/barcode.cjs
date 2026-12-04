const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const INTERVAL_MS = 1000;
const RESULT_TIMEOUT_MS = 12000;
const selectionFields = ['车间名称', '产线名称', '工序名称', '工单号'];
const optionalFields = ['计划生产日期', '任务单号'];
const requiredFields = [...selectionFields, 'SN'];
const columns = [...requiredFields, ...optionalFields];

function isPlanDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseBarcodeRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('请上传包含 SN 的测试数据');
  let selection;
  const seen = new Set();
  const serials = rows.map((row, index) => {
    const values = Object.fromEntries(columns.map(key => [key, String(row?.[key] ?? '').trim()]));
    for (const key of requiredFields) {
      if (!values[key]) throw new Error(`数据第 ${index + 1} 行缺少 ${key}`);
    }
    if (values.计划生产日期 && !isPlanDate(values.计划生产日期)) {
      throw new Error(`数据第 ${index + 1} 行的计划生产日期必须是有效的 YYYY-MM-DD`);
    }
    selection ??= Object.fromEntries([...selectionFields, ...optionalFields].filter(key => values[key]).map(key => [key, values[key]]));
    if ([...selectionFields, ...optionalFields].some(key => (selection[key] || '') !== values[key])) {
      throw new Error(`数据第 ${index + 1} 行与首行的报工条件不一致`);
    }
    if (/[\r\n]/.test(values.SN) || seen.has(values.SN)) throw new Error(`数据第 ${index + 1} 行的 SN 重复或包含换行`);
    seen.add(values.SN);
    return values.SN;
  });
  return { selection, serials };
}

async function submitSerials(serials, submit, { pause = delay, results = [] } = {}) {
  for (const [index, sn] of serials.entries()) {
    let outcome;
    try {
      outcome = await submit(sn, index);
    } catch (error) {
      outcome = { status: 'unknown', message: error.message };
    }
    results.push({ row: index + 1, sn, ...outcome });
    if (outcome.status === 'unknown' || outcome.status === 'blocked') break;
    if (index + 1 < serials.length) await pause(Math.max(0, INTERVAL_MS - outcome.elapsedMs));
  }
  return results;
}

function exact(value) {
  return new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
}

const button = (scope, name) => scope.locator('button:visible').filter({
  hasText: new RegExp(`^\\s*${[...name].map(char => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')}\\s*$`)
});
const areaTitle = page => page.locator('.design-header-title-text:visible');
const scanInput = page => page.locator('.collect-sn-content input.native-scan-input:visible');
const processRadio = (page, name) => page.locator('.process-content .el-radio:visible, .process-checkbox .el-radio:visible')
  .filter({ has: page.locator('.el-radio__label').filter({ hasText: exact(name) }) });
const workOrderCard = page => page.locator('.work-order-content:visible');
const field = (scope, name) => scope.locator('.el-form-item').filter({
  has: scope.page().locator('label').filter({ hasText: exact(name) })
});
const workOrderInput = page => field(workOrderCard(page), '工单号').locator('input:visible');
const taskOrderInput = page => field(workOrderCard(page), '任务单号').locator('input:visible');
const dialog = (page, name) => page.locator('.el-dialog:visible').filter({
  has: page.locator('.el-dialog__title').filter({ hasText: exact(name) })
});

async function verifySelectedOperation(page, expect, name) {
  const route = page.locator('.vxe-table--main-wrapper:visible').filter({
    has: page.locator('thead th').filter({ hasText: exact('主线工序') })
  });
  const routeRows = route.locator('tbody .vxe-body--row:visible');
  await expect(routeRows.first(), '选定工单后必须加载工艺路线').toBeVisible({ timeout: 12000 });
  const operations = await route.evaluate(table => {
    const headers = [...table.querySelectorAll('thead th')];
    const index = headers.findIndex(cell => cell.textContent.trim() === '主线工序');
    return [...table.querySelectorAll('tbody .vxe-body--row')]
      .map(row => row.cells[index]?.textContent.trim())
      .filter(Boolean);
  });
  if (!operations.includes(name)) {
    throw new Error(`工单工艺路线不包含「${name}」；实际主线工序：${operations.join('、') || '无'}`);
  }
  await expect(processRadio(page, name), `选定工单后必须仍选中「${name}」`).toHaveAttribute('aria-checked', 'true', { timeout: 10000 });
}

async function loginAndOpen(page, env) {
  const { AUTOTEST_BASE_URL: base, AUTOTEST_USERNAME: username, AUTOTEST_PASSWORD: password } = env;
  if (!base || !username || !password) throw new Error('请在当前 JMOM 环境配置 AUTOTEST_USERNAME / AUTOTEST_PASSWORD');
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('用户名', { exact: true }).fill(username);
  await page.getByPlaceholder('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await page.waitForFunction(() => document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header?.length > 2);
  const target = new URL(base);
  target.hash = '/iMES6/DesktopReportWork/Index?code=S20250032';
  await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  await scanInput(page).waitFor();
}

async function chooseAreaField(page, expect, area, placeholder, value) {
  const input = area.getByPlaceholder(placeholder, { exact: true });
  await input.click();
  const popup = page.locator('.el-select-dropdown:visible').filter({
    has: page.getByPlaceholder('输入关键字搜索', { exact: true })
  });
  await popup.getByPlaceholder('输入关键字搜索', { exact: true }).fill(value);
  await button(popup, '搜索').click();
  // The dropdown columns are 区域编码, 区域名称, 区域类型.
  const options = popup.locator('.el-select-dropdown__item.wrapper-row:visible .cell:nth-child(2)')
    .filter({ hasText: exact(value) });
  await expect(options, `${placeholder}：${value} 必须唯一匹配`).toHaveCount(1, { timeout: 12000 });
  await options.click();
  await expect(popup).toBeHidden();
  await expect(input).toHaveValue(value);
}

async function chooseContext(page, expect, selection) {
  await areaTitle(page).click();
  const area = dialog(page, '区域信息');
  await chooseAreaField(page, expect, area, '请选择车间', selection.车间名称);
  await chooseAreaField(page, expect, area, '请选择区域名称', selection.产线名称);
  await button(area, '确定').click();
  await expect(area).toBeHidden();
  await expect(areaTitle(page)).toHaveText(exact(selection.产线名称));
  const operation = processRadio(page, selection.工序名称);
  await expect(operation, '工序必须唯一匹配').toHaveCount(1, { timeout: 12000 });
  await operation.click();
  await expect(operation).toHaveAttribute('aria-checked', 'true');

  await button(workOrderCard(page), '选择').click();
  const picker = dialog(page, '生产总览');
  const queryForm = picker.locator('form:visible').filter({
    has: button(page, '查询')
  });
  const query = queryForm.getByPlaceholder('请输入工单号', { exact: true });
  const datePlaceholder = '请选择计划生产日期';
  const date = queryForm.getByPlaceholder(datePlaceholder, { exact: true });
  if (await date.inputValue()) {
    await date.hover();
    await queryForm.locator('.el-date-editor').filter({
      has: page.getByPlaceholder(datePlaceholder, { exact: true })
    }).locator('.el-icon-circle-close').click();
  }
  await query.fill(selection.工单号);
  await expect(date, '查询工单前必须清空计划生产日期').toHaveValue('');
  await button(queryForm, '查询').click();
  let order = picker.locator('.vxe-table--main-wrapper .vxe-body--row:visible').filter({
    has: page.locator('.vxe-cell').filter({ hasText: exact(selection.工单号) })
  });
  if (selection.任务单号) {
    order = order.filter({ has: page.locator('.vxe-cell').filter({ hasText: exact(selection.任务单号) }) });
  }
  await expect(order, '工单号必须唯一匹配').toHaveCount(1, { timeout: 15000 });
  const toggle = order.locator('.vxe-cell--checkbox, .vxe-checkbox--icon, .vxe-radio--icon').first();
  if (await toggle.isVisible()) await toggle.click();
  else await order.click();
  await button(picker, '确定').click();
  await expect(picker).toBeHidden();
  await expect(workOrderInput(page)).toHaveValue(selection.工单号);
  if (selection.任务单号) await expect(taskOrderInput(page)).toHaveValue(selection.任务单号);
  await verifySelectedOperation(page, expect, selection.工序名称);
}

const scanEnabled = page => field(page.locator('.collect-sn-content'), '是否扫码提交').locator('.el-switch:visible');

// Track only fresh UI feedback; an old success toast must not confirm another SN.
async function observeFeedback(page) {
  return page.evaluateHandle(() => {
    const selectors = '.el-message, .el-notification, .el-message-box, .collect-sn-content .el-alert, .collect-sn-content .el-tab-pane';
    const read = node => node.textContent.trim().replace(/\s+/g, ' ');
    const previous = new Map([...document.querySelectorAll(selectors)].map(node => [node, read(node)]));
    const messages = [];
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll(selectors)) {
        const text = read(node);
        if (!text || !node.getClientRects().length || text === previous.get(node)) continue;
        messages.push(text);
        previous.set(node, text);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    return { messages, observer };
  });
}

function scanOutcome(messages) {
  const uncertain = messages.find(text => /网络|超时|断开|连接失败|服务(?:器|端)|接口(?:异常|错误|失败)|系统(?:异常|错误)|HTTP\s*[45]\d{2}|Network Error|Failed to fetch/i.test(text));
  if (uncertain) return { status: 'unknown', message: uncertain };
  const rejection = messages.find(text => /(?:SN|序列号|条码|工单|工序|物料|产线).{0,80}(?:已报工|已过站|重复|无效|不存在|未找到|未满足|未通过|不匹配|不属于|不允许|不能为空)|请先选择.{0,20}(?:工序|工单|区域|产线)/i.test(text));
  if (rejection) return { status: 'rejected', message: rejection };
  const failure = messages.find(text => /失败|错误|异常|不能|不允许/.test(text));
  if (failure) return { status: 'unknown', message: failure };
  const success = messages.find(text => /(?:报工|过站|采集|条码处理)成功|^成功[！!。]?$/.test(text));
  if (success) return { status: 'accepted', message: success };
  return null;
}

async function submitSerial(page, expect, selection, sn) {
  const input = scanInput(page);
  let feedback;
  try {
    await expect(areaTitle(page)).toHaveText(exact(selection.产线名称));
    await expect(processRadio(page, selection.工序名称)).toHaveAttribute('aria-checked', 'true');
    await expect(workOrderInput(page)).toHaveValue(selection.工单号);
    if (selection.任务单号) await expect(taskOrderInput(page)).toHaveValue(selection.任务单号);
    await expect(scanEnabled(page), '页面必须开启扫码提交').toHaveAttribute('aria-checked', 'true');
    await input.fill(sn);
    await expect(input).toHaveValue(sn);
    feedback = await observeFeedback(page);
  } catch (error) {
    return { status: 'blocked', message: error.message };
  }
  try {
    await input.press('Enter');
    const submittedAt = new Date().toISOString();
    const started = performance.now();
    let result;
    try {
      await expect.poll(async () => {
        result = scanOutcome(await feedback.evaluate(state => state.messages));
        return result?.status;
      }, { timeout: RESULT_TIMEOUT_MS, intervals: [50, 100, 200] }).toBeDefined();
    } catch {
      result = { status: 'unknown', message: '未收到本次提交的明确反馈；该 SN 可能已报工，请人工核对' };
    }
    return { ...result, submittedAt, elapsedMs: Math.floor(performance.now() - started) };
  } finally {
    await feedback.evaluate(state => state.observer.disconnect()).catch(() => {});
    await feedback.dispose().catch(() => {});
  }
}

module.exports = { columns, requiredFields, parseBarcodeRows, submitSerials, loginAndOpen, chooseContext, scanOutcome, submitSerial };
