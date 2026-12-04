import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripVTControlCharacters } from 'node:util';
import { definitions, pages } from './catalog.mjs';

const root = path.resolve('projects/JMOM');
const output = path.join(root, 'reports/jmom-pilot');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const receipts = await readJson(path.join(output, 'rounds.json'));
const oldReceipts = await readJson(path.join(output, 'interrupted-rounds.json')).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const db = new DatabaseSync(path.join(root, '.autotest-studio/project.sqlite'), { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');
const terminal = status => !['queued', 'running', 'pending'].includes(status);
const specs = suites => suites.flatMap(s => [...(s.specs || []), ...specs(s.suites || [])]);
const markdownCell = value => String(value || '').replaceAll('|', '\\|').replace(/\s+/g, ' ').trim();
const errorSummary = message => {
  const lines = stripVTControlCharacters(message || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const [first, ...detail] = lines;
  return first && [first, ...detail.filter(line => /^(Expected|Received)\b/.test(line)).slice(0, 2)].join('；');
};
const summarize = items => Object.fromEntries(['通过', '失败', '受阻', '待联调', '未完成'].map(status =>
  [status, items.filter(item => item.status === status).length]));
const batches = [];
const interruptedIds = new Set(oldReceipts.map(receipt => receipt.id));

try {
  for (const { id } of receipts) {
    const batch = db.prepare('SELECT status, report_path FROM test_plan_runs WHERE id = ?').get(id);
    if (!batch) throw new Error(`找不到批次 ${id}`);
    const rows = db.prepare(`
      SELECT s.key, i.status AS item_status, i.error, i.run_id, r.status AS run_status, r.report_path
      FROM test_plan_run_items i
      LEFT JOIN scenarios s ON s.id = i.scenario_id
      LEFT JOIN runs r ON r.id = i.run_id
      WHERE i.test_plan_run_id = ?
      ORDER BY i.position
    `).all(id);
    if (rows.some(row => row.error === '客户端上次异常退出，执行任务已取消')) {
      interruptedIds.add(id);
      continue;
    }
    const items = [];
    const index = new Map(rows.map(row => [row.key, row]));
    for (const definition of definitions) {
      const row = index.get(definition.key);
      const dir = row?.report_path ? path.resolve(root, row.report_path) : null;
      const resultPath = dir && path.join(dir, 'results.json');
      const result = row && terminal(row.item_status) && resultPath && existsSync(resultPath)
        ? await readJson(resultPath) : null;
      const tests = result ? specs(result.suites || []).flatMap(spec => spec.tests) : [];
      const results = tests.flatMap(test => test.results || []);
      const annotations = [...tests.flatMap(test => test.annotations || []), ...results.flatMap(entry => entry.annotations || [])];
      const attachments = results.flatMap(entry => entry.attachments || []);
      const auditFile = attachments.find(entry => entry.name === '业务核验与清理记录' && entry.body);
      const audit = auditFile ? JSON.parse(Buffer.from(auditFile.body, 'base64').toString('utf8')) : null;
      const skipped = row?.run_status === 'skipped' || results.some(entry => entry.status === 'skipped');
      const status = !row ? (terminal(batch.status) ? '受阻' : '未完成')
        : !terminal(row.item_status) ? '未完成'
        : skipped ? (definition.pending ? '待联调' : '受阻')
        : row.item_status === 'passed' ? '通过' : result ? '失败' : '受阻';
      const reason = status === '待联调' ? definition.pending
        : status === '受阻' && !row ? '批次中无此用例'
        : status === '受阻' || status === '失败'
          ? annotations.find(a => ['受阻', 'skip'].includes(a.type))?.description
            || audit?.uiErrors?.map(text => text.trim()).filter(Boolean).join('；')
            || errorSummary(results.flatMap(r => r.errors || [])[0]?.message)
            || row.error
          : '';
      const artifact = file => dir && existsSync(path.join(dir, file))
        ? path.relative(output, path.join(dir, file)).replaceAll('\\', '/') : null;
      items.push({ key: definition.key, name: definition.name, directory: definition.directory, status,
        reason, runId: row?.run_id, platformStatus: row?.item_status,
        cleanup: audit?.cleanup ?? null, token: audit?.token ?? null,
        screenshot: artifact('screenshot.png'), video: artifact('video.webm'), report: artifact('html/index.html') });
    }
    const report = batch.report_path ? path.relative(output, path.resolve(root, batch.report_path)).replaceAll('\\', '/') : null;
    batches.push({ round: batches.length + 1, id, status: batch.status, report, counts: summarize(items), items });
  }
} finally {
  db.close();
}

const cleanup = batches.flatMap(batch => batch.items.flatMap(item =>
  (item.cleanup || []).map(record => ({ round: batch.round, case: item.key, ...record }))));
const incomplete = cleanup.filter(record => record.status !== 'cleared-and-queried');
const missingAudits = batches.flatMap(batch => batch.items.filter(item => item.runId && item.status !== '未完成' && !item.cleanup));
const tokens = batches.flatMap(batch => batch.items.map(item => item.token).filter(Boolean));
const duplicateTokens = tokens.length - new Set(tokens).size;
const finished = batches.length === 2 && batches.every(batch => terminal(batch.status) && !batch.counts['未完成']);
const missingEvidence = batches.flatMap(batch => batch.items
  .filter(item => item.status !== '未完成' && (!item.report || !(item.screenshot || item.video)))
  .map(({ key, name, runId }) => ({ round: batch.round, key, name, runId })));
const secondRound = new Map(batches[1]?.items.map(item => [item.key, item.status]));
const statusChanges = finished
  ? batches[0].items.filter(item => item.status !== secondRound.get(item.key)).map(({ key, name, status }) =>
    ({ key, name, first: status, second: secondRound.get(key) }))
  : null;
const lines = [
  '# JMOM 基础设定试点覆盖与复跑记录',
  '',
  `状态：${finished ? '两轮执行结束' : '尚未完成两轮，数据为当前快照'}。范围：基础设定 / 仓库建模。未包含「测试菜单22」。`,
  '',
  '| 轮次 | 批次 | 通过 | 失败 | 受阻 | 待联调 | 未完成 | 批次报告 |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ...batches.map(batch => `| ${batch.round} | ${batch.id} | ${Object.values(batch.counts).join(' | ')} | ${batch.report ? `[报告](<${batch.report}>)` : '未生成'} |`),
  '',
  '平台批次把跳过项计入未通过；本清单按真实 Playwright 结果单列「待联调」与「受阻」。',
  '',
  ...(interruptedIds.size ? [`中断批次 ${[...interruptedIds].map(id => `\`${id}\``).join('、')} 保留在执行历史中，不纳入完整复跑统计。`, ''] : []),
  `重新查询确认无残留的专用编码：${cleanup.length - incomplete.length} 个（含预期不会写入的编码）；未确认清理：${incomplete.length} 个；缺失清理记录的已结束执行：${missingAudits.length} 个；已记录的运行标识重复数：${duplicateTokens}。`,
  '',
  ...incomplete.map(record => `- 第 ${record.round} 轮 \`${record.case}\`，\`${record.kind}/${record.code}\`：${markdownCell(record.message)}`),
  ...missingAudits.map(item => `- \`${item.key}\` 执行 \`${item.runId}\` 缺失清理记录，不能据此判定无残留。`),
  '',
  ...(statusChanges ? [
    `两轮逐条结果${statusChanges.length ? '存在差异' : '一致'}；状态变化 ${statusChanges.length}/${definitions.length} 条。`,
    ...statusChanges.map(item => `- ${item.name}：${item.first} → ${item.second}`),
    '',
  ] : []),
  `已结束但缺少单次报告或截图／录像的用例：${missingEvidence.length} 条。`,
  ...missingEvidence.map(item => `- 第 ${item.round} 轮，${item.name}（\`${item.runId || item.key}\`）`),
  '',
  '## 失败与受阻',
  '',
  ...batches.flatMap(batch => batch.items.filter(item => ['失败', '受阻'].includes(item.status)).map(item =>
    `- 第 ${batch.round} 轮，${item.name}（${item.status}）：${markdownCell(item.reason) || '查看单次执行报告'}${item.report ? `。[证据](<${item.report}>)` : ''}`)),
  '',
  '## 逐项覆盖',
  '',
  '每轮状态链接打开对应 Playwright 报告，包含业务截图、录像或下载文件等可用证据。同步和未确认的自定义按钮只核对入口，不触发外部动作。',
  '',
];
for (const page of pages) {
  lines.push(`### ${page.name}`, '',
    `| 编码 | 用例 | ${batches.map(batch => `第 ${batch.round} 轮`).join(' | ')} |`,
    `| --- | --- | ${batches.map(() => '---').join(' | ')} |`);
  for (const definition of definitions.filter(item => item.kind === page.kind)) {
    const cells = batches.map(batch => {
      const item = batch.items.find(candidate => candidate.key === definition.key);
      return item.report ? `[${item.status}](<${item.report}>)` : item.status;
    });
    lines.push(`| \`${definition.key}\` | ${definition.name} | ${cells.join(' | ')} |`);
  }
  lines.push('');
}
await writeFile(path.join(output, 'coverage.md'), lines.join('\n') + '\n', 'utf8');
await writeFile(path.join(output, 'coverage.json'), JSON.stringify({
  finished, batches, interruptedIds: [...interruptedIds], cleanup, missingAudits, duplicateTokens,
  missingEvidence, statusChanges
}, null, 2) + '\n');
console.log(JSON.stringify({ finished, batches: batches.map(({ id, counts }) => ({ id, counts })),
  cleared: cleanup.length - incomplete.length, cleanupFailed: incomplete.length, missingAudits: missingAudits.length,
  duplicateTokens, missingEvidence: missingEvidence.length, statusChanges: statusChanges?.length ?? null }));
