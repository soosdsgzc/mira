import type { Shape } from './model'

/** 可见内容高宽比 → 三类外形。盒装约 0.97~1.01，矮罐约 0.61~0.72，高瓶约 2.10~2.91。 */
export function shapeFromRatio(ratio: number): Shape {
  if (!Number.isFinite(ratio) || ratio <= 0) throw Error('无法识别商品外形')
  if (ratio >= 1.5) return 'tall'
  if (ratio <= 0.85) return 'jar'
  return 'box'
}

export type ImageMeasure = {
  width: number
  height: number
  ratio: number
  transparent: boolean
  content: { x: number; y: number; w: number; h: number }
  /** 0~1，可见像素占比，用于提示异常小图 */
  coverage: number
}

export type AlphaData = {
  data: Uint8ClampedArray | Uint8Array | number[]
  width: number
  height: number
}

/** 纯函数：按 alpha > 64 量出实际可见内容高宽比，并判断是否为透明底图。 */
export function analyzeAlpha(alpha: AlphaData, threshold = 64): ImageMeasure {
  const { data, width, height } = alpha
  if (!(width > 0) || !(height > 0) || data.length < width * height * 4)
    throw Error('无法读取图片内容')
  const rows = new Uint32Array(height)
  const cols = new Uint32Array(width)
  const mask = new Uint8Array(width * height)
  let lowAlpha = 0
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const a = data[(row + x) * 4 + 3]
      if (a < 250) lowAlpha++
      if (a > threshold) {
        mask[row + x] = 1
        rows[y]++
        cols[x]++
      }
    }
  }
  let maxRow = 0
  let maxCol = 0
  for (let y = 0; y < height; y++) if (rows[y] > maxRow) maxRow = rows[y]
  for (let x = 0; x < width; x++) if (cols[x] > maxCol) maxCol = cols[x]
  if (!maxRow || !maxCol) throw Error('图片中没有可见内容')
  const rowMin = Math.max(3, Math.ceil(width * 0.002), Math.ceil(maxRow * 0.008))
  const colMin = Math.max(3, Math.ceil(height * 0.002), Math.ceil(maxCol * 0.008))
  const rowOk = new Uint8Array(height)
  const colOk = new Uint8Array(width)
  for (let y = 0; y < height; y++) if (rows[y] >= rowMin) rowOk[y] = 1
  for (let x = 0; x < width; x++) if (cols[x] >= colMin) colOk[x] = 1
  let x0 = width
  let y0 = height
  let x1 = -1
  let y1 = -1
  let opaqueHit = 0
  for (let y = 0; y < height; y++) {
    if (!rowOk[y]) continue
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (!colOk[x] || !mask[row + x]) continue
      opaqueHit++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  if (x1 < 0)
    throw Error('图片中没有可见内容')
  const cw = x1 - x0 + 1
  const ch = y1 - y0 + 1
  return {
    width,
    height,
    ratio: ch / cw,
    transparent: lowAlpha > (width * height) * 0.02,
    content: { x: x0 / width, y: y0 / height, w: cw / width, h: ch / height },
    coverage: opaqueHit / (width * height),
  }
}

export type MeasureDeps = {
  createCanvas?: (width: number, height: number) => {
    width: number
    height: number
    getContext: (id: '2d') => CanvasRenderingContext2D | null
  }
  decode?: (blob: Blob) => Promise<HTMLImageElement | ImageBitmap>
}

const MAX_DIM = 480

async function defaultDecode(blob: Blob): Promise<HTMLImageElement | ImageBitmap> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob)
    } catch {
      /* fall through to Image */
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL)
    throw Error('当前环境无法读取图片内容')
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

function imageSize(image: HTMLImageElement | ImageBitmap) {
  const w = Number('naturalWidth' in image ? image.naturalWidth || image.width : image.width)
  const h = Number('naturalHeight' in image ? image.naturalHeight || image.height : image.height)
  if (!(w > 0) || !(h > 0)) throw Error('无法读取图片尺寸')
  return [w, h] as const
}

export async function measureImage(blob: Blob, deps: MeasureDeps = {}): Promise<ImageMeasure> {
  if (!blob.size) throw Error('图片为空')
  const image = await (deps.decode || defaultDecode)(blob)
  const [iw, ih] = imageSize(image)
  const scale = Math.min(1, MAX_DIM / Math.max(iw, ih))
  const w = Math.max(1, Math.round(iw * scale))
  const h = Math.max(1, Math.round(ih * scale))
  const createCanvas =
    deps.createCanvas ||
    ((width: number, height: number) => {
      if (typeof document === 'undefined') throw Error('当前环境无法读取图片内容')
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      return {
        width,
        height,
        getContext: (id: '2d') => canvas.getContext(id),
      }
    })
  const canvas = createCanvas(w, h)
  const ctx = canvas.getContext('2d')
  if (!ctx || typeof (ctx as CanvasRenderingContext2D).getImageData !== 'function')
    throw Error('当前环境无法读取图片内容')
  ctx.drawImage(image as CanvasImageSource, 0, 0, w, h)
  const pixels = ctx.getImageData(0, 0, w, h).data
  const measure = analyzeAlpha({ data: pixels, width: w, height: h }, 64)
  return { ...measure, width: iw, height: ih }
}

/** 默认保护区（相对整张原图；仅用于练习样例，真实商品默认不圈）。 */
export function practiceProtect(index: number, shape: Shape) {
  if (index === 1) return { x: 0.29, y: 0.43, w: 0.4, h: 0.21 }
  if (index === 2) return { x: 0.32, y: 0.55, w: 0.36, h: 0.25 }
  if (index === 3) return { x: 0.4, y: 0.41, w: 0.23, h: 0.14 }
  if (shape === 'tall') return { x: 0.33, y: 0.43, w: 0.34, h: 0.15 }
  if (shape === 'jar') return { x: 0.3, y: 0.51, w: 0.4, h: 0.25 }
  return { x: 0.26, y: 0.37, w: 0.48, h: 0.2 }
}
