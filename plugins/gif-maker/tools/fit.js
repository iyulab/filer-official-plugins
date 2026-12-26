// Pictures of any size on one canvas: scaled as a whole, never stretched and never cut.

/** `size` scaled to go inside `width` × `height`, keeping its shape. */
function sizeInside(size, width, height) {
  const scale = Math.min(width / size.width, height / size.height)
  return { width: Math.max(1, Math.min(width, Math.round(size.width * scale))), height: Math.max(1, Math.min(height, Math.round(size.height * scale))) }
}

/** The size with its longest side at most `side`. */
const atMost = (size, side) => (Math.max(size.width, size.height) <= side ? { width: size.width, height: size.height } : sizeInside(size, side, side))

/**
 * The canvas for pictures of these sizes: the shape most of them have (the first one's when it is a draw), as large as the largest
 * picture of that shape — so most pictures fill it, and the others get bars.
 */
function chooseCanvas(sizes) {
  const sameShape = (a, b) => Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01
  const groups = sizes.map((size) => sizes.filter((other) => sameShape(size, other)))
  const group = groups.reduce((best, g) => (g.length > best.length ? g : best))
  return group.reduce((best, size) => (size.width * size.height > best.width * best.height ? size : best))
}

/** For each pixel along one side of the result: the first source pixel it is made of, and each one's share. */
function shares(from, to) {
  const step = from / to
  const reach = Math.max(1, step)
  return Array.from({ length: to }, (_, i) => {
    const middle = (i + 0.5) * step
    const first = Math.max(0, Math.floor(middle - reach))
    const last = Math.min(from - 1, Math.ceil(middle + reach) - 1)
    const parts = Array.from({ length: last - first + 1 }, (_, k) => Math.max(0, 1 - Math.abs(first + k + 0.5 - middle) / reach))
    const sum = parts.reduce((a, b) => a + b, 0)
    return { first, parts: Float32Array.from(parts, (p) => p / sum) }
  })
}

/** The picture at another size. Every source pixel counts, so a photo made much smaller does not turn jagged. */
function resize({ width, height, data }, to) {
  if (to.width === width && to.height === height) return { width, height, data }
  // Colors are weighed by how solid they are, or the hidden color of a see-through pixel would show at the edges.
  const rows = new Float32Array(to.width * height * 4)
  const across = shares(width, to.width)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < to.width; x++) {
      const { first, parts } = across[x]
      let r = 0, g = 0, b = 0, a = 0
      let i = (y * width + first) * 4
      for (let k = 0; k < parts.length; k++, i += 4) {
        const w = parts[k] * data[i + 3]
        r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; a += w
      }
      const o = (y * to.width + x) * 4
      rows[o] = r; rows[o + 1] = g; rows[o + 2] = b; rows[o + 3] = a
    }
  }
  const out = new Uint8ClampedArray(to.width * to.height * 4)
  const line = new Float32Array(to.width * 4)
  shares(height, to.height).forEach(({ first, parts }, y) => {
    line.fill(0)
    for (let k = 0; k < parts.length; k++) {
      const from = (first + k) * to.width * 4
      for (let i = 0; i < line.length; i++) line[i] += rows[from + i] * parts[k]
    }
    for (let i = 0; i < line.length; i += 4) {
      const a = line[i + 3]
      if (a <= 0) continue
      const o = y * to.width * 4 + i
      out[o] = line[i] / a; out[o + 1] = line[i + 1] / a; out[o + 2] = line[i + 2] / a; out[o + 3] = a
    }
  })
  return { width: to.width, height: to.height, data: out }
}

/** The whole picture in the middle of the canvas. The bars beside it are black, or see-through when the picture itself is somewhere. */
function placeOn(canvas, picture) {
  const fitted = resize(picture, sizeInside(picture, canvas.width, canvas.height))
  if (fitted.width === canvas.width && fitted.height === canvas.height) return fitted
  const data = new Uint8ClampedArray(canvas.width * canvas.height * 4)
  if (!fitted.data.some((v, i) => i % 4 === 3 && v < 128)) for (let i = 3; i < data.length; i += 4) data[i] = 255
  const left = Math.floor((canvas.width - fitted.width) / 2)
  const top = Math.floor((canvas.height - fitted.height) / 2)
  for (let y = 0; y < fitted.height; y++) {
    data.set(fitted.data.subarray(y * fitted.width * 4, (y + 1) * fitted.width * 4), ((top + y) * canvas.width + left) * 4)
  }
  return { width: canvas.width, height: canvas.height, data }
}

module.exports = { atMost, chooseCanvas, placeOn, resize }
