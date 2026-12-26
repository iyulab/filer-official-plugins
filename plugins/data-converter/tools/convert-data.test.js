const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const handler = require('./convert-data.js');

function fsCtx() {
  return {
    fs: {
      read: async filePath => fs.promises.readFile(filePath),
      write: async (filePath, data) => fs.promises.writeFile(filePath, data),
    },
  };
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-converter-test-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('convert_data converts csv to json', async () => {
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, 'sample.csv');
    fs.writeFileSync(sourcePath, 'name,amount\nAlice,100\nBob,250\n');
    const outputPath = path.join(dir, 'sample.json');

    const result = await handler({ path: sourcePath, targetFormat: 'json', outputPath }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(result.path, outputPath);
    assert.equal(result.rowCount, 2);
    const written = JSON.parse(fs.readFileSync(outputPath, 'utf-8'));
    assert.deepEqual(written, [
      { name: 'Alice', amount: '100' },
      { name: 'Bob', amount: '250' },
    ]);
  });
});

test('convert_data converts json to csv', async () => {
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, 'sample.json');
    fs.writeFileSync(sourcePath, JSON.stringify([{ name: 'Alice', amount: 100 }]));
    const outputPath = path.join(dir, 'sample.csv');

    const result = await handler({ path: sourcePath, targetFormat: 'csv', outputPath }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(fs.readFileSync(outputPath, 'utf-8'), 'name,amount\r\nAlice,100');
  });
});

test('convert_data converts xlsx to csv', async () => {
  await withTempDir(async dir => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ name: 'Alice', amount: 100 }]), 'Sheet1');
    const sourcePath = path.join(dir, 'sample.xlsx');
    XLSX.writeFile(workbook, sourcePath);
    const outputPath = path.join(dir, 'sample.csv');

    const result = await handler({ path: sourcePath, targetFormat: 'csv', outputPath }, fsCtx());

    assert.equal(result.success, true);
    assert.equal(fs.readFileSync(outputPath, 'utf-8'), 'name,amount\r\nAlice,100');
  });
});

test('convert_data refuses to overwrite an existing output file', async () => {
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, 'sample.csv');
    fs.writeFileSync(sourcePath, 'name\nAlice\n');
    const outputPath = path.join(dir, 'existing.json');
    fs.writeFileSync(outputPath, '[]');

    const result = await handler({ path: sourcePath, targetFormat: 'json', outputPath }, fsCtx());

    assert.equal(result.success, false);
    assert.match(result.error, /already exists/);
    assert.equal(fs.readFileSync(outputPath, 'utf-8'), '[]');
  });
});

test('convert_data rejects an unsupported source extension', async () => {
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, 'sample.yaml');
    fs.writeFileSync(sourcePath, 'name: Alice\n');
    const outputPath = path.join(dir, 'sample.json');

    const result = await handler({ path: sourcePath, targetFormat: 'json', outputPath }, fsCtx());

    assert.equal(result.success, false);
    assert.match(result.error, /Unsupported source format/);
  });
});

test('convert_data rejects converting to the same format as the source', async () => {
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, 'sample.csv');
    fs.writeFileSync(sourcePath, 'name\nAlice\n');
    const outputPath = path.join(dir, 'sample2.csv');

    const result = await handler({ path: sourcePath, targetFormat: 'csv', outputPath }, fsCtx());

    assert.equal(result.success, false);
    assert.match(result.error, /already in csv format/);
  });
});

test('convert_data reports a clean error for missing required params', async () => {
  const result = await handler({}, fsCtx());
  assert.equal(result.success, false);
  assert.match(result.error, /required/);
});

/** Converts `content` (text or bytes) and returns the result and the written file. */
async function convert(name, content, targetFormat) {
  let out;
  await withTempDir(async dir => {
    const sourcePath = path.join(dir, name);
    fs.writeFileSync(sourcePath, content);
    const outputPath = path.join(dir, `out.${targetFormat}`);
    const result = await handler({ path: sourcePath, targetFormat, outputPath }, fsCtx());
    out = { result, bytes: result.success ? fs.readFileSync(outputPath) : null };
  });
  return out;
}
const json = ({ bytes }) => JSON.parse(bytes.toString('utf-8'));
const text = ({ bytes }) => bytes.toString('utf-8');
const sheet = ({ bytes }) => XLSX.read(bytes, { type: 'buffer', cellNF: true }).Sheets.Sheet1;
const book = (...sheets) => {
  const workbook = XLSX.utils.book_new();
  for (const [name, cells] of sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(cells), name);
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};

test('a cell keeps its line breaks, quotes, commas and spaces', async () => {
  const csv = '\ufeffcode,note\r\n007,"first line\n\nsays ""hi"", then"\r\n012, padded \r\n';
  assert.deepEqual(json(await convert('a.csv', csv, 'json')), [
    { code: '007', note: 'first line\n\nsays "hi", then' },
    { code: '012', note: ' padded ' },
  ]);
});

test('a CSV separated by semicolons or tabs has its columns', async () => {
  for (const sep of [';', '\t']) {
    assert.deepEqual(json(await convert('a.csv', `name${sep}price\nA${sep}1,5\n`, 'json')), [{ name: 'A', price: '1,5' }]);
  }
});

test('a CSV saved in CP949, UTF-16 or Windows-1252 keeps its words, and bytes in an unknown encoding are refused', async () => {
  const cp949 = Buffer.concat([Buffer.from([0xc0, 0xcc, 0xb8, 0xa7]), Buffer.from('\r\n'), Buffer.from([0xc7, 0xcf, 0xb4, 0xc3])]);
  assert.deepEqual(json(await convert('a.csv', cp949, 'json')), [{ 이름: '하늘' }]);
  assert.deepEqual(json(await convert('a.csv', Buffer.from('\ufeff이름\r\n하늘', 'utf16le'), 'json')), [{ 이름: '하늘' }]);
  const latin = await convert('a.csv', Buffer.from('ville\nOrl\xe9ans\n', 'latin1'), 'json');
  assert.deepEqual(json(latin), [{ ville: 'Orléans' }]);
  const cut = Buffer.concat([Buffer.from('이름\n하늘과 바다와 별과 시\n'), Buffer.from([0xed, 0x95])]);
  assert.equal(json(await convert('a.csv', cut, 'json'))[0].이름, '하늘과 바다와 별과 시');
  const russian = await convert('a.csv', Buffer.from([0xcc, 0xee, 0xf1, 0xea, 0xe2, 0xe0, 0x0a, 0xc4, 0xee, 0xec]), 'json');
  assert.equal(russian.result.success, false);
  assert.match(russian.result.error, /Save it as UTF-8/);
});

test('a date in a sheet is written as the day the sheet shows, in every time zone', async () => {
  const before = process.env.TZ;
  const source = book(['S', [['when', 'n'], [{ t: 'n', v: 46086, z: 'm/d/yy' }, 12.5], [{ t: 'n', v: 46086.75, z: 'yyyy-mm-dd hh:mm' }, 1], [{ t: 'n', v: 0.5, z: 'h:mm' }, 2]]]);
  try {
    for (const zone of ['UTC', 'Asia/Seoul', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(text(await convert('a.xlsx', source, 'csv')), 'when,n\r\n2026-03-05,12.5\r\n2026-03-05 18:00,1\r\n12:00,2', zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test('a workbook that counts its days from 1904 gives the same days', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['when'], [{ t: 'n', v: 46086 - 1462, z: 'm/d/yy' }]]), 'S');
  workbook.Workbook = { WBProps: { date1904: true } };
  assert.equal(text(await convert('a.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'csv')), 'when\r\n2026-03-05');
});

test('a field only later records have gets its column, and a list or an object in a record is kept as JSON', async () => {
  const out = await convert('a.json', JSON.stringify([{ id: 1, tags: ['x', 'y'] }, { id: 2, note: 'late', empty: null }]), 'csv');
  assert.equal(text(out), 'id,tags,note,empty\r\n1,"[""x"",""y""]",,\r\n2,,late,');
});

test('JSON that holds no records is refused, not converted to an empty table', async () => {
  const { result } = await convert('a.json', '[1, 2, 3]', 'csv');
  assert.equal(result.success, false);
  assert.match(result.error, /list of records/);
});

test('from a CSV, a column of plain numbers becomes numbers and a column of codes stays text', async () => {
  const s = sheet(await convert('a.csv', 'code,price,card\n10290,30.50,1234567890123456\n007,1200,2234567890123456\n', 'xlsx'));
  assert.deepEqual([s.A2.t, s.A2.v, s.A3.v], ['s', '10290', '007']);
  assert.deepEqual([s.B2.t, s.B2.v, s.B2.w, s.B3.v], ['n', 30.5, '30.50', 1200]);
  assert.deepEqual([s.C2.t, s.C2.v], ['s', '1234567890123456']);
});

test('from JSON, text that looks like a number stays text', async () => {
  const s = sheet(await convert('a.json', '[{"phone":"5551204","n":3}]', 'xlsx'));
  assert.deepEqual([s.A2.t, s.B2.t], ['s', 'n']);
});

test('columns with the same name or none keep their values', async () => {
  const csv = 'price,,price\n1,2,3\n';
  assert.deepEqual(json(await convert('a.csv', csv, 'json')), [{ price: '1', 'Column 2': '2', 'price 2': '3' }]);
  assert.equal(sheet(await convert('a.csv', csv, 'xlsx')).C1.v, 'price');
});

test('the sheets that were left out are named', async () => {
  const two = await convert('a.xlsx', book(['Jan', [['n'], [1]]], ['Feb', [['n'], [2]]]), 'csv');
  assert.match(two.result.note, /Only the first sheet.*Feb/);
  assert.equal((await convert('a.xlsx', book(['Jan', [['n'], [1]]]), 'csv')).result.note, undefined);
});
