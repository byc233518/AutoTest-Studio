export function cellRange(anchor, edge) {
  return {
    top: Math.min(anchor.row, edge.row),
    left: Math.min(anchor.column, edge.column),
    bottom: Math.max(anchor.row, edge.row),
    right: Math.max(anchor.column, edge.column)
  };
}

export function copyCellRange(rows, columns, { top, left, bottom, right }) {
  const escape = (value) => {
    const text = String(value ?? '');
    return /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const fields = columns.slice(left, right + 1);
  return rows.slice(top, bottom + 1).map((row) => fields.map((field) => escape(row[field])).join('\t')).join('\r\n');
}

export function parseCellBlock(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let atStart = true;
  let endedRow = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    endedRow = false;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (index + 1 === text.length || /[\t\r\n]/.test(text[index + 1])) quoted = false;
      else break;
    } else if (atStart && char === '"') {
      quoted = true;
      atStart = false;
    } else if (char === '\t' || char === '\r' || char === '\n') {
      row.push(cell);
      cell = '';
      atStart = true;
      if (char !== '\t') {
        if (char === '\r' && text[index + 1] === '\n') index += 1;
        rows.push(row);
        row = [];
        endedRow = true;
      }
    } else {
      cell += char;
      atStart = false;
    }
  }
  // Plain text starting with an unmatched quote is still valid clipboard input.
  if (quoted) return text.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).map((line) => line.split('\t'));
  if (!endedRow) rows.push([...row, cell]);
  return rows;
}

export function pasteCellBlock(rows, columns, { row, column }, block) {
  const width = block.reduce((max, cells) => Math.max(max, cells.length), 0);
  if (column + width > columns.length) return null;

  const nextRows = rows.slice();
  block.forEach((cells, offset) => {
    const index = row + offset;
    const previous = nextRows[index] ?? Object.fromEntries(columns.map((field) => [field, '']));
    const changes = Object.fromEntries(cells.map((value, index) => [columns[column + index], value]));
    nextRows[index] = { ...previous, ...changes };
  });
  return nextRows;
}
