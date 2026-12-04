import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cellRange,
  copyCellRange,
  parseCellBlock,
  pasteCellBlock
} from '../../frontend/src/test-data-clipboard.mjs';

const columns = ['order', 'serial', 'note'];

test('copy an Excel-compatible rectangle even when selected bottom-right first', () => {
  const rows = [
    { order: 'A', serial: '001', note: 'a\tb' },
    { order: 'B', serial: '002', note: 'line 1\r\n"line 2"' }
  ];
  const selection = cellRange({ row: 1, column: 2 }, { row: 0, column: 1 });
  const clipboard = copyCellRange(rows, columns, selection);
  assert.equal(clipboard, '001\t"a\tb"\r\n002\t"line 1\r\n""line 2"""');
  assert.deepEqual(parseCellBlock(clipboard), [['001', 'a\tb'], ['002', 'line 1\r\n"line 2"']]);
});

test('parse LF and CRLF blocks with empty cells, leading zeroes, and a trailing row separator', () => {
  assert.deepEqual(parseCellBlock('001\t\r\n\t002\n003\t004\r\n'), [
    ['001', ''], ['', '002'], ['003', '004']
  ]);
  assert.deepEqual(parseCellBlock('A\n\nB\n\n'), [['A'], [''], ['B'], ['']]);
  assert.deepEqual(parseCellBlock('"unclosed\tB'), [['"unclosed', 'B']]);
});

test('paste changes just the target cells, adds rows, and leaves the original intact', () => {
  const rows = [{ order: 'A', serial: 'old', note: 'keep' }];
  const result = pasteCellBlock(rows, columns, { row: 0, column: 1 }, [['001'], ['002', '']]);
  assert.deepEqual(result, [
    { order: 'A', serial: '001', note: 'keep' },
    { order: '', serial: '002', note: '' }
  ]);
  assert.equal(rows[0].serial, 'old');
  assert.deepEqual(pasteCellBlock([], columns, { row: 0, column: 0 }, [['A', '001']]), [
    { order: 'A', serial: '001', note: '' }
  ]);
});

test('reject the entire paste if any input row does not fit the available columns', () => {
  assert.equal(pasteCellBlock([], columns, { row: 0, column: 2 }, [['A'], ['B', '001']]), null);
});
