// The text of a file as the program that saved it meant it. A note saved by an older Korean Windows program is CP949, not UTF-8, and
// some are UTF-16; read as UTF-8, every word in them turns into replacement marks. A web page can name its own charset. What is none
// of these is Western European when it reads as such, and refused otherwise — a guess would write wrong words into a file that looks converted.

/** The share of a text's non-ASCII characters that are Hangul syllables: other languages' bytes can be valid CP949 by accident. */
function mostlyHangul(text) {
  const beyond = [...text].filter((c) => c > '\x7f')
  return beyond.length > 0 && beyond.filter((c) => c >= '가' && c <= '힣').length / beyond.length >= 0.7
}

/**
 * UTF-8 with a damaged byte or two (a file cut in the middle of a character) is still UTF-8: read as anything else, every good word in
 * it would be wrong. Null when there is more damage than that.
 */
function damagedUtf8(buffer) {
  const text = new TextDecoder('utf-8').decode(buffer)
  const beyond = [...text].filter((c) => c > '\x7f')
  const bad = beyond.filter((c) => c === '\ufffd').length
  return bad * 10 <= beyond.length - bad ? text : null
}

/**
 * Western European text (Windows-1252), which a CSV saved by an English, French or German Excel is. Its accented letters stand among
 * plain ones; bytes of another language read this way are mostly accented letters, or characters nobody writes.
 */
function western(buffer) {
  const text = new TextDecoder('windows-1252').decode(buffer)
  if (/[\x80-\x9f]/.test(text)) return null
  const plain = text.match(/[a-z]/gi)?.length ?? 0
  const accented = [...text].filter((c) => c > '\x7f').length
  return accented * 3 <= plain ? text : null
}

function tryDecode(buffer, encoding) {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(buffer)
  /* eslint-disable-next-line local/no-silent-catch -- the answer to the question asked: these bytes are not text in that encoding. */
  } catch {
    return null
  }
}

/** @param {string} [declared] the charset the file itself names, used when its bytes are valid text in it */
function decodeText(buffer, declared) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer)
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer)
  const utf8 = tryDecode(buffer, 'utf-8') // drops the mark at the start of the file, if there is one
  if (utf8 !== null) return utf8
  const named = declared ? tryDecode(buffer, declared) : null
  if (named !== null) return named
  const korean = tryDecode(buffer, 'euc-kr')
  if (korean !== null && mostlyHangul(korean)) return korean
  const other = damagedUtf8(buffer) ?? western(buffer)
  if (other !== null) return other
  throw new Error('the encoding of its text is not known. Save it as UTF-8 first.')
}

module.exports = { decodeText }
