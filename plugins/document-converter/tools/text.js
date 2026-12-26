// The text of a file as the program that saved it meant it. A note saved by an older Korean Windows program is CP949, not UTF-8, and
// some are UTF-16; read as UTF-8, every word in them turns into replacement marks. A web page can name its own charset. A file that is
// none of these is refused — a guess would write wrong words into a file that looks converted.

/** The share of a text's non-ASCII characters that are Hangul syllables: other languages' bytes can be valid CP949 by accident. */
function mostlyHangul(text) {
  const beyond = [...text].filter((c) => c > '\x7f')
  return beyond.length > 0 && beyond.filter((c) => c >= '가' && c <= '힣').length / beyond.length >= 0.7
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
  throw new Error('its text is neither Unicode nor Korean (CP949). Save it as UTF-8 first.')
}

module.exports = { decodeText }
