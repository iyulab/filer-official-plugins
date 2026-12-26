// Reading and writing pictures. image-converter and gif-maker each carry this file, the same to the letter — a plugin is installed on
// its own; a test in gif-maker compares the two.
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const req = createRequire(__filename)

let pngReady, jpegReady, webpReady

async function ensurePng() {
  if (!pngReady) {
    pngReady = (async () => {
      const { init } = await import('@jsquash/png/decode.js')
      await init(readFileSync(req.resolve('@jsquash/png/codec/pkg/squoosh_png_bg.wasm')))
    })()
  }
  await pngReady
  return import('@jsquash/png')
}

async function ensureJpeg() {
  if (!jpegReady) {
    jpegReady = (async () => {
      const { init: initDec } = await import('@jsquash/jpeg/decode.js')
      const { init: initEnc } = await import('@jsquash/jpeg/encode.js')
      const decMod = await WebAssembly.compile(readFileSync(req.resolve('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')))
      const encMod = await WebAssembly.compile(readFileSync(req.resolve('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')))
      await initDec(decMod)
      await initEnc(encMod)
    })()
  }
  await jpegReady
  return import('@jsquash/jpeg')
}

async function ensureWebp() {
  if (!webpReady) {
    webpReady = (async () => {
      const { init: initDec } = await import('@jsquash/webp/decode.js')
      const { init: initEnc } = await import('@jsquash/webp/encode.js')
      const decMod = await WebAssembly.compile(readFileSync(req.resolve('@jsquash/webp/codec/dec/webp_dec.wasm')))
      const encMod = await WebAssembly.compile(readFileSync(req.resolve('@jsquash/webp/codec/enc/webp_enc.wasm')))
      await initDec(decMod)
      await initEnc(encMod)
    })()
  }
  await webpReady
  return import('@jsquash/webp')
}

function decodeGif(buffer) {
  const omggif = require('omggif')
  const reader = new omggif.GifReader(buffer)
  const { width, height } = reader
  const data = new Uint8ClampedArray(width * height * 4)
  reader.decodeAndBlitFrameRGBA(0, data)
  return { width, height, data, frames: reader.numFrames() }
}

/** The picture on a white page, for a format that has no see-through pixels: left alone, those would turn black. */
function onWhite({ width, height, data }) {
  const out = new Uint8ClampedArray(data.length)
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255
    for (let c = 0; c < 3; c++) out[i + c] = data[i + c] * a + 255 * (1 - a)
    out[i + 3] = 255
  }
  return { width, height, data: out }
}

/**
 * At most `limit` colors that stand for all of `counts` (color → pixels): the group of colors that varies most is cut in two at its
 * middle pixel until there are enough groups, and each group becomes its average. Returns the colors and each color's place in them.
 */
function chooseColors(counts, limit) {
  const part = (color, c) => (color >> (16 - c * 8)) & 0xff
  const describe = (colors) => {
    const spread = [0, 1, 2].map((c) => {
      let low = 255, high = 0
      for (const color of colors) { low = Math.min(low, part(color, c)); high = Math.max(high, part(color, c)) }
      return high - low
    })
    const widest = Math.max(...spread)
    return { colors, widest, channel: spread.indexOf(widest) }
  }
  const groups = [describe([...counts.keys()])]
  while (groups.length < limit) {
    const at = groups.reduce((best, g, i) => (g.widest > groups[best].widest ? i : best), 0)
    const { colors, widest, channel } = groups[at]
    if (widest === 0) break
    colors.sort((x, y) => part(x, channel) - part(y, channel))
    const half = colors.reduce((n, color) => n + counts.get(color), 0) / 2
    let cut = 0
    for (let n = 0; cut < colors.length - 1 && (cut === 0 || n < half); cut++) n += counts.get(colors[cut])
    groups.splice(at, 1, describe(colors.slice(0, cut)), describe(colors.slice(cut)))
  }
  const places = new Map()
  const palette = groups.map(({ colors }, place) => {
    const sum = [0, 0, 0]
    let pixels = 0
    for (const color of colors) {
      const n = counts.get(color)
      pixels += n
      for (let c = 0; c < 3; c++) sum[c] += part(color, c) * n
      places.set(color, place)
    }
    const [r, g, b] = sum.map((v) => Math.round(v / pixels))
    return (r << 16) | (g << 8) | b
  })
  return { palette, places }
}

/** The picture in at most 256 colors: { palette, indexed, transparent } — `transparent` is the place of see-through, or null. */
function indexColors(imageData) {
  const { width, height, data } = imageData
  // GIF is palette-indexed: 256 colors, one of them given up for see-through when the picture has any (a pixel is either see-through
  // or not — half-way ones go onto white).
  const seeThrough = (i) => data[i * 4 + 3] < 128
  const flat = onWhite(imageData).data
  const counts = new Map()
  let holes = false
  for (let i = 0; i < width * height; i++) {
    if (seeThrough(i)) { holes = true; continue }
    const color = (flat[i * 4] << 16) | (flat[i * 4 + 1] << 8) | flat[i * 4 + 2]
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }
  const { palette, places } = counts.size > 0 ? chooseColors(counts, holes ? 255 : 256) : { palette: [], places: new Map() }
  const transparent = holes ? palette.push(0) - 1 : null
  const indexed = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) {
    indexed[i] = seeThrough(i) ? transparent : places.get((flat[i * 4] << 16) | (flat[i * 4 + 1] << 8) | flat[i * 4 + 2])
  }
  // omggif takes a palette whose length is a power of two.
  let paletteSize = 2
  while (paletteSize < palette.length) paletteSize *= 2
  while (palette.length < paletteSize) palette.push(0)
  return { palette, indexed, transparent }
}

function encodeGif(imageData) {
  const omggif = require('omggif')
  const { width, height } = imageData
  const { palette, indexed, transparent } = indexColors(imageData)
  const buf = Buffer.alloc(width * height * 4 + 1024)
  const writer = new omggif.GifWriter(buf, width, height, { palette })
  writer.addFrame(0, 0, width, height, indexed, transparent === null ? {} : { transparent })
  return buf.subarray(0, writer.end())
}

/** Where a color sits in a 32-bit BMP's pixel, from its mask; null for a mask that is not one whole byte. */
const byteOf = (mask) => ({ 0xff: 0, 0xff00: 1, 0xff0000: 2, 0xff000000: 3 })[mask >>> 0] ?? null

/**
 * A 24- or 32-bit BMP, read here from the pixel offset its header gives; bmp-js reads right after a 40-byte header, and the pixels are
 * somewhere else in the longer header current programs write. Returns null for any other kind (few colors, compressed, 16-bit).
 */
function decodeTrueColorBmp(buffer) {
  const headerSize = buffer.readUInt32LE(14)
  if (headerSize < 40) return null
  const width = buffer.readInt32LE(18)
  const rows = buffer.readInt32LE(22)
  const bits = buffer.readUInt16LE(28)
  const compression = buffer.readUInt32LE(30)
  if (!(bits === 24 && compression === 0) && !(bits === 32 && (compression === 0 || compression === 3))) return null
  const at = compression === 3 ? [54, 58, 62].map((o) => byteOf(buffer.readUInt32LE(o))) : [2, 1, 0]
  if (at.includes(null)) return null
  const alphaAt = bits === 32 ? 6 - at[0] - at[1] - at[2] : null
  const height = Math.abs(rows)
  const step = bits / 8
  const stride = Math.ceil((width * step) / 4) * 4
  const from = buffer.readUInt32LE(10)
  if (width <= 0 || from + stride * height - (stride - width * step) > buffer.length) throw new Error('the file is cut short')
  const data = new Uint8ClampedArray(width * height * 4)
  let anyAlpha = false
  for (let y = 0; y < height; y++) {
    const line = from + (rows > 0 ? height - 1 - y : y) * stride
    for (let x = 0; x < width; x++) {
      const p = line + x * step
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) data[i + c] = buffer[p + at[c]]
      data[i + 3] = alphaAt === null ? 255 : buffer[p + alphaAt]
      if (data[i + 3] !== 0) anyAlpha = true
    }
  }
  // Many programs leave the fourth byte at zero and mean a solid picture.
  if (!anyAlpha) for (let i = 3; i < data.length; i += 4) data[i] = 255
  return { width, height, data }
}

function decodeBmp(buffer) {
  const own = buffer.length >= 54 && buffer.toString('latin1', 0, 2) === 'BM' ? decodeTrueColorBmp(buffer) : null
  if (own) return own
  // bmp-js looks right after a 40-byte header for the color table, or for four masks with the pixels behind them: laid out that way here.
  const masked = buffer.readUInt32LE(30) === 3
  const rest = masked ? [buffer.subarray(54, 66), Buffer.alloc(4), buffer.subarray(buffer.readUInt32LE(10))] : [buffer.subarray(14 + buffer.readUInt32LE(14))]
  const { width, height, data } = require('bmp-js').decode(Buffer.concat([buffer.subarray(0, 54), ...rest]))
  const out = new Uint8ClampedArray(data.length)
  // It answers alpha, blue, green, red — and an alpha of zero for pictures that have none.
  for (let i = 0; i < data.length; i += 4) out.set([data[i + 3], data[i + 2], data[i + 1], 255], i)
  return { width, height, data: out }
}

function encodeBmp(imageData) {
  const { width, height, data } = onWhite(imageData)
  const abgr = Buffer.alloc(data.length) // the order bmp-js takes
  for (let i = 0; i < data.length; i += 4) { abgr[i] = 255; abgr[i + 1] = data[i + 2]; abgr[i + 2] = data[i + 1]; abgr[i + 3] = data[i] }
  return require('bmp-js').encode({ data: abgr, width, height }).data
}

async function decodeToImageData(buffer, sourceExt) {
  switch (sourceExt) {
    case 'png': {
      const { decode } = await ensurePng()
      return decode(buffer)
    }
    case 'jpg':
    case 'jpeg': {
      const { decode } = await ensureJpeg()
      // A phone stores the picture as the sensor saw it, with a note to turn it. The other formats have no such note: turn it now.
      return decode(buffer, { preserveOrientation: true })
    }
    case 'webp': {
      const { decode } = await ensureWebp()
      return decode(buffer)
    }
    case 'gif':
      return decodeGif(buffer)
    case 'bmp':
      return decodeBmp(buffer)
    default:
      throw new Error(`No decoder for .${sourceExt}`)
  }
}

async function encodeFromImageData(imageData, targetFormat) {
  switch (targetFormat) {
    case 'png': {
      const { encode } = await ensurePng()
      return Buffer.from(await encode(imageData))
    }
    case 'jpg': {
      const { encode } = await ensureJpeg()
      return Buffer.from(await encode(onWhite(imageData), { quality: 85 }))
    }
    case 'webp': {
      const { encode } = await ensureWebp()
      return Buffer.from(await encode(imageData, { quality: 85 }))
    }
    case 'gif':
      return encodeGif(imageData)
    case 'bmp':
      return encodeBmp(imageData)
    default:
      throw new Error(`No encoder for .${targetFormat}`)
  }
}

module.exports = { decodeToImageData, encodeFromImageData, indexColors }
