const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const handler = require('./read-data-file.js');

function fsCtx() {
  return {
    fs: {
      read: async filePath => fs.promises.readFile(filePath),
    },
  };
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-analyzer-test-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('read_data_file parses .xlsx into rows/columns from the first sheet', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet([
      { name: 'Alice', amount: 100 },
      { name: 'Bob', amount: 250 },
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Invoices');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ note: 'unused' }]), 'Notes');
    const filePath = path.join(dir, 'invoices.xlsx');
    XLSX.writeFile(workbook, filePath);

    const result = await handler({ path: filePath }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.format, 'xlsx');
    assert.equal(result.sheetName, 'Invoices');
    assert.deepEqual(result.sheetNames, ['Invoices', 'Notes']);
    assert.deepEqual(result.columns, ['name', 'amount']);
    assert.equal(result.rowCount, 2);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.data, [
      { name: 'Alice', amount: 100 },
      { name: 'Bob', amount: 250 },
    ]);
  });
});

test('read_data_file reads a non-first sheet when the sheet parameter is given', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ name: 'Alice' }]), 'Invoices');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ note: 'important' }]), 'Notes');
    const filePath = path.join(dir, 'invoices.xlsx');
    XLSX.writeFile(workbook, filePath);

    const result = await handler({ path: filePath, sheet: 'Notes' }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.sheetName, 'Notes');
    assert.deepEqual(result.data, [{ note: 'important' }]);
  });
});

test('read_data_file matches a requested sheet name case-insensitively', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ note: 'important' }]), 'Notes');
    const filePath = path.join(dir, 'sheet.xlsx');
    XLSX.writeFile(workbook, filePath);

    const result = await handler({ path: filePath, sheet: 'notes' }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.sheetName, 'Notes');
  });
});

test('read_data_file reports available sheet names when the requested sheet does not exist', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ name: 'Alice' }]), 'Invoices');
    const filePath = path.join(dir, 'invoices.xlsx');
    XLSX.writeFile(workbook, filePath);

    const result = await handler({ path: filePath, sheet: 'DoesNotExist' }, fsCtx());

    assert.equal(result.success, false);
    assert.match(result.error, /DoesNotExist/);
    assert.match(result.error, /Invoices/);
  });
});

test('read_data_file truncates .xlsx rows past maxRows', async () => {
  await withTempDir(async dir => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: i }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), 'Sheet1');
    const filePath = path.join(dir, 'many-rows.xlsx');
    XLSX.writeFile(workbook, filePath);

    const result = await handler({ path: filePath, maxRows: 2 }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.rowCount, 5);
    assert.equal(result.truncated, true);
    assert.equal(result.data.length, 2);
  });
});

test('read_data_file returns an Excel date cell as the day the sheet shows, in every time zone', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['name', 'dueDate'], ['Alice', { t: 'n', v: 45672, z: 'm/d/yy' }]]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
    const filePath = path.join(dir, 'dated.xlsx');
    XLSX.writeFile(workbook, filePath);

    const before = process.env.TZ;
    try {
      for (const zone of ['UTC', 'Asia/Seoul', 'America/Los_Angeles']) {
        process.env.TZ = zone;
        const result = await handler({ path: filePath }, fsCtx());
        assert.equal(result.success, true);
        assert.equal(result.data[0].dueDate, '2025-01-15', zone);
      }
    } finally {
      if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
    }
  });
});

test('read_data_file still parses .csv unaffected by the xlsx branch', async () => {
  await withTempDir(async dir => {
    const filePath = path.join(dir, 'sample.csv');
    fs.writeFileSync(filePath, 'name,amount\nAlice,100\nBob,250\n');

    const result = await handler({ path: filePath }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.format, 'csv');
    assert.deepEqual(result.columns, ['name', 'amount']);
    assert.equal(result.rowCount, 2);
  });
});

test('read_data_file reports a clean error for a missing path', async () => {
  const result = await handler({}, fsCtx());
  assert.equal(result.success, false);
  assert.match(result.error, /path is required/);
});

test('read_data_file keeps a line break inside a cell in its cell, and reads a CSV saved in CP949', async () => {
  await withTempDir(async dir => {
    const broken = path.join(dir, 'a.csv');
    fs.writeFileSync(broken, '\ufeffcode,note\r\n007,"one\ntwo"\r\n');
    const first = await handler({ path: broken }, fsCtx());
    assert.deepEqual([first.columns, first.rowCount, first.data], [['code', 'note'], 1, [{ code: '007', note: 'one\ntwo' }]]);

    const korean = path.join(dir, 'b.csv');
    fs.writeFileSync(korean, Buffer.concat([Buffer.from([0xc0, 0xcc, 0xb8, 0xa7]), Buffer.from('\n'), Buffer.from([0xc7, 0xcf, 0xb4, 0xc3])]));
    assert.deepEqual((await handler({ path: korean }, fsCtx())).data, [{ 이름: '하늘' }]);
  });
});

test('read_data_file splits a .tsv at its tabs, whatever its heading holds', async () => {
  await withTempDir(async dir => {
    const filePath = path.join(dir, 'a.tsv');
    fs.writeFileSync(filePath, 'name, first, last\tcity\nKim, Ha\tSeoul\n');
    assert.deepEqual((await handler({ path: filePath }, fsCtx())).data, [{ 'name, first, last': 'Kim, Ha', city: 'Seoul' }]);
  });
});

test('the code that reads tables is the same as the data converter\'s', () => {
  for (const file of ['tabular.js', 'text.js']) {
    assert.equal(fs.readFileSync(path.join(__dirname, file), 'utf-8'), fs.readFileSync(path.join(__dirname, '../../data-converter/tools', file), 'utf-8'), file);
  }
});
