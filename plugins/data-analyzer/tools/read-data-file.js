const { readWorkbook, sheetTable, csvTable } = require('./tabular');
const { decodeText } = require('./text');

function resolveSheetName(sheetNames, requested) {
  if (!requested) return sheetNames[0];
  if (sheetNames.includes(requested)) return requested;
  const lower = requested.toLowerCase();
  return sheetNames.find(name => name.toLowerCase() === lower) ?? null;
}

function parseExcel(buffer, maxRows, requestedSheet) {
  const workbook = readWorkbook(buffer);
  const sheetName = resolveSheetName(workbook.SheetNames, requestedSheet);
  if (sheetName === null) {
    return { error: `Sheet "${requestedSheet}" not found. Available sheets: ${workbook.SheetNames.join(', ')}` };
  }

  const { columns, rows } = sheetTable(workbook, sheetName);
  return {
    sheetName,
    sheetNames: workbook.SheetNames,
    columns,
    rows: JSON.parse(JSON.stringify(rows.slice(0, maxRows))), // plain values: a date goes out as its text
    rowCount: rows.length,
    truncated: rows.length > maxRows,
  };
}

module.exports = async function handler(params, ctx) {
  const filePath = params.path;
  if (!filePath) return { success: false, error: 'path is required' };

  const maxRows = params.maxRows ?? 200;
  const ext = filePath.split('.').pop()?.toLowerCase() || '';

  try {
    const buffer = await ctx.fs.read(filePath);
    const size = buffer.length;

    if (ext === 'xlsx' || ext === 'xls') {
      const parsed = parseExcel(buffer, maxRows, params.sheet);
      if (parsed.error) return { success: false, error: parsed.error, path: filePath };
      const { sheetName, sheetNames, columns, rows, rowCount, truncated } = parsed;
      return {
        success: true,
        format: ext,
        path: filePath,
        size,
        sheetName,
        sheetNames,
        columns,
        rowCount,
        data: rows,
        truncated,
      };
    }

    const text = decodeText(buffer);

    if (ext === 'json') {
      const data = JSON.parse(text);
      const isArray = Array.isArray(data);
      return {
        success: true,
        format: 'json',
        path: filePath,
        size,
        isArray,
        length: isArray ? data.length : null,
        data: isArray && data.length > maxRows ? data.slice(0, maxRows) : data,
        truncated: isArray && data.length > maxRows,
      };
    }

    if (ext === 'jsonl') {
      const lines = text.split(/\r?\n/).filter(l => l.trim());
      const parsed = lines.slice(0, maxRows).map(l => JSON.parse(l));
      return {
        success: true,
        format: 'jsonl',
        path: filePath,
        size,
        rowCount: lines.length,
        data: parsed,
        truncated: lines.length > maxRows,
      };
    }

    if (ext === 'csv' || ext === 'tsv') {
      const { columns, rows } = csvTable(text, ext === 'tsv' ? '\t' : undefined);
      const rowCount = rows.length;
      const preview = rows.slice(0, maxRows);
      return {
        success: true,
        format: ext,
        path: filePath,
        size,
        columns,
        rowCount,
        data: preview,
        truncated: rowCount > maxRows,
      };
    }

    return {
      success: true,
      format: 'text',
      path: filePath,
      size,
      data: text,
    };
  } catch (e) {
    return { success: false, error: e.message, path: filePath };
  }
};
