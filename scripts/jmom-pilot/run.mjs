import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { projectService } from './service.mjs';

const [count = '2', afterPid] = process.argv.slice(2);
const rounds = Number(count);
if (![1, 2].includes(rounds) || (afterPid && !/^[1-9]\d*$/.test(afterPid))) {
  throw new Error('用法：node scripts/jmom-pilot/run.mjs 2 [等待现有本地执行进程 PID]');
}
if (afterPid) {
  console.log(`等待本地执行进程 ${afterPid} 结束`);
  for (;;) {
    try { process.kill(Number(afterPid), 0); }
    catch (error) { if (error.code === 'ESRCH') break; throw error; }
    await delay(5000);
  }
}
const service = await projectService();
try {
  const manifest = JSON.parse(await readFile(path.join(service.rootPath, '.autotest-studio/jmom-pilot-import.json'), 'utf8'));
  const output = path.join(service.rootPath, 'reports/jmom-pilot');
  const receiptPath = path.join(output, 'rounds.json');
  await mkdir(output, { recursive: true });
  const receipts = await readFile(receiptPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const database = service.app.locals.database;
  const interrupted = receipts.filter(receipt => database.listTestPlanRunItems(receipt.id).some(
    item => item.error === '客户端上次异常退出，执行任务已取消'));
  const saveReceipts = async () => {
    await writeFile(`${receiptPath}.tmp`, JSON.stringify(receipts, null, 2));
    await rename(`${receiptPath}.tmp`, receiptPath);
  };
  if (interrupted.length) {
    const interruptedPath = path.join(output, 'interrupted-rounds.json');
    const historical = await readFile(interruptedPath, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const allInterrupted = new Map([...historical, ...interrupted].map(receipt => [receipt.id, receipt]));
    await writeFile(interruptedPath, JSON.stringify([...allInterrupted.values()], null, 2));
    receipts.splice(0, receipts.length, ...receipts.filter(receipt => !allInterrupted.has(receipt.id)));
    receipts.forEach((receipt, index) => { receipt.round = index + 1; });
    await saveReceipts();
  }
  const updateCoverage = () => {
    try {
      execFileSync(process.execPath, [path.resolve('scripts/jmom-pilot/coverage.mjs')], { stdio: 'inherit', windowsHide: true });
    } catch (error) {
      console.error(`覆盖清单刷新失败：${error.message}`);
    }
  };
  const getBatch = async id => {
    for (let attempt = 0; ; attempt++) {
      try { return await service.request(`/api/test-plan-runs/${id}`); }
      catch (error) {
        if (!/500|fetch failed|database is locked/i.test(error.message) || attempt >= 4) throw error;
        await delay(2000);
      }
    }
  };
  console.log(JSON.stringify({ origin: service.origin, planId: manifest.planId, rounds }));
  for (let round = 1; round <= rounds; round++) {
    let receipt = receipts.find(entry => entry.round === round);
    if (receipt) {
      const existing = await getBatch(receipt.id);
      if (['queued', 'running'].includes(existing.status)) {
        throw new Error(`批次 ${receipt.id} 尚未结束，不重复启动`);
      }
      if (existing.testPlanId !== manifest.planId) throw new Error(`批次 ${receipt.id} 不属于试点计划`);
    } else {
      const batch = await service.request(`/api/test-plans/${manifest.planId}/run`, { environment: 'test', executionMode: 'headless' });
      receipt = { round, id: batch.id };
      receipts.push(receipt);
      await saveReceipts();
    }
    let last = '';
    while (true) {
      const status = await getBatch(receipt.id);
      const completed = status.items.filter(item => !['pending', 'queued', 'running'].includes(item.status));
      const signature = status.items.map(item => item.status).join(',');
      if (signature !== last) {
        console.log(JSON.stringify({ round, id: receipt.id, status: status.status, completed: completed.length,
          total: status.totalItems, recent: completed.slice(-1).map(item => ({ name: item.scenarioName, status: item.status, error: item.error })),
          current: status.items.find(item => item.status === 'running')?.scenarioName }));
        last = signature;
      }
      if (!['queued', 'running'].includes(status.status)) {
        await writeFile(path.join(output, `round-${round}.json`), JSON.stringify(status, null, 2));
        if (status.reportDownloadUrl) {
          const response = await fetch(service.origin + status.reportDownloadUrl);
          if (response.ok) {
            const extension = status.reportFormat === 'html' ? 'html' : status.reportFormat === 'word' ? 'doc' : 'md';
            await writeFile(path.join(output, `round-${round}.${extension}`), Buffer.from(await response.arrayBuffer()));
          } else {
            console.error(`批次 ${receipt.id} 报告下载失败：${response.status}`);
          }
        }
        updateCoverage();
        break;
      }
      await delay(2000);
    }
  }
} finally {
  await service.close();
}
