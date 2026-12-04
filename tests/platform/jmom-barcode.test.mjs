import assert from 'node:assert/strict';
import test from 'node:test';
import runtime from '../../scripts/jmom-barcode/barcode.cjs';

const { parseBarcodeRows, scanOutcome, submitSerials } = runtime;
const row = { 车间名称: '测试车间', 产线名称: '测试产线', 工序名称: '测试工序', 工单号: '00001' };

test('条码报工保留 Excel 行顺序与文本前导零，拒绝混用工单和重复 SN', () => {
  assert.deepEqual(parseBarcodeRows([{ ...row, SN: '002' }, { ...row, SN: '001' }]), {
    selection: row,
    serials: ['002', '001']
  });
  assert.throws(() => parseBarcodeRows([{ ...row, SN: '001' }, { ...row, SN: '001' }]), /SN 重复/);
  assert.throws(() => parseBarcodeRows([{ ...row, SN: '001' }, { ...row, 工单号: '00002', SN: '002' }]), /与首行.*不一致/);
  assert.throws(() => parseBarcodeRows([{ ...row, SN: '' }]), /缺少 SN/);
});

test('历史工单可指定实际计划日期和任务单号，不接受混用任务或错误日期', () => {
  const scheduled = { ...row, 计划生产日期: '2026-03-21', 任务单号: '00007' };
  assert.deepEqual(parseBarcodeRows([{ ...scheduled, SN: '001' }]).selection, scheduled);
  assert.throws(() => parseBarcodeRows([{ ...scheduled, SN: '001' }, { ...row, SN: '002' }]), /与首行.*不一致/);
  assert.throws(() => parseBarcodeRows([{ ...scheduled, 计划生产日期: '2026-02-30', SN: '001' }]), /有效的 YYYY-MM-DD/);
});

test('SN 按顺序提交，等待到下一秒，明确拒绝后继续，未知结果不重试', async () => {
  const calls = [];
  const outcome = [
    { status: 'rejected', elapsedMs: 200 },
    { status: 'accepted', elapsedMs: 1250 },
    { status: 'unknown', elapsedMs: 12000 }
  ];
  const results = await submitSerials(['003', '002', '001', '004'], async (sn, index) => {
    calls.push(sn);
    return outcome[index];
  }, { pause: async ms => calls.push(ms) });
  assert.deepEqual(calls, ['003', 800, '002', 0, '001']);
  assert.deepEqual(results.map(({ row, sn, status }) => [row, sn, status]), [
    [1, '003', 'rejected'], [2, '002', 'accepted'], [3, '001', 'unknown']
  ]);
});

test('只有明确的成功或拒绝才算拿到结果', () => {
  assert.equal(scanOutcome(['处理中']), null);
  assert.equal(scanOutcome(['过站成功']).status, 'accepted');
  assert.equal(scanOutcome(['过站成功', '该 SN 已报工']).status, 'rejected');
  assert.equal(scanOutcome(['操作成功']), null);
  assert.equal(scanOutcome(['报工失败']).status, 'unknown');
  assert.equal(scanOutcome(['过站成功', '网络异常，请稍后重试']).status, 'unknown');
});

test('提交前校验失败时停止整批执行', async () => {
  const seen = [];
  const results = await submitSerials(['001', '002'], async sn => {
    seen.push(sn);
    return { status: 'blocked', message: '页面必须开启扫码提交' };
  });
  assert.deepEqual(seen, ['001']);
  assert.deepEqual(results, [{ row: 1, sn: '001', status: 'blocked', message: '页面必须开启扫码提交' }]);
});
