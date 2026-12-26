const { decodeToImageData, indexColors } = require('./codecs.js')
const { atMost, chooseCanvas, placeOn, resize } = require('./fit.js')

const MIN_FRAMES = 2
const MAX_FRAMES = 20
const LONGEST_SIDE = 1920
const SUPPORTED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp'])

module.exports = async function handler(params, ctx) {
  const { paths, outputPath, frameDelayMs = 500, loop = true, longestSide = LONGEST_SIDE } = params
  if (!paths || !outputPath) {
    return { success: false, error: 'paths and outputPath are required' }
  }
  if (paths.length < MIN_FRAMES) {
    return { success: false, error: `At least ${MIN_FRAMES} images are required to make a GIF` }
  }
  if (paths.length > MAX_FRAMES) {
    return { success: false, error: `Too many images: ${paths.length}. Maximum is ${MAX_FRAMES}` }
  }

  if (await targetExists(ctx, outputPath)) {
    return { success: false, error: `${outputPath} already exists` }
  }

  const pictures = []
  for (const sourcePath of paths) {
    const ext = (sourcePath.split('.').pop() || '').toLowerCase()
    const normalizedExt = ext === 'jpeg' ? 'jpg' : ext
    if (!SUPPORTED_EXTENSIONS.has(ext) && !SUPPORTED_EXTENSIONS.has(normalizedExt)) {
      return { success: false, error: `Unsupported source format: ${sourcePath}. Supported: png, jpg, jpeg, webp, bmp` }
    }

    let buffer
    try {
      buffer = await ctx.fs.read(sourcePath)
    } catch (e) {
      return { success: false, error: `Failed to read ${sourcePath}: ${e.message}` }
    }

    let imageData
    try {
      imageData = await decodeToImageData(buffer, normalizedExt)
    } catch (e) {
      return { success: false, error: `Failed to decode ${sourcePath}: ${e.message}` }
    }

    // Made smaller at once: twenty phone photos at full size would not fit in memory together.
    pictures.push({ sourcePath, picture: resize(imageData, atMost(imageData, longestSide)), from: `${imageData.width}x${imageData.height}` })
  }

  const { width, height } = chooseCanvas(pictures.map((p) => p.picture))
  const omggif = require('omggif')
  const delayCentiseconds = Math.round(frameDelayMs / 10)
  // Compressed, a busy frame can take more than a byte per pixel (codes of up to 12 bits), and what does not fit is lost without a word.
  const buf = Buffer.alloc((width * height * 2 + 1024) * pictures.length + 1024)
  const writer = new omggif.GifWriter(buf, width, height, loop ? { loop: 0 } : {})
  for (const { picture } of pictures) {
    const { palette, indexed, transparent } = indexColors(placeOn({ width, height }, picture))
    // A frame with see-through parts is taken off before the next one, or the pictures would pile up.
    writer.addFrame(0, 0, width, height, indexed, { palette, delay: delayCentiseconds, ...(transparent === null ? {} : { transparent, disposal: 2 }) })
  }
  const outputBuffer = buf.subarray(0, writer.end())

  await ctx.fs.write(outputPath, outputBuffer)

  const resized = pictures.filter((p) => p.from !== `${width}x${height}`)
  return {
    success: true, path: outputPath, frameCount: pictures.length, width, height, bytes: outputBuffer.length, frameDelayMs: delayCentiseconds * 10,
    ...(resized.length > 0 ? { resized: resized.map((p) => `${p.sourcePath} was ${p.from}`), note: 'Each picture is shown whole, in its own shape; one of another shape than the GIF has bars at its sides. The source files are unchanged.' } : {}),
  }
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
