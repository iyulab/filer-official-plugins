const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('./read-document.js');

const read = (name, content) => handler({ path: `/docs/${name}` }, { fs: { read: async () => Buffer.from(content) } });

for (const [name, content] of [
  ['quote.pdf', '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'],
  ['quote.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
  ['quote.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1])],
]) {
  test(`${name}: refused with the tool that reads it`, async () => {
    const result = await read(name, content);

    assert.equal(result.success, false);
    assert.match(result.error, /call ReadFile with the same path/);
  });
}

test('a large PDF is named as a PDF, not as a file that is too large', async () => {
  const result = await read('big.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1_200_000, 0x20)]));

  assert.match(result.error, /This file is a PDF/);
});

test('a text file is returned as it is', async () => {
  const result = await read('notes.md', '# 견적\n4,048,000원');

  assert.equal(result.success, true);
  assert.equal(result.content, '# 견적\n4,048,000원');
});
