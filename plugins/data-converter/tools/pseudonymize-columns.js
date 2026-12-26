// Replace the values of chosen columns with pseudonyms that are consistent within each column (the same value always gets
// the same pseudonym) and reversible through a key file written beside the copy. The source file is never changed.
const { SOURCE_EXTENSIONS, extensionOf, parseSource, serialize, toCsv, targetExists } = require('./tabular')

/** The file name of a path, without its folder or extension. */
function stemOf(filePath) {
  const name = filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** The folder part of a path (its own separator kept); "" when the path has none. */
function folderOf(filePath) {
  const cut = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return cut > 0 ? filePath.slice(0, cut) : ''
}

/** `folder` + `name`, with the folder's own separator. */
function joinPath(folder, name) {
  if (folder.endsWith('/') || folder.endsWith('\\')) return `${folder}${name}`
  return `${folder}${folder.includes('\\') && !folder.includes('/') ? '\\' : '/'}${name}`
}

/** A column's pseudonym prefix: its name with whitespace folded to underscores, so "First name" reads "First_name-0001". */
function prefixFor(column) {
  return String(column).trim().replace(/\s+/g, '_') || 'Value'
}

function isEmpty(value) {
  return value === null || value === undefined || String(value).trim() === ''
}

/**
 * Pseudonymize `columns` of `rows` in place of a copy. Returns the new rows and the key entries
 * ({ column, pseudonym, original }) in the order the pseudonyms were first given out. Empty cells stay empty.
 */
function pseudonymize(rows, columns) {
  const maps = new Map(columns.map((c) => [c, new Map()]))
  const key = []
  const out = rows.map((row) => {
    const copy = { ...row }
    for (const column of columns) {
      const original = row[column]
      if (isEmpty(original)) continue
      const map = maps.get(column)
      const text = String(original).trim() // a space around a name does not make it another person
      let pseudonym = map.get(text)
      if (pseudonym === undefined) {
        pseudonym = `${prefixFor(column)}-${String(map.size + 1).padStart(4, '0')}`
        map.set(text, pseudonym)
        key.push({ column, pseudonym, original: text })
      }
      copy[column] = pseudonym
    }
    return copy
  })
  return { rows: out, key }
}

/** Text as it is compared: one Unicode form, no letter case; and for a phone-like value its digits alone, however they are spaced. */
const fold = (value) => String(value).normalize('NFC').toLowerCase()
const digitsOf = (text) => text.replace(/(\d)[\s().-]+(?=\d)/g, '$1')

/** A test for «this text contains one of these words» whose cost does not grow with the number of words: one lookup per length. */
function finder(words) {
  const set = new Set(words)
  const lengths = [...new Set(words.map((w) => w.length))].sort((a, b) => a - b)
  return (text) => {
    for (const n of lengths) {
      if (n > text.length) return false
      for (let i = 0; i + n <= text.length; i++) if (set.has(text.slice(i, i + n))) return true
    }
    return false
  }
}

/**
 * The columns that were not replaced and still say a replaced value in their text — a memo that names the customer. Returns
 * [{ column, rows }] with the number of rows. Values under three characters are left out: they are found inside other words.
 */
function stillNamed(rows, columns, allColumns, key) {
  const words = [...new Set(key.map((k) => fold(k.original).trim()))].filter((w) => [...w].length >= 3)
  const numbers = [...new Set(words.map((w) => (/^[+\d\s().-]+$/.test(w) ? w.replace(/\D/g, '') : '')))].filter((n) => n.length >= 7)
  const hasWord = finder(words)
  const hasNumber = finder(numbers)
  return allColumns.filter((c) => !columns.includes(c)).flatMap((column) => {
    const count = rows.filter((row) => {
      if (isEmpty(row[column])) return false
      const text = fold(row[column])
      return hasWord(text) || hasNumber(digitsOf(text))
    }).length
    return count > 0 ? [{ column, rows: count }] : []
  })
}

module.exports = async function handler(params, ctx) {
  const { path: sourcePath, columns, outputFolder } = params
  if (!sourcePath || !outputFolder || !Array.isArray(columns) || columns.length === 0) {
    return { success: false, error: 'path, outputFolder and at least one column name are required' }
  }
  const sourceExt = extensionOf(sourcePath)
  if (!SOURCE_EXTENSIONS.has(sourceExt)) {
    return { success: false, error: `Unsupported file format: .${sourceExt}. Supported: csv, json, xlsx, xls` }
  }
  // A copy of a copy pseudonymizes pseudonyms and writes a second key that maps them to the first copy's pseudonyms — never
  // what is wanted, and an easy step for a small model that reads the copy it just made as a new table.
  if (/\.pseudonymized(\.key)?$/i.test(stemOf(sourcePath))) {
    return {
      success: false,
      error: `${sourcePath} is already a pseudonymized copy (or its key). Pseudonymize the original file instead — the copy is the finished result.`,
    }
  }
  // outputFolder names a folder. Given the data file itself (or another data file), the writes would try to make a folder of
  // it and fail with a file-system error that says nothing about the argument.
  if (SOURCE_EXTENSIONS.has(extensionOf(outputFolder)) && (await targetExists(ctx, outputFolder))) {
    const folder = folderOf(outputFolder)
    return {
      success: false,
      error: `outputFolder must be a folder, but ${outputFolder} is a file.${folder ? ` To write beside it, pass outputFolder: ${folder}` : ''}`,
    }
  }
  const outputExt = sourceExt === 'xls' ? 'xlsx' : sourceExt
  // Both files go in the folder the call names (granted to this tool for the call): the copy is what may be shared, the key
  // is what must not be.
  const stem = stemOf(sourcePath)
  const outputPath = joinPath(outputFolder, `${stem}.pseudonymized.${outputExt}`)
  const keyPath = joinPath(outputFolder, `${stem}.pseudonymized.key.csv`)

  for (const target of [outputPath, keyPath]) {
    if (await targetExists(ctx, target)) return { success: false, error: `${target} already exists` }
  }

  let buffer
  try {
    buffer = await ctx.fs.read(sourcePath)
  } catch (e) {
    return { success: false, error: `Failed to read source file: ${e.message}` }
  }
  let table
  try {
    table = parseSource(buffer, sourceExt)
  } catch (e) {
    return { success: false, error: `Failed to parse source file: ${e.message}` }
  }

  const missing = columns.filter((c) => !table.columns.includes(c))
  if (missing.length > 0) {
    return {
      success: false,
      error: `No column named ${missing.map((c) => `"${c}"`).join(', ')}. The file's columns are: ${table.columns.map((c) => `"${c}"`).join(', ')}`,
    }
  }

  const { rows, key } = pseudonymize(table.rows, columns)
  try {
    await ctx.fs.write(outputPath, serialize({ ...table, rows }, outputExt))
    await ctx.fs.write(keyPath, Buffer.from(toCsv(key, ['column', 'pseudonym', 'original']), 'utf-8'))
  } catch (e) {
    return { success: false, error: `Failed to write the pseudonymized copy: ${e.message}` }
  }

  const left = stillNamed(rows, columns, table.columns, key)
  const keyNote = 'Keep the key file private — it maps each pseudonym back to its value.'
  const sheetsNote = table.otherSheets.length > 0 ? ` Only the first sheet is in the copy; the workbook also has: ${table.otherSheets.join(', ')}.` : ''
  return {
    success: true,
    path: outputPath,
    keyPath,
    rowCount: rows.length,
    columns,
    pseudonymCount: key.length,
    ...(left.length > 0 ? { stillNamed: left } : {}),
    note: left.length > 0
      ? `The copy is NOT ready to share: ${left.map((l) => `"${l.column}" (${l.rows} ${l.rows === 1 ? 'row' : 'rows'})`).join(', ')} still ${left.length === 1 ? 'contains' : 'contain'} values that were replaced in the named columns. Remove them from the copy, or drop the column from it. ${keyNote}${sheetsNote}`
      : `Only the named columns were replaced. No other column repeats their values, but people who are in none of the named columns are not looked for — read any free-text column before sharing. ${keyNote}${sheetsNote}`,
  }
}

module.exports.pseudonymize = pseudonymize
