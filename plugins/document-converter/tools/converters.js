// Format conversion helpers for document-converter. Every source format converts to an HTML
// intermediate first (mammoth for docx, marked for md, identity for html, escape+wrap for txt);
// every target format then reads from that same HTML — one conversion path per format, not a
// combinatorial matrix of direct pairwise converters.
const { decodeText } = require('./text.js')

const ENTITY_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
function escapeHtml(text) {
  return text.replace(/[&<>]/g, (ch) => ENTITY_MAP[ch])
}

async function docxToHtml(buffer) {
  const mammoth = require('mammoth')
  const result = await mammoth.convertToHtml({ buffer })
  return result.value
}

function mdToHtml(markdown) {
  const { marked } = require('marked')
  return marked.parse(markdown)
}

function txtToHtml(text) {
  // <pre> preserves whitespace/line breaks faithfully — a plain text file has no other
  // structure to render, and this is also what feeds ->pdf for a txt source.
  return `<pre>${escapeHtml(text)}</pre>`
}

// ---- a page of its own ----------------------------------------------------------------------------

const STYLE = 'body{font-family:system-ui,sans-serif;line-height:1.5;max-width:48em;margin:2em auto;padding:0 1em}' +
  'table{border-collapse:collapse}th,td{border:1px solid #999;padding:.3em .6em;vertical-align:top}' +
  'pre{white-space:pre-wrap}img{max-width:100%}@media print{body{max-width:none;margin:0;padding:0}}'

const CHARSET_META = /<meta\b[^>]*\bcharset\s*=[^>]*>/gi

/**
 * The HTML as a file a browser opens with its words intact: it says it is UTF-8, which is what is written. A page that names another
 * charset was decoded from it already. A fragment (what a Word or Markdown file converts to) also gets a head and plain table borders.
 */
function toPage(html, title) {
  const meta = '<meta charset="utf-8">'
  if (!/<(html|head|body)\b/i.test(html)) {
    return `<!DOCTYPE html>\n<html>\n<head>\n${meta}\n<title>${escapeHtml(title)}</title>\n<style>${STYLE}</style>\n</head>\n<body>\n${html}\n</body>\n</html>\n`
  }
  const page = html.replace(CHARSET_META, '')
  for (const [tag, put] of [[/<head\b[^>]*>/i, meta], [/<html\b[^>]*>/i, `<head>${meta}</head>`], [/<body\b[^>]*>/i, null]]) {
    const at = tag.exec(page)
    if (!at) continue
    const cut = put === null ? at.index : at.index + at[0].length
    return `${page.slice(0, cut)}${put ?? `<head>${meta}</head>`}${page.slice(cut)}`
  }
  return page
}

// ---- Markdown and plain text ----------------------------------------------------------------------

const children = (node, ...names) => Array.from(node.childNodes).filter((n) => names.includes(n.nodeName))

/**
 * A table's cells as a grid, whatever its markup: a cell that spans columns or rows stands in its first place and leaves the others
 * empty, so every value stays under its own heading.
 */
function gridOf(table, textOf) {
  const rows = Array.from(table.childNodes).flatMap((n) => (n.nodeName === 'TR' ? [n] : children(n, 'TR')))
  const grid = rows.map(() => [])
  rows.forEach((row, r) => {
    let c = 0
    for (const cell of children(row, 'TD', 'TH')) {
      while (grid[r][c] !== undefined) c++
      const across = Math.max(1, Math.min(100, Number(cell.getAttribute('colspan')) || 1))
      const down = Math.max(1, Number(cell.getAttribute('rowspan')) || 1)
      for (let y = r; y < Math.min(rows.length, r + down); y++) for (let x = c; x < c + across; x++) grid[y][x] = ''
      grid[r][c] = textOf(cell)
      c += across
    }
  })
  const width = Math.max(0, ...grid.map((row) => row.length))
  return grid.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''))
}

function turndownWith(options, rules) {
  const TurndownService = require('turndown')
  const service = new TurndownService({ bulletListMarker: '-', ...options })
  service.remove(['script', 'style', 'title', 'noscript', 'template'])
  service.addRule('checkbox', {
    filter: (node) => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox',
    replacement: (_, node) => (node.hasAttribute('checked') ? '[x]' : '[ ]'),
  })
  for (const [name, rule] of Object.entries(rules)) service.addRule(name, rule)
  return service
}

const block = (text) => (text ? `\n\n${text}\n\n` : '')

function htmlToMd(html) {
  const service = turndownWith({ headingStyle: 'atx', codeBlockStyle: 'fenced' }, {
    strikethrough: { filter: ['del', 's', 'strike'], replacement: (content) => `~~${content}~~` },
    table: {
      filter: 'table',
      replacement: (_, table) => {
        const cellText = (cell) => service.turndown(cell.innerHTML).trim().replace(/\\?\|/g, '\\|').replace(/\s*\n+\s*/g, '<br>')
        const [head, ...rows] = gridOf(table, cellText)
        if (!head) return ''
        const line = (cells) => `| ${cells.join(' | ')} |`
        const caption = children(table, 'CAPTION').map((c) => c.textContent.trim()).join(' ')
        return block([caption, '', line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n').trim())
      },
    },
  })
  return service.turndown(html)
}

/** What a person reads on the page: no marks, one line per table row with its cells apart, and the address a link leads to. */
function htmlToText(html) {
  const asIs = (content) => content
  const service = turndownWith({}, {
    heading: { filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], replacement: block },
    plain: { filter: ['em', 'i', 'strong', 'b', 'code', 'del', 's'], replacement: asIs },
    lineBreak: { filter: 'br', replacement: () => '\n' },
    quote: { filter: 'blockquote', replacement: block },
    code: { filter: 'pre', replacement: (_, node) => block(node.textContent.replace(/\n$/, '')) },
    picture: { filter: 'img', replacement: (_, node) => node.getAttribute('alt') ?? '' },
    link: {
      filter: (node) => node.nodeName === 'A' && Boolean(node.getAttribute('href')),
      replacement: (content, node) => {
        const href = node.getAttribute('href')
        const address = href.replace(/^mailto:/i, '')
        return /^(https?|mailto):/i.test(href) && !content.includes(address) ? `${content} (${address})` : content
      },
    },
    table: {
      filter: 'table',
      replacement: (_, table) => {
        const cellText = (cell) => service.turndown(cell.innerHTML).trim().replace(/\s*\n+\s*/g, ' ')
        const caption = children(table, 'CAPTION').map((c) => c.textContent.trim()).join(' ')
        return block([caption, ...gridOf(table, cellText).map((row) => row.join('\t').trimEnd())].join('\n').replace(/^\n/, ''))
      },
    },
  })
  service.escape = asIs
  return service.turndown(html).replace(/\u00a0/g, ' ')
}

// Converts a source buffer/string to an HTML intermediate. Returns null for a source format
// with no HTML path (there are none today, but keeps the dispatch table shape honest).
async function toHtmlIntermediate(sourceExt, content) {
  switch (sourceExt) {
    case 'docx':
      return docxToHtml(content)
    case 'md':
      return mdToHtml(decodeText(content))
    case 'html':
      return decodeText(content, declaredCharset(content))
    case 'txt':
      return txtToHtml(decodeText(content))
    default:
      return null
  }
}

/** The charset a page names in its head, or undefined. */
function declaredCharset(buffer) {
  return /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([\w-]+)/i.exec(buffer.subarray(0, 4096).toString('latin1'))?.[1]
}

/** How many pictures the HTML takes from files beside it, which a PDF printed on its own cannot carry. */
function picturesBeside(html) {
  return [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].filter((m) => !/^data:/i.test(m[1])).length
}

module.exports = { toHtmlIntermediate, toPage, htmlToMd, htmlToText, escapeHtml, picturesBeside }
