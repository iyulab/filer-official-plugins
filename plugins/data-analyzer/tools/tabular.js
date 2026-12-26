// Reading and writing tables (CSV, JSON array of objects, Excel). data-converter and data-analyzer each carry this file, the same
// to the letter — a plugin is installed on its own; a test in data-analyzer compares the two.
const XLSX = require('xlsx')
const { decodeText } = require('./text')

const SOURCE_EXTENSIONS = new Set(['csv', 'json', 'xlsx', 'xls'])

/** The separator a CSV uses: a comma, or the semicolon or tab some programs write — whichever the first line has most of, outside quotes. */
function separatorOf(text) {
  const count = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (ch === '\n' && !quoted) break
    else if (!quoted && ch in count) count[ch]++
  }
  return Object.keys(count).reduce((best, ch) => (count[ch] > count[best] ? ch : best), ',')
}

/** The cells of a CSV, row by row (RFC 4180: a quoted cell may hold separators, quotes and line breaks). Cells are kept as written. */
function csvCells(text, separator = separatorOf(text)) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const endRow = () => { rows.push([...row, cell]); row = []; cell = '' }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') cell += ch
      else if (text[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && cell.trim() === '') { quoted = true; cell = '' }
    else if (ch === separator) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; endRow() }
    else cell += ch
  }
  if (cell !== '' || row.length > 0) endRow()
  return rows
}

/** Two digits, the way a date or a time is written. */
const two = (n) => String(n).padStart(2, '0')

/**
 * A spreadsheet date as text. The sheet stores a number of days that belongs to no time zone, so the parts are read from the number —
 * going through a JavaScript Date moves it by this computer's offset, and midnight becomes the day before.
 */
function dateText(serial, date1904) {
  const d = XLSX.SSF.parse_date_code(serial, { date1904 })
  if (!d) return null
  const time = `${two(d.H)}:${two(d.M)}${d.S ? `:${two(d.S)}` : ''}`
  if (serial >= 0 && serial < 1) return time
  const day = `${d.y}-${two(d.m)}-${two(d.d)}`
  return d.H || d.M || d.S ? `${day} ${time}` : day
}

/** A date in a sheet: its text everywhere (CSV, JSON, a comparison), and still a date in the format it had when it goes into a sheet again. */
class SheetDate {
  constructor(serial, format, text) { Object.assign(this, { serial, format, text }) }
  toString() { return this.text }
  toJSON() { return this.text }
}

/** The cells of a worksheet, row by row: numbers and yes/no as they are, a date as the day it says, an error as what the sheet shows. */
function sheetCells(sheet, date1904) {
  if (!sheet || !sheet['!ref']) return []
  const { s, e } = XLSX.utils.decode_range(sheet['!ref'])
  const rows = []
  for (let r = s.r; r <= e.r; r++) {
    const row = []
    for (let c = s.c; c <= e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })]
      if (!cell || cell.v === undefined || cell.v === null) row.push('')
      else if (cell.t === 'e') row.push(cell.w ?? '')
      else if (cell.t === 'n' && cell.z && XLSX.SSF.is_date(cell.z)) {
        const text = dateText(cell.v, date1904)
        // The other calendar a workbook may use starts 1462 days later; what is written here always uses the usual one.
        row.push(text === null ? cell.v : new SheetDate(date1904 && cell.v >= 1 ? cell.v + 1462 : cell.v, cell.z, text))
      }
      else row.push(cell.v)
    }
    rows.push(row)
  }
  return rows
}

/**
 * Rows of cells as records: the first row that says anything names the columns. `header` keeps those names as the file has them;
 * `columns` are the keys of the records, each different — a second «Price» is «Price 2», a nameless column «Column 3» — so no
 * column's values are written over another's.
 */
function toTable(cells) {
  const filled = cells.filter((row) => row.some((c) => String(c).trim() !== ''))
  if (filled.length === 0) return { columns: [], header: [], rows: [] }
  const width = Math.max(...filled.map((row) => row.length))
  const header = Array.from({ length: width }, (_, i) => String(filled[0][i] ?? '').trim())
  const columns = []
  header.forEach((name, i) => {
    const base = name || `Column ${i + 1}`
    let key = base
    for (let n = 2; columns.includes(key) || (key !== base && header.includes(key)); n++) key = `${base} ${n}`
    columns.push(key)
  })
  const rows = filled.slice(1).map((row) => Object.fromEntries(columns.map((key, i) => [key, row[i] ?? ''])))
  return { columns, header, rows }
}

/** A value as one cell holds it: a list or an object inside a record is written as JSON, nothing as an empty cell. */
function toCell(value) {
  if (value === null || value === undefined) return ''
  return typeof value === 'object' && !(value instanceof SheetDate) ? JSON.stringify(value) : value
}

function toCsvField(value) {
  const str = String(toCell(value))
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
}

function toCsv(rows, columns, header = columns) {
  const lines = rows.map((row) => columns.map((col) => toCsvField(row[col])).join(','))
  return [header.map(toCsvField).join(','), ...lines].join('\r\n')
}

/** A number the way a sheet writes one. Leading zeros, a plus sign or more digits than a cell keeps mean a code, not an amount. */
const isAmount = (text) => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && text.replace(/\D/g, '').length <= 15

/**
 * The worksheet of a table. Text stays text — except in a table whose source has nothing but text (a CSV): there a column whose every
 * filled cell is a plain number becomes numbers, each shown with the decimals it was written with, so the sheet can add them up. One
 * code among them («007») keeps the whole column text.
 */
function toSheet({ rows, columns, header, onlyText }) {
  const cells = rows.map((row) => columns.map((col) => toCell(row[col])))
  const amounts = columns.map((_, c) => onlyText && cells.every((row) => row[c] === '' || isAmount(row[c])))
  return XLSX.utils.aoa_to_sheet([header, ...cells.map((row) => row.map((v, c) => {
    if (v === '') return null
    if (v instanceof SheetDate) return { t: 'n', v: v.serial, z: v.format }
    if (!amounts[c]) return v
    const decimals = (v.split('.')[1] ?? '').length
    return { t: 'n', v: Number(v), ...(decimals ? { z: `0.${'0'.repeat(decimals)}` } : {}) }
  }))])
}

/** The lower-case extension of a path, without the dot. */
function extensionOf(filePath) {
  return (filePath.split('.').pop() || '').toLowerCase()
}

const readWorkbook = (buffer) => XLSX.read(buffer, { type: 'buffer', cellNF: true })
const sheetTable = (workbook, name) => toTable(sheetCells(workbook.Sheets[name], workbook.Workbook?.WBProps?.date1904))
const csvTable = (text, separator) => toTable(csvCells(text, separator))

/**
 * A file's table: { columns, header, rows, onlyText, otherSheets } — `onlyText`: the format has no numbers of its own (CSV);
 * `otherSheets`: the sheets of the workbook that are not in the table.
 */
function parseSource(buffer, ext) {
  if (ext === 'xlsx' || ext === 'xls') {
    const workbook = readWorkbook(buffer)
    const [first, ...others] = workbook.SheetNames
    return { ...sheetTable(workbook, first), otherSheets: others.filter((name) => workbook.Sheets[name]?.['!ref']) }
  }
  if (ext === 'json') {
    const parsed = JSON.parse(decodeText(buffer))
    const rows = Array.isArray(parsed) ? parsed : [parsed]
    if (rows.some((row) => row === null || typeof row !== 'object')) throw new Error('a list of records is needed, and it holds plain values')
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
    return { rows, columns, header: columns, otherSheets: [] }
  }
  return { ...csvTable(decodeText(buffer)), onlyText: true, otherSheets: [] }
}

function serialize(table, format) {
  const { rows, columns, header } = table
  if (format === 'csv') return Buffer.from(toCsv(rows, columns, header), 'utf-8')
  if (format === 'json') return Buffer.from(JSON.stringify(rows, null, 2), 'utf-8')
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, toSheet(table), 'Sheet1')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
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

module.exports = { SOURCE_EXTENSIONS, extensionOf, readWorkbook, sheetTable, csvTable, parseSource, serialize, toCsv, targetExists }
