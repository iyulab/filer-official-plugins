const { toHtmlIntermediate, htmlToMd, htmlToText } = require('./converters.js')

const SUPPORTED_SOURCE_EXTENSIONS = new Set(['docx', 'md', 'html', 'txt'])
const SUPPORTED_TARGET_FORMATS = new Set(['pdf', 'html', 'md', 'txt'])

module.exports = async function handler(params, ctx) {
  const { path: sourcePath, targetFormat, outputPath } = params
  if (!sourcePath || !targetFormat || !outputPath) {
    return { success: false, error: 'path, targetFormat, and outputPath are required' }
  }

  const sourceExt = (sourcePath.split('.').pop() || '').toLowerCase()
  if (!SUPPORTED_SOURCE_EXTENSIONS.has(sourceExt)) {
    return {
      success: false,
      error: `Unsupported source format: .${sourceExt}. Supported: docx, md, html, txt`,
    }
  }
  if (!SUPPORTED_TARGET_FORMATS.has(targetFormat)) {
    return {
      success: false,
      error: `Unsupported target format: ${targetFormat}. Supported: pdf, html, md, txt`,
    }
  }
  if (sourceExt === targetFormat) {
    return { success: false, error: `Source is already in ${targetFormat} format` }
  }

  // Refuse to overwrite — defense in depth, same as convert-image.js / convert-data.js.
  if (await targetExists(ctx, outputPath)) {
    return { success: false, error: `${outputPath} already exists` }
  }

  let sourceBuffer
  try {
    sourceBuffer = await ctx.fs.read(sourcePath)
  } catch (e) {
    return { success: false, error: `Failed to read source file: ${e.message}` }
  }

  let html
  try {
    html = await toHtmlIntermediate(sourceExt, sourceBuffer)
  } catch (e) {
    return { success: false, error: `Failed to parse source document: ${e.message}` }
  }

  let outputBuffer
  try {
    switch (targetFormat) {
      case 'html':
        outputBuffer = Buffer.from(html, 'utf-8')
        break
      case 'md':
        outputBuffer = Buffer.from(htmlToMd(html), 'utf-8')
        break
      case 'txt':
        outputBuffer = Buffer.from(htmlToText(html), 'utf-8')
        break
      case 'pdf':
        outputBuffer = await ctx.renderHtmlToPdf(html)
        break
    }
  } catch (e) {
    // The PDF is printed by an installed browser in the runtime; where there is none it can start, the runtime says
    // «not available in this host». Say what that means for the person, and what still works.
    if (targetFormat === 'pdf' && /not available in this host/.test(e.message)) {
      return {
        success: false,
        error: 'PDF output is not available on this computer: Filer prints the page with ' +
          (process.platform === 'darwin'
            ? 'Google Chrome, Microsoft Edge or Chromium, and none is in the Applications folder. '
            : 'Microsoft Edge, and it was not found. ') +
          'HTML, Markdown and plain text work here.',
      }
    }
    return { success: false, error: `Failed to produce ${targetFormat} output: ${e.message}` }
  }

  try {
    await ctx.fs.write(outputPath, outputBuffer)
  } catch (e) {
    return { success: false, error: `Failed to write output file: ${e.message}` }
  }

  return { success: true, path: outputPath, format: targetFormat }
}

// Hosts from 2026-09-12 on expose ctx.fs.exists; older hosts do not (the packaged app fetches these
// plugins at the repository's HEAD, so a plugin must not assume a context method its host may lack).
// On an older host the only probe is a read: a failed read means the target is free.
async function targetExists(ctx, path) {
  if (typeof ctx.fs.exists === 'function') return ctx.fs.exists(path)
  try {
    await ctx.fs.read(path)
    return true
  /* eslint-disable-next-line local/no-silent-catch -- read-as-probe on a host without ctx.fs.exists:
     a failed read means "free"; any other read error resurfaces at write. */
  } catch {
    return false
  }
}
