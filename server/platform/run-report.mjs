import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isWithinProjectRoot } from './project-paths.mjs';
import { renderReportContent } from './report-templates.mjs';
import { readGeneralSettings } from './test-plans.mjs';

const SCREENSHOTS = [
  ['screenshot.png', 'image/png'],
  ['screenshot.jpg', 'image/jpeg'],
  ['screenshot.jpeg', 'image/jpeg'],
  ['screenshot.svg', 'image/svg+xml']
];
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

async function readScreenshot(reportsDir, reportPath) {
  if (!isWithinProjectRoot(reportsDir, reportPath)) return [];
  const [root, directory] = await Promise.all([
    realpath(reportsDir).catch(() => ''),
    realpath(reportPath).catch(() => '')
  ]);
  if (!root || !directory || root === directory || !isWithinProjectRoot(root, directory)) return [];

  for (const [fileName, contentType] of SCREENSHOTS) {
    const target = await realpath(path.join(directory, fileName)).catch(() => '');
    if (!target || !isWithinProjectRoot(directory, target)) continue;
    const info = await stat(target).catch(() => null);
    if (!info?.isFile() || info.size > MAX_SCREENSHOT_BYTES) continue;
    const image = await readFile(target).catch(() => null);
    if (image?.length && image.length <= MAX_SCREENSHOT_BYTES) {
      return [{ label: '执行截图', dataUrl: `data:${contentType};base64,${image.toString('base64')}` }];
    }
  }
  return [];
}

export async function renderRunReport(database, reportsDir, run, template) {
  const start = Date.parse(run.startedAt);
  const end = Date.parse(run.finishedAt);
  const durationMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(end - start, 0) : 0;
  const failure = (Array.isArray(run.summary.tests) ? run.summary.tests : []).find((item) => item?.error);
  const failedRow = (Array.isArray(run.businessSummary.failures) ? run.businessSummary.failures : [])[0];
  const error = String(run.error || failure?.error || failedRow?.error || '').replace(/\u001B\[[0-9;]*[A-Za-z]/g, '').trim();
  const narrative = ({
    passed: '本次用例执行通过。',
    failed: `本次用例执行失败。${error ? `失败原因：${error}` : ''}`,
    skipped: '本次用例已跳过。'
  })[run.status] || '本次用例执行已结束。';
  const images = template.includeImages || template.modules.includes('images')
    ? await readScreenshot(reportsDir, run.reportPath || path.resolve(reportsDir, run.runId))
    : [];

  return renderReportContent({
    batch: {
      environment: run.environment,
      execution_mode: run.executionMode,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      status: run.status
    },
    snapshot: { name: run.scenarioName },
    environment: database.getEnvironmentByKey(run.environment),
    general: readGeneralSettings(database),
    items: [{
      position: 0, scenarioName: run.scenarioName, datasetName: run.datasetName,
      status: run.status, durationMs, error, images
    }],
    summary: { durationMs, narrative },
    runResult: { id: run.runId, status: run.status, ...run.businessSummary }
  }, template);
}
