const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const handler = require('./create-gif.js')
const { resize } = require('./fit.js')

const req = createRequire(__filename)

function fsCtx() {
  return {
    fs: {
      read: async (filePath) => fs.promises.readFile(filePath),
      write: async (filePath, data) => fs.promises.writeFile(filePath, data),
    },
  }
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gif-maker-test-'))
  try {
    await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// Distinct per-frame pixel data (not identical images) so a broken "only keeps last frame" bug
// would be visible if we ever inspect decoded frame content, not just numFrames().
function makeTestImageData(width, height, seed) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = (i * 37 + seed * 53) % 256
    data[i * 4 + 1] = (i * 71 + seed * 17) % 256
    data[i * 4 + 2] = (i * 113 + seed * 29) % 256
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

let pngEncodeReady
async function encodePng(imageData) {
  if (!pngEncodeReady) {
    pngEncodeReady = (async () => {
      const { init } = await import('@jsquash/png/encode.js')
      await init(readFileSync(req.resolve('@jsquash/png/codec/pkg/squoosh_png_bg.wasm')))
    })()
  }
  await pngEncodeReady
  const { encode } = await import('@jsquash/png')
  return Buffer.from(await encode(imageData))
}

function encodeBmp(imageData) {
  const bmp = require('bmp-js')
  return bmp.encode({
    data: Buffer.from(imageData.data),
    width: imageData.width,
    height: imageData.height,
  }).data
}

async function writePngFrame(dir, name, width, height, seed) {
  const p = path.join(dir, name)
  fs.writeFileSync(p, await encodePng(makeTestImageData(width, height, seed)))
  return p
}

function writeBmpFrame(dir, name, width, height, seed) {
  const p = path.join(dir, name)
  fs.writeFileSync(p, encodeBmp(makeTestImageData(width, height, seed)))
  return p
}

function readGif(filePath) {
  const omggif = require('omggif')
  return new omggif.GifReader(fs.readFileSync(filePath))
}

test('create_gif combines 3 images into one animated GIF', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 4, 4, 1),
      await writePngFrame(dir, 'b.png', 4, 4, 2),
      await writePngFrame(dir, 'c.png', 4, 4, 3),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, true)
    assert.equal(result.path, outputPath)
    assert.equal(result.frameCount, 3)
    assert.ok(fs.existsSync(outputPath))

    const reader = readGif(outputPath)
    assert.equal(reader.numFrames(), 3)
    assert.equal(reader.width, 4)
    assert.equal(reader.height, 4)
  })
})

test('create_gif defaults frame delay to 500ms (50 centiseconds)', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 2, 2, 1),
      await writePngFrame(dir, 'b.png', 2, 2, 2),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, true)
    const reader = readGif(outputPath)
    assert.equal(reader.frameInfo(0).delay, 50)
    assert.equal(reader.frameInfo(1).delay, 50)
  })
})

test('create_gif honors a custom frameDelayMs', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 2, 2, 1),
      await writePngFrame(dir, 'b.png', 2, 2, 2),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath, frameDelayMs: 200 }, fsCtx())

    assert.equal(result.success, true)
    const reader = readGif(outputPath)
    assert.equal(reader.frameInfo(0).delay, 20)
  })
})

test('create_gif loops infinitely by default', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 2, 2, 1),
      await writePngFrame(dir, 'b.png', 2, 2, 2),
    ]
    const outputPath = path.join(dir, 'out.gif')

    await handler({ paths, outputPath }, fsCtx())

    assert.equal(readGif(outputPath).loopCount(), 0)
  })
})

test('create_gif plays once when loop is false', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 2, 2, 1),
      await writePngFrame(dir, 'b.png', 2, 2, 2),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath, loop: false }, fsCtx())

    assert.equal(result.success, true)
    assert.equal(readGif(outputPath).loopCount(), null)
  })
})

test('create_gif accepts mixed source formats (png + bmp)', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 3, 3, 1),
      writeBmpFrame(dir, 'b.bmp', 3, 3, 2),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, true)
    assert.equal(readGif(outputPath).numFrames(), 2)
  })
})

test('create_gif requires at least 2 images', async () => {
  await withTempDir(async (dir) => {
    const paths = [await writePngFrame(dir, 'a.png', 2, 2, 1)]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /at least 2/i)
  })
})

test('create_gif rejects more than 20 images', async () => {
  await withTempDir(async (dir) => {
    const paths = []
    for (let i = 0; i < 21; i++) {
      paths.push(await writePngFrame(dir, `f${i}.png`, 2, 2, i))
    }
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /20/)
  })
})

test('create_gif refuses to overwrite an existing output file', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writePngFrame(dir, 'a.png', 2, 2, 1),
      await writePngFrame(dir, 'b.png', 2, 2, 2),
    ]
    const outputPath = path.join(dir, 'existing.gif')
    fs.writeFileSync(outputPath, 'not a real gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /already exists/)
    assert.equal(fs.readFileSync(outputPath, 'utf-8'), 'not a real gif')
  })
})

/** One color all over, with a one-color edge — an edge that is missing was cut off. */
async function writeFramed(dir, name, width, height, color, edge = 0) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const atEdge = x < edge || y < edge || x >= width - edge || y >= height - edge
    data.set(atEdge ? [255, 255, 0, 255] : color, (y * width + x) * 4)
  }
  const p = path.join(dir, name)
  fs.writeFileSync(p, await encodePng({ width, height, data }))
  return p
}

function frameOf(reader, n) {
  const data = new Uint8Array(reader.width * reader.height * 4)
  reader.decodeAndBlitFrameRGBA(n, data)
  return (x, y) => [...data.subarray((y * reader.width + x) * 4, (y * reader.width + x) * 4 + 4)]
}
const near = (seen, wanted) => assert.ok(seen.every((v, i) => Math.abs(v - wanted[i]) <= 12), `${seen} is not ${wanted}`)

test('create_gif shows a picture of another shape whole, between bars', async () => {
  await withTempDir(async (dir) => {
    const paths = [
      await writeFramed(dir, 'upright.png', 60, 80, [0, 0, 200, 255], 8),
      await writeFramed(dir, 'wide-1.png', 80, 60, [200, 0, 0, 255], 8),
      await writeFramed(dir, 'wide-2.png', 160, 120, [0, 160, 0, 255], 16),
    ]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())

    assert.equal(result.success, true)
    // Most pictures are wide, so the GIF is wide, as large as the largest of them.
    assert.deepEqual([result.width, result.height], [160, 120])
    assert.equal(result.bytes, fs.statSync(outputPath).size)
    assert.deepEqual(result.resized, [`${paths[0]} was 60x80`, `${paths[1]} was 80x60`])
    const reader = readGif(outputPath)
    const upright = frameOf(reader, 0) // 90 of the 160 across, 35 of bar on each side
    near(upright(10, 60), [0, 0, 0, 255])
    near(upright(150, 60), [0, 0, 0, 255])
    near(upright(80, 60), [0, 0, 200, 255])
    for (const [x, y] of [[40, 60], [119, 60], [80, 4], [80, 115]]) near(upright(x, y), [255, 255, 0, 255])
    const wide = frameOf(reader, 1)
    near(wide(80, 60), [200, 0, 0, 255])
    for (const [x, y] of [[4, 60], [155, 60], [80, 4], [80, 115]]) near(wide(x, y), [255, 255, 0, 255])
  })
})

test('create_gif keeps the bars of a see-through picture see-through', async () => {
  await withTempDir(async (dir) => {
    const holed = makeTestImageData(20, 40, 1)
    for (let i = 0; i < 100; i++) holed.data[i * 4 + 3] = 0
    const logo = path.join(dir, 'logo.png')
    fs.writeFileSync(logo, await encodePng(holed))
    const paths = [await writeFramed(dir, 'a.png', 40, 40, [200, 0, 0, 255]), logo, await writeFramed(dir, 'c.png', 40, 40, [0, 0, 200, 255])]
    const outputPath = path.join(dir, 'out.gif')

    assert.equal((await handler({ paths, outputPath }, fsCtx())).success, true)

    assert.equal(frameOf(readGif(outputPath), 1)(2, 20)[3], 0)
  })
})

test('create_gif keeps pictures of one size as they are, and makes larger ones smaller in their shape', async () => {
  await withTempDir(async (dir) => {
    const paths = [await writeFramed(dir, 'a.png', 400, 300, [200, 0, 0, 255]), await writeFramed(dir, 'b.png', 400, 300, [0, 0, 200, 255])]
    const as = async (name, more) => handler({ paths, outputPath: path.join(dir, name), ...more }, fsCtx())

    const whole = await as('whole.gif', {})
    assert.deepEqual([whole.width, whole.height, whole.resized], [400, 300, undefined])
    const small = await as('small.gif', { longestSide: 100 })
    assert.deepEqual([small.width, small.height, small.resized.length], [100, 75, 2])
    near(frameOf(readGif(path.join(dir, 'small.gif')), 1)(50, 40), [0, 0, 200, 255])
  })
})

test('a picture made smaller is the average of what was there', () => {
  // A checkerboard of single pixels: picking pixels gives black or white, averaging them gives grey.
  const width = 90, height = 60
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.fill((i + Math.floor(i / width)) % 2 * 255, i * 4, i * 4 + 3).fill(255, i * 4 + 3, i * 4 + 4)
  const out = resize({ width, height, data }, { width: 30, height: 20 })
  assert.deepEqual([out.width, out.height], [30, 20])
  for (let i = 0; i < 30 * 20; i++) near([...out.data.subarray(i * 4, i * 4 + 4)], [128, 128, 128, 255])
})

test('create_gif reports a clear error for a corrupt source file, not a crash', async () => {
  await withTempDir(async (dir) => {
    const good = await writePngFrame(dir, 'a.png', 2, 2, 1)
    const corrupt = path.join(dir, 'corrupt.png')
    fs.writeFileSync(corrupt, 'this is not actually a png file')
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths: [good, corrupt], outputPath }, fsCtx())

    assert.equal(result.success, false)
    assert.match(result.error, /corrupt\.png/)
    assert.ok(!fs.existsSync(outputPath), 'no partial output file should be written on decode failure')
  })
})

test('create_gif maps an overflow color to its nearest palette entry, not a fixed index', async () => {
  await withTempDir(async (dir) => {
    // A 50x50 image (2500 px — comfortably clears the encoder's local-palette + LZW overhead
    // for 2 frames of exactly 256 colors each): the first 256 pixels (raster order) form a red/
    // green gradient with 256 distinct colors — (i, 255-i, 0) for i in 0..255 — filling the
    // palette budget exactly. The remaining pixels are all (128, 128, 128), a color not present
    // in that gradient, forcing every one of them through the overflow path. Nearest-color search
    // over the gradient should land near i=127/128 (R and G both close to 127), not snap to
    // color(0) = (0, 255, 0) — the old behavior that crushed every overflow pixel to a fixed index.
    const width = 50, height = 50
    const data = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      if (i < 256) {
        data[i * 4] = i
        data[i * 4 + 1] = 255 - i
        data[i * 4 + 2] = 0
      } else {
        data[i * 4] = 128
        data[i * 4 + 1] = 128
        data[i * 4 + 2] = 128
      }
      data[i * 4 + 3] = 255
    }
    const p = path.join(dir, 'gradient.png')
    fs.writeFileSync(p, await encodePng({ width, height, data }))

    const paths = [p, await writePngFrame(dir, 'b.png', width, height, 2)]
    const outputPath = path.join(dir, 'out.gif')

    const result = await handler({ paths, outputPath }, fsCtx())
    assert.equal(result.success, true)

    const reader = readGif(outputPath)
    const pixels = new Uint8Array(width * height * 4)
    reader.decodeAndBlitFrameRGBA(0, pixels)
    // Pixel 256 is the first overflow pixel (index 256 in raster order, i.e. row 12, col 16).
    const r = pixels[256 * 4]
    const g = pixels[256 * 4 + 1]
    assert.ok(r > 80 && r < 176, `expected R near the gradient midpoint (~127), got ${r}`)
    assert.ok(g > 80 && g < 176, `expected G near the gradient midpoint (~127), got ${g}`)
    assert.ok(!(r === 0 && g === 255), 'overflow pixel must not be crushed to the fixed color(0) index')
  })
})

test('create_gif requires paths and outputPath', async () => {
  const result = await handler({ paths: ['x.png'] }, fsCtx())
  assert.equal(result.success, false)
  assert.match(result.error, /required/)
})

test('create_gif keeps the look of busy pictures, and no frame is cut short', async () => {
  await withTempDir(async (dir) => {
    const width = 120, height = 120
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const data = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) data.set([random() * 255, random() * 255, random() * 255, 255], i * 4)
    const paths = [1, 2].map((n) => path.join(dir, `${n}.png`))
    for (const p of paths) fs.writeFileSync(p, await encodePng({ width, height, data }))
    const outputPath = path.join(dir, 'out.gif')

    assert.equal((await handler({ paths, outputPath }, fsCtx())).success, true)

    assert.ok(fs.statSync(outputPath).size > width * height * 2, 'the frames take more than a byte per pixel')
    const reader = readGif(outputPath)
    assert.equal(reader.numFrames(), 2)
    const pixels = new Uint8Array(width * height * 4)
    reader.decodeAndBlitFrameRGBA(1, pixels)
    const off = pixels.reduce((sum, v, i) => sum + Math.abs(v - data[i]), 0) / (width * height * 3)
    assert.ok(off < 20, `colors are ${off.toFixed(1)} off on average`)
  })
})

test('the code that reads pictures is the same as the image converter\'s', () => {
  assert.equal(fs.readFileSync(path.join(__dirname, 'codecs.js'), 'utf-8'), fs.readFileSync(path.join(__dirname, '../../image-converter/tools/codecs.js'), 'utf-8'))
})
