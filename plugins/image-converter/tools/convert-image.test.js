const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const handler = require('./convert-image.js')
const { encodeFromImageData, decodeToImageData } = require('./codecs.js')

function fsCtx() {
  return {
    fs: {
      read: async (filePath) => fs.promises.readFile(filePath),
      write: async (filePath, data) => fs.promises.writeFile(filePath, data),
    },
  }
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-converter-test-'))
  try {
    await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// 4x4 synthetic RGBA image, guaranteed-valid by construction (not a hand-typed binary fixture — a
// hand-typed base64 PNG can be silently corrupt, and the test then fails for the wrong reason).
// width/height default to 4x4 (16 distinct colors, a power of two by construction); pass a smaller
// pair to get a non-power-of-two distinct color count (each pixel's color is unique by formula).
function makeTestImageData(width = 4, height = 4) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = (i * 37) % 256
    data[i * 4 + 1] = (i * 71) % 256
    data[i * 4 + 2] = (i * 113) % 256
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

async function writeTestSource(dir, format, imageData = makeTestImageData()) {
  const sourcePath = path.join(dir, `sample.${format}`)
  const bytes = await encodeFromImageData(imageData, format)
  fs.writeFileSync(sourcePath, bytes)
  return sourcePath
}

test('convert_image converts png to webp', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'png')
    const outputPath = path.join(dir, 'sample.webp')

    const result = await handler({ path: sourcePath, targetFormat: 'webp', outputPath }, fsCtx())

    assert.equal(result.success, true)
    assert.equal(result.path, outputPath)
    assert.equal(result.width, 4)
    assert.equal(result.height, 4)
    assert.ok(fs.existsSync(outputPath))
    assert.ok(fs.statSync(outputPath).size > 0)
  })
})

test('convert_image converts jpg to png', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'jpg')
    const outputPath = path.join(dir, 'sample.png')

    const result = await handler({ path: sourcePath, targetFormat: 'png', outputPath }, fsCtx())

    assert.equal(result.success, true)
    const decoded = await decodeToImageData(fs.readFileSync(outputPath), 'png')
    assert.equal(decoded.width, 4)
    assert.equal(decoded.height, 4)
  })
})

test('convert_image converts png to gif and back', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'png')
    const gifPath = path.join(dir, 'sample.gif')

    const toGif = await handler({ path: sourcePath, targetFormat: 'gif', outputPath: gifPath }, fsCtx())
    assert.equal(toGif.success, true)

    const backPath = path.join(dir, 'roundtrip.png')
    const toPng = await handler({ path: gifPath, targetFormat: 'png', outputPath: backPath }, fsCtx())
    assert.equal(toPng.success, true)
    assert.equal(toPng.width, 4)
    assert.equal(toPng.height, 4)
  })
})

test('convert_image converts png to gif with a non-power-of-two distinct color count', async () => {
  await withTempDir(async (dir) => {
    // 3x1 image = exactly 3 distinct colors (not a power of two) — the 4x4/16-color default fixture
    // above never exercises this path, which is why the roundtrip test never caught the crash.
    const sourcePath = await writeTestSource(dir, 'png', makeTestImageData(3, 1))
    const gifPath = path.join(dir, 'sample.gif')

    const result = await handler({ path: sourcePath, targetFormat: 'gif', outputPath: gifPath }, fsCtx())

    assert.equal(result.success, true)
    assert.ok(fs.existsSync(gifPath))
  })
})

test('convert_image converts png to bmp and back losslessly', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'png')
    const bmpPath = path.join(dir, 'sample.bmp')

    const toBmp = await handler({ path: sourcePath, targetFormat: 'bmp', outputPath: bmpPath }, fsCtx())
    assert.equal(toBmp.success, true)

    const decoded = await decodeToImageData(fs.readFileSync(bmpPath), 'bmp')
    assert.equal(decoded.width, 4)
    assert.equal(decoded.height, 4)
  })
})

test('convert_image refuses to overwrite an existing output file', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'png')
    const outputPath = path.join(dir, 'existing.jpg')
    fs.writeFileSync(outputPath, 'not a real jpg')

    const result = await handler({ path: sourcePath, targetFormat: 'jpg', outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /already exists/)
    assert.equal(fs.readFileSync(outputPath, 'utf-8'), 'not a real jpg')
  })
})

test('convert_image rejects svg as a source', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = path.join(dir, 'sample.svg')
    fs.writeFileSync(sourcePath, '<svg></svg>')
    const outputPath = path.join(dir, 'sample.png')

    const result = await handler({ path: sourcePath, targetFormat: 'png', outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /vector/i)
  })
})

test('convert_image rejects converting to the same format', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = await writeTestSource(dir, 'png')
    const outputPath = path.join(dir, 'sample2.png')

    const result = await handler({ path: sourcePath, targetFormat: 'png', outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /already in png format/)
  })
})

test('convert_image reports a clear error for a corrupt source file, not a crash', async () => {
  await withTempDir(async (dir) => {
    const sourcePath = path.join(dir, 'corrupt.png')
    fs.writeFileSync(sourcePath, 'this is not actually a png file')
    const outputPath = path.join(dir, 'out.webp')

    const result = await handler({ path: sourcePath, targetFormat: 'webp', outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /Failed to decode source image/)
    assert.ok(!fs.existsSync(outputPath), 'no partial output file should be written on decode failure')
  })
})

test('convert_image requires path, targetFormat, and outputPath', async () => {
  const result = await handler({ path: 'x.png' }, fsCtx())
  assert.equal(result.success, false)
  assert.match(result.error, /required/)
})

/** A picture whose pixels come from `paint(x, y)` → [r, g, b, a]. */
function paint(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 4)
  return { width, height, data }
}
const pixel = (image, x, y) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by)

/** Converts `bytes` and returns the result and the new picture's pixels. */
async function convert(name, bytes, targetFormat) {
  let out
  await withTempDir(async (dir) => {
    const sourcePath = path.join(dir, name)
    fs.writeFileSync(sourcePath, bytes)
    const outputPath = path.join(dir, `out.${targetFormat}`)
    const result = await handler({ path: sourcePath, targetFormat, outputPath }, fsCtx())
    assert.equal(result.success, true, result.error)
    const written = fs.readFileSync(outputPath)
    out = { result, written, image: await decodeToImageData(written, targetFormat) }
  })
  return out
}

/** A 2×2 BMP written byte by byte, red and green over blue and white: what the format says, not what this plugin writes. */
function bmpBytes({ header = 40, bits = 24, masks = null, fourth = 0 }) {
  const pixels = [[0, 0, 255], [255, 255, 255], [255, 0, 0], [0, 255, 0]] // from the bottom row up
  const body = bits === 24
    ? [...pixels.slice(0, 2), null, ...pixels.slice(2), null].flatMap((p) => (p ? [p[2], p[1], p[0]] : [0, 0]))
    : pixels.flatMap(([r, g, b]) => [b, g, r, fourth])
  const head = Buffer.alloc(14 + header)
  head.write('BM')
  head.writeUInt32LE(head.length, 10)
  head.writeUInt32LE(header, 14)
  head.writeInt32LE(2, 18)
  head.writeInt32LE(2, 22)
  head.writeUInt16LE(1, 26)
  head.writeUInt16LE(bits, 28)
  if (masks) { head.writeUInt32LE(3, 30); masks.forEach((m, i) => head.writeUInt32LE(m, 54 + i * 4)) }
  return Buffer.concat([head, Buffer.from(body)])
}

test('a BMP keeps its colors, whatever header it was written with', async () => {
  const kinds = [{}, { header: 124 }, { bits: 32 }, { bits: 32, fourth: 255 }, { header: 124, bits: 32, fourth: 255, masks: [0xff0000, 0xff00, 0xff, 0xff000000] }]
  for (const kind of kinds) {
    const { image } = await convert('a.bmp', bmpBytes(kind), 'png')
    assert.deepEqual([pixel(image, 0, 0), pixel(image, 1, 0), pixel(image, 0, 1), pixel(image, 1, 1)],
      [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]], JSON.stringify(kind))
  }
})

test('a BMP of few colors keeps them, with a short or a long header', async () => {
  for (const header of [40, 124]) {
    const head = bmpBytes({ header }).subarray(0, 14 + header)
    head.writeUInt16LE(8, 28)
    head.writeUInt32LE(2, 46)
    const table = Buffer.from([0, 0, 200, 0, 40, 160, 20, 0]) // blue, green, red, unused
    head.writeUInt32LE(14 + header + table.length, 10)
    const { image } = await convert('a.bmp', Buffer.concat([head, table, Buffer.from([0, 1, 0, 0, 1, 0, 0, 0])]), 'png')
    assert.deepEqual([pixel(image, 0, 0), pixel(image, 1, 0)], [[20, 160, 40, 255], [200, 0, 0, 255]])
  }
})

test('a BMP written here has blue first in the file, as the format says', async () => {
  const { written } = await convert('a.png', await encodeFromImageData(paint(1, 1, () => [10, 20, 30, 255]), 'png'), 'bmp')
  assert.deepEqual([...written.subarray(54, 57)], [30, 20, 10])
})

test('what is see-through becomes white in JPEG and BMP, and stays see-through in GIF and WebP', async () => {
  const logo = await encodeFromImageData(paint(32, 32, (x) => (x < 16 ? [200, 30, 60, 255] : [0, 0, 0, 0])), 'png')
  for (const format of ['jpg', 'bmp']) assert.ok(near(pixel((await convert('a.png', logo, format)).image, 28, 16), [255, 255, 255, 255], 3), format)
  for (const format of ['gif', 'webp']) {
    const { image } = await convert('a.png', logo, format)
    assert.equal(pixel(image, 28, 16)[3], 0, format)
    assert.ok(near(pixel(image, 4, 16), [200, 30, 60, 255], 4), format)
  }
})

test('a picture of thousands of colors keeps its look as a GIF', async () => {
  const at = (x, y) => [x * 4, y * 4, 255 - x * 2, 255]
  const { image } = await convert('a.png', await encodeFromImageData(paint(64, 64, at), 'png'), 'gif')
  for (const [x, y] of [[2, 2], [60, 4], [5, 60], [60, 60], [32, 32]]) assert.ok(near(pixel(image, x, y), at(x, y), 24), `${x},${y}: ${pixel(image, x, y)} for ${at(x, y)}`)
})

test('a phone photo stored on its side comes out upright', async () => {
  // Stored 32 wide and 16 high, red on the left; «turn a quarter to the right» puts the red on top.
  const jpeg = await encodeFromImageData(paint(32, 16, (x) => (x < 16 ? [220, 20, 20, 255] : [20, 20, 220, 255])), 'jpg')
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex')
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, tiff.length + 8]), Buffer.from('Exif\0\0', 'latin1'), tiff])
  const { result, image } = await convert('a.jpg', Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]), 'png')
  assert.deepEqual([result.width, result.height], [16, 32])
  assert.ok(near(pixel(image, 8, 4), [220, 20, 20, 255], 8) && near(pixel(image, 8, 28), [20, 20, 220, 255], 8))
})

test('a GIF that moves says that only its first frame was converted', async () => {
  const { GifWriter } = require('omggif')
  const buf = Buffer.alloc(1024)
  const writer = new GifWriter(buf, 2, 2, { palette: [0xff0000, 0x00ff00] })
  writer.addFrame(0, 0, 2, 2, [0, 0, 0, 0])
  writer.addFrame(0, 0, 2, 2, [1, 1, 1, 1])
  const { result, image } = await convert('a.gif', buf.subarray(0, writer.end()), 'png')
  assert.match(result.note, /first of its 2 frames/)
  assert.deepEqual(pixel(image, 0, 0), [255, 0, 0, 255])
})
