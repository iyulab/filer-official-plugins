const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'rst', 'html', 'htm', 'xml', 'svg',
  'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'log', 'tex', 'rtf', 'org', 'adoc', 'asciidoc',
]);

// A PDF without a zero byte would otherwise pass for text, so the first bytes decide, not only a zero byte in the content.
function documentKind(buffer) {
  if (buffer.subarray(0, 1024).includes('%PDF-')) return 'a PDF';
  if (buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return 'an Office document or another zipped file';
  if (buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return 'an older Office document';
  return null;
}

module.exports = async function handler(params, ctx) {
  const filePath = params.path;
  if (!filePath) return { success: false, error: 'path is required' };

  const ext = filePath.split('.').pop()?.toLowerCase() || '';

  try {
    const buffer = await ctx.fs.read(filePath);
    const size = buffer.length;

    const kind = documentKind(buffer);
    if (kind) {
      return {
        success: false,
        error: `This file is ${kind}, and this tool reads plain text only. The file can still be read: call ReadFile with the same path, which returns the text of PDF and Office documents.`,
        path: filePath,
        extension: ext,
        size,
      };
    }

    if (!TEXT_EXTENSIONS.has(ext) && size > 1_000_000) {
      return {
        success: false,
        error: `File too large (${(size / 1024).toFixed(1)} KB) and not a recognized text format. Use a text editor to view this file.`,
        path: filePath,
        extension: ext,
        size,
      };
    }

    const content = buffer.toString('utf-8');

    if (content.includes('\x00')) {
      return {
        success: false,
        error: 'File appears to be binary and cannot be read as text by this tool. ReadFile reads documents and says what a file is.',
        path: filePath,
        extension: ext,
        size,
      };
    }

    return {
      success: true,
      path: filePath,
      extension: ext,
      size,
      content,
    };
  } catch (e) {
    return { success: false, error: e.message, path: filePath };
  }
};
