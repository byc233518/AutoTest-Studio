import { DatabaseSync } from 'node:sqlite';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { environmentExecutionContext } from '../../server/platform/environment-context.mjs';

const root = path.resolve('projects/JMOM');
const db = new DatabaseSync(path.join(root, '.autotest-studio/project.sqlite'), { readOnly: true });
const environment = db.prepare("SELECT * FROM environments WHERE key = 'test'").get();
db.close();
const credentials = environmentExecutionContext(environment);
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const routes = ['/ImsBu/Index', '/ImsSic/Index', '/ImsLocator/Index', '/ImsWorkcenter/Index', '/ImsDept/Index'];
const target = path.join(root, 'tmp/pilot-inspection');
await mkdir(target, { recursive: true });
try {
  await page.goto(environment.base_url, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('用户名', { exact: true }).fill(credentials.username);
  await page.getByPlaceholder('密码', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await page.waitForFunction(() => document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header?.length > 2);
  for (const route of process.argv[2] ? [process.argv[2]] : routes) {
    const name = route.split('/')[1];
    await page.goto(`${environment.base_url}/#${route}`, { waitUntil: 'domcontentloaded' });
    const add = page.locator('button:visible').filter({ hasText: /^新增$/ }).last();
    await add.waitFor({ timeout: 20000 });
    await page.waitForFunction(() => [...document.querySelectorAll('thead th')].filter(n => n.getBoundingClientRect().width).length >= 5);
    await page.locator('.el-loading-mask:visible').first().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    const list = await page.locator('body').innerText();
    await add.click();
    const dialog = page.locator('.el-dialog:visible, .el-drawer:visible').last();
    await dialog.waitFor();
    const inspection = { route, list: list.slice(-8000), dialog: await dialog.innerText(), html: await dialog.innerHTML() };
    inspection.inputs = await page.locator('input:visible').evaluateAll(nodes => nodes.map(n => ({ placeholder: n.placeholder, type: n.type, disabled: n.disabled })));
    inspection.fields = await dialog.locator('.el-form-item').evaluateAll(nodes => nodes.map(n => ({ key: n.querySelector('label')?.getAttribute('for'), label: n.querySelector('label')?.textContent, required: n.classList.contains('is-required'), value: n.querySelector('input')?.value, disabled: n.querySelector('input')?.disabled })));
    await dialog.locator('button').filter({ hasText: /^确\s*定$/ }).click();
    inspection.validation = await dialog.locator('.el-form-item__error').allTextContents();
    await writeFile(path.join(target, `${name}.json`), JSON.stringify(inspection, null, 2));
    await page.screenshot({ path: path.join(target, `${name}.png`) });
    console.log(JSON.stringify({ route, fields: inspection.fields, validation: inspection.validation, inputs: inspection.inputs.slice(0,10) }));
    const cancel = dialog.locator('button:visible').filter({ hasText: /^(取\s*消|关\s*闭)$/ }).first();
    if (await cancel.isVisible()) await cancel.click();
    else await dialog.locator('.el-dialog__headerbtn, .el-drawer__close-btn').click();
    await page.locator('button:visible').filter({hasText: /^导入\/导出$/}).click();
    const menu = page.locator('.el-dropdown-menu:visible, .el-popover:visible, .el-dialog:visible');
    await menu.first().waitFor({timeout:3000}).catch(()=>{});
    console.log(JSON.stringify({route, importExportMenu: await menu.allTextContents()}));
    await writeFile(path.join(target, `${name}-transfer.json`), JSON.stringify({ text:await menu.allTextContents(), html:await menu.evaluateAll(nodes=>nodes.map(n=>n.outerHTML)) },null,2));
    for (const close of await page.locator('.el-dialog:visible .el-dialog__headerbtn').all()) await close.click();
    await page.mouse.move(100,50);
    if (name === 'ImsLocator') {
      await page.locator('button:visible').filter({hasText:/^批量新增$/}).click();
      const bulk=page.locator('.el-dialog:visible').last();
      await bulk.waitFor();
      await writeFile(path.join(target,'ImsLocator-bulk.json'),JSON.stringify({text:await bulk.innerText(),html:await bulk.innerHTML()},null,2));
      console.log(JSON.stringify({route,bulk:await bulk.innerText()}));
      await bulk.locator('.el-dialog__headerbtn').click();
    }
  }
} catch (error) {
  console.log(JSON.stringify({ url: page.url(), message: error.message }));
  await page.screenshot({ path: path.join(target, 'inspection-error.png') });
  throw error;
} finally { await browser.close(); }
