import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { projectService } from '../jmom-pilot/service.mjs';
import runtime from './barcode.cjs';

const key = 'jmom-barcode-report-scan-list';
const directory = '生产管理 / 生产作业 / 条码报工';
const name = '条码报工：按测试数据顺序扫描 SN';
const schema = { columns: runtime.columns, required: runtime.requiredFields };
const source = (await readFile(new URL('./barcode.cjs', import.meta.url), 'utf8')).replace(/^module\.exports = .*;\r?$/m, '');
const content = `/* @autotest-data-schema ${JSON.stringify(schema)} */
${source}
const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

test.describe.configure({ retries: 0 });
test(${JSON.stringify(name)}, async ({ page }, testInfo) => {
  const dataset = process.env.AUTOTEST_DATASET_PATH;
  if (!dataset) throw new Error('请选择条码报工测试数据');
  const { selection, serials } = parseBarcodeRows(JSON.parse(await readFile(dataset, 'utf8')));
  test.setTimeout(180000 + serials.length * (RESULT_TIMEOUT_MS + INTERVAL_MS + 5000));
  const results = [];
  try {
    await test.step('登录并打开条码报工', () => loginAndOpen(page, process.env));
    await test.step('选择车间、产线、工序和工单', () => chooseContext(page, expect, selection));
    await submitSerials(serials, (sn, index) => test.step(
      \`提交第 \${index + 1}/\${serials.length} 条 SN：\${sn}\`,
      () => submitSerial(page, expect, selection, sn)
    ), { results });
    const nonAccepted = results.filter(row => row.status !== 'accepted');
    if (nonAccepted.length) {
      throw new Error(\`已确认发送 \${results.filter(row => row.submittedAt).length}/\${serials.length} 条；未通过：\${nonAccepted.map(row => \`第 \${row.row} 行 \${row.sn}：\${row.message}\`).join('；')}\`);
    }
  } finally {
    await testInfo.attach('逐条报工结果', {
      body: JSON.stringify({ selection, total: serials.length, submitted: results.filter(row => row.submittedAt).length, notAttempted: serials.length - results.length + results.filter(row => row.status === 'blocked').length, results }, null, 2),
      contentType: 'application/json'
    });
  }
});
`;

const service = await projectService();
try {
  const catalog = await service.request('/api/scenarios');
  let scenario = [...catalog.scenarios, ...catalog.archivedScenarios].find(item => item.key === key);
  if (!scenario) {
    scenario = await service.request('/api/scenarios', {
      key, name, module: directory, priority: 'P1', dataSchema: schema,
      description: '使用已准备好的测试工单和 SN。登录后精确选择车间、产线、工序和工单，按表格行顺序填入 SN 并回车，每次提交至少间隔 1 秒。逐条记录页面结果；明确拒绝后继续，结果不明时停止。真实执行会写入报工记录，不自动重试，不创建工单或条码。'
    });
  }
  if (!scenario.scriptEntry && !scenario.archived) {
    await service.request(`/api/scenarios/${key}/script`, { fileName: `${key}.spec.js`, content }, 'PUT');
  } else {
    const existing = await service.request(`/api/scenarios/${key}/script`);
    if (existing.content !== content) {
      const hash = createHash('sha256').update(existing.content).digest('hex');
      if (scenario.archived || process.argv[2] !== '--upgrade-from' || process.argv[3]?.toLowerCase() !== hash) {
        throw new Error(`同编码用例已存在且脚本不同，未覆盖（SHA-256: ${hash}）`);
      }
      await service.request(`/api/scenarios/${key}/script`, { fileName: `${key}.spec.js`, content }, 'PUT');
    }
  }
  console.log(JSON.stringify({ id: scenario.id, key, directory, archived: scenario.archived }));
} finally {
  await service.close();
}
