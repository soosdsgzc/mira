import { drawItems } from './layout'
import type { Channel } from './api'
import { getBlob } from './api'
import type { Picture } from './document'
import { placement, type Board, type Edition, type Stroke } from './recipe'

export function surface(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}
export function ctx(c: HTMLCanvasElement) {
  const g = c.getContext('2d')
  if (!g) throw Error('图像过大，无法分配画布')
  return g
}
export function copy(source: HTMLCanvasElement) {
  const out = surface(source.width, source.height)
  ctx(out).drawImage(source, 0, 0)
  return out
}
export async function loadPixels(pic: Picture) {
  const img = new Image()
  const blob = pic.side ? undefined : await getBlob(pic.url)
  const url = pic.side ? pic.url : URL.createObjectURL(blob!)
  try {
    if (!pic.side && blob && typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap | undefined
      try {
        bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
        const width = bitmap.width,
          height = bitmap.height
        const scale = Math.min(1, 3072 / Math.max(width, height))
        const out = surface(
          Math.max(1, Math.round(width * scale)),
          Math.max(1, Math.round(height * scale)),
        )
        const g = ctx(out)
        g.filter = pic.filter || 'none'
        g.drawImage(bitmap, 0, 0, width, height, 0, 0, out.width, out.height)
        return out
      } catch {
        // Fall back to <img> decoding below when createImageBitmap is unavailable or throws.
      } finally {
        bitmap?.close()
      }
    }
    img.src = url
    await img.decode()
    const width = pic.side ? img.naturalWidth / 2 : img.naturalWidth,
      height = img.naturalHeight
    const scale = Math.min(1, 3072 / Math.max(width, height))
    const out = surface(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    )
    const g = ctx(out)
    g.filter = pic.filter || 'none'
    g.drawImage(
      img,
      pic.side === 'right' ? width : 0,
      0,
      width,
      height,
      0,
      0,
      out.width,
      out.height,
    )
    return out
  } finally {
    if (!pic.side) URL.revokeObjectURL(url)
  }
}
export function drawStroke(g: CanvasRenderingContext2D, stroke: Stroke) {
  const { width: w, height: h } = g.canvas
  const points = stroke.points
  g.save()
  g.globalCompositeOperation =
    stroke.tool === 'remove' || stroke.tool === 'erase' ? 'destination-out' : 'source-over'
  g.fillStyle = g.strokeStyle = '#fff'
  g.lineWidth = Math.max(0.5, stroke.size * Math.min(w, h))
  g.lineJoin = g.lineCap = 'round'
  g.beginPath()
  g.arc(points[0] * w, points[1] * h, g.lineWidth / 2, 0, Math.PI * 2)
  g.fill()
  g.beginPath()
  g.moveTo(points[0] * w, points[1] * h)
  for (let i = 2; i < points.length; i += 2) g.lineTo(points[i] * w, points[i + 1] * h)
  g.stroke()
  g.restore()
}
// Connected border pixels give a conservative starting point for white-background originals.
export function foreground(data: Uint8ClampedArray, w: number, h: number) {
  const len = w * h,
    alpha = new Uint8ClampedArray(len).fill(255)
  if ([0, w - 1, len - 1, len - w].some((i) => data[4 * i + 3] < 128)) {
    for (let i = 0; i < len; i++) alpha[i] = data[4 * i + 3]
    return alpha
  }
  const queue = new Uint32Array(len)
  for (const k of [0, w - 1, len - 1, len - w]) {
    let head = 0,
      tail = 0
    const visit = (i: number) => {
      if (!alpha[i]) return
      const d =
        Math.abs(data[4 * i] - data[4 * k]) +
        Math.abs(data[4 * i + 1] - data[4 * k + 1]) +
        Math.abs(data[4 * i + 2] - data[4 * k + 2])
      if (d < 96) {
        alpha[i] = 0
        queue[tail++] = i
      }
    }
    visit(k)
    while (head < tail) {
      const i = queue[head++]
      if (i % w) visit(i - 1)
      if (i % w !== w - 1) visit(i + 1)
      if (i >= w) visit(i - w)
      if (i + w < len) visit(i + w)
    }
  }
  return alpha
}
export function maskStart(
  base: HTMLCanvasElement,
  source: HTMLCanvasElement | null,
  mode: string,
  demo: boolean,
) {
  const { width: w, height: h } = base
  const m = surface(w, h),
    g = ctx(m)
  if (mode === 'empty') return m
  if (demo) {
    g.fillStyle = 'white'
    g.scale(w / 887, h / 887)
    g.beginPath()
    g.roundRect(373, 151, 148, 204, 10)
    g.moveTo(361, 353)
    g.lineTo(539, 353)
    g.quadraticCurveTo(562, 353, 562, 376)
    g.lineTo(562, 696)
    g.bezierCurveTo(562, 719, 537, 724, 450, 724)
    g.bezierCurveTo(363, 724, 339, 719, 339, 696)
    g.lineTo(339, 376)
    g.quadraticCurveTo(339, 353, 361, 353)
    g.closePath()
    g.fill()
    return m
  }
  if (source) g.drawImage(source, 0, 0, w, h)
  const out = (source ? g : ctx(base)).getImageData(0, 0, w, h)
  const alpha = source ? null : foreground(out.data, w, h)
  for (let i = 0; i < w * h; i++) {
    const v = alpha ? alpha[i] : (out.data[4 * i] * out.data[4 * i + 3]) / 255
    out.data[4 * i] = out.data[4 * i + 1] = out.data[4 * i + 2] = 255
    out.data[4 * i + 3] = v
  }
  g.putImageData(out, 0, 0)
  return m
}
export function editMasks(start: HTMLCanvasElement, e: Edition) {
  let subject = copy(start)
  const area = surface(start.width, start.height)
  for (const stroke of e.strokes)
    drawStroke(ctx(['keep', 'remove'].includes(stroke.tool) ? subject : area), stroke)
  subject = adjustMatte(subject, e)
  let patch = area
  if (e.feather && e.strokes.some((t) => t.tool === 'paint')) {
    patch = surface(area.width, area.height)
    const g = ctx(patch)
    if (typeof g.filter === 'string') {
      g.filter = 'blur(' + e.feather + 'px)'
      g.drawImage(area, 0, 0)
      g.filter = 'none'
    } else {
      // Older WebKit versions do not support Canvas filters.
      const small = surface(
        Math.max(1, Math.round(area.width / (2 * e.feather))),
        Math.max(1, Math.round(area.height / (2 * e.feather))),
      )
      ctx(small).drawImage(area, 0, 0, small.width, small.height)
      g.drawImage(small, 0, 0, area.width, area.height)
    }
  }
  if (e.protect) {
    const g = ctx(patch)
    g.globalCompositeOperation = 'destination-out'
    g.drawImage(subject, 0, 0)
    g.globalCompositeOperation = 'source-over'
  }
  return { subject, patch }
}
export function masked(source: HTMLCanvasElement, mask: HTMLCanvasElement) {
  const out = surface(mask.width, mask.height),
    g = ctx(out)
  g.drawImage(source, 0, 0, out.width, out.height)
  g.globalCompositeOperation = 'destination-in'
  g.drawImage(mask, 0, 0)
  return out
}
export function merge(
  base: HTMLCanvasElement,
  subject: HTMLCanvasElement,
  patch: HTMLCanvasElement,
  edit: Edition,
  candidate: HTMLCanvasElement | null,
  original: HTMLCanvasElement | null,
) {
  const out = edit.scene === 'original' ? copy(base) : stage(base, subject, edit, candidate),
    g = ctx(out)
  if (candidate && edit.scene === 'original') {
    g.globalAlpha = edit.strength
    g.drawImage(masked(candidate, patch), 0, 0)
    g.globalAlpha = 1
  }
  if (edit.restore && original) g.drawImage(masked(original, subject), 0, 0)
  const toned = applyTone(out, subject, patch, edit)
  if (edit.cut) {
    return masked(toned, subject)
  }
  return toned
}
export function overlay(image: HTMLCanvasElement, mask: HTMLCanvasElement) {
  const out = copy(image),
    tint = copy(mask),
    g = ctx(tint)
  g.globalCompositeOperation = 'source-in'
  g.fillStyle = '#70c5ff8f'
  g.fillRect(0, 0, tint.width, tint.height)
  ctx(out).drawImage(tint, 0, 0)
  return out
}
export type Styling = {
  opacity: number
  blend: GlobalCompositeOperation
  light?: { angle: number; power: number; soft: number }
  protectMask?: HTMLCanvasElement
  texts: string[]
  /** 本机 mock 合成图带 MOCK 角标：只延展最外沿纯背景像素，不镜像角标 */
  mock?: boolean
}
type AlphaEntry = { width: number; height: number; source?: string; alpha: boolean }
let alphaCache = new WeakMap<object, AlphaEntry>()
const imageAlphaCache = new Map<string, AlphaEntry>()
const IMAGE_ALPHA_CACHE_LIMIT = 32

export function forgetSourceCache(source?: object) {
  if (source) alphaCache.delete(source)
  else alphaCache = new WeakMap()
  imageAlphaCache.clear()
}

function hasAlpha(data: Uint8ClampedArray) {
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true
  return false
}

function sourceSize(src: HTMLCanvasElement | HTMLImageElement) {
  const image = src as HTMLImageElement
  return {
    width: Number(image.naturalWidth) || Number(src.width) || 0,
    height: Number(image.naturalHeight) || Number(src.height) || 0,
  }
}

// 单张未变化的画布/图片只读取（或探测）一次透明度；切换尺寸或图片 src 会失效重算。
export function sourceHasAlpha(src: HTMLCanvasElement | HTMLImageElement) {
  if (!src || typeof src !== 'object') return false
  const anySrc = src as unknown as {
    width?: number
    height?: number
    naturalWidth?: number
    naturalHeight?: number
    src?: string
    currentSrc?: string
    getContext?: (id: string) => CanvasRenderingContext2D | null
  }
  if (typeof anySrc.getContext === 'function') {
    const width = Number(anySrc.width) || 0
    const height = Number(anySrc.height) || 0
    if (!(width > 0 && height > 0)) return false
    const cached = alphaCache.get(src)
    if (cached && cached.width === width && cached.height === height) return cached.alpha
    let alpha = false
    try {
      const context = anySrc.getContext('2d')
      if (context && typeof context.getImageData === 'function')
        alpha = hasAlpha(context.getImageData(0, 0, width, height).data)
    } catch {
      alpha = false
    }
    alphaCache.set(src, { width, height, alpha })
    return alpha
  }
  const width = Number(anySrc.naturalWidth) || 0
  const height = Number(anySrc.naturalHeight) || 0
  if (!(width > 0 && height > 0)) return false
  const key = String(anySrc.currentSrc || anySrc.src || '')
  const sharedKey = key && key.length <= 512 ? key + '|' + width + 'x' + height : ''
  const shared = sharedKey ? imageAlphaCache.get(sharedKey) : undefined
  if (shared) {
    alphaCache.set(src, { width, height, source: key, alpha: shared.alpha })
    return shared.alpha
  }
  const cached = alphaCache.get(src)
  if (cached && cached.width === width && cached.height === height && cached.source === key)
    return cached.alpha
  let alpha = false
  try {
    if (typeof document !== 'undefined') {
      const probe = document.createElement('canvas')
      const scale = Math.min(1, 1024 / Math.max(width, height))
      const pw = Math.max(1, Math.round(width * scale))
      const ph = Math.max(1, Math.round(height * scale))
      probe.width = pw
      probe.height = ph
      const g = probe.getContext('2d')
      if (g && typeof g.drawImage === 'function' && typeof g.getImageData === 'function') {
        g.drawImage(src as CanvasImageSource, 0, 0, pw, ph)
        alpha = hasAlpha(g.getImageData(0, 0, pw, ph).data)
      }
    }
  } catch {
    alpha = false
  }
  const entry = { width, height, source: key, alpha }
  alphaCache.set(src, entry)
  if (sharedKey) {
    if (imageAlphaCache.size >= IMAGE_ALPHA_CACHE_LIMIT) {
      const oldest = imageAlphaCache.keys().next().value
      if (oldest !== undefined) imageAlphaCache.delete(oldest)
    }
    imageAlphaCache.set(sharedKey, entry)
  }
  return alpha
}

export function drawExtended(
  g: CanvasRenderingContext2D,
  src: HTMLCanvasElement | HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  mock = false,
) {
  const { width: W, height: H } = g.canvas
  const { width: sw, height: sh } = sourceSize(src)
  // 透明包装 PNG 的外沿可能是透明底或贴边商品，镜像会复制第二件商品：只绘制原图一次。
  if (sourceHasAlpha(src)) {
    g.drawImage(src, x, y, w, h)
    return
  }
  if (mock) {
    if (!(sw > 0 && sh > 0)) {
      g.drawImage(src, x, y, w, h)
      return
    }
    // mock 源把角标压在外沿附近：只拉伸最外侧 1 像素背景线，不镜像角标。
    const xs: [number, number, number, number][] = []
    if (x > 0) xs.push([0, 1, 0, x])
    xs.push([0, sw, x, w])
    if (x + w < W) xs.push([sw - 1, 1, x + w, W - x - w])
    const ys: [number, number, number, number][] = []
    if (y > 0) ys.push([0, 1, 0, y])
    ys.push([0, sh, y, h])
    if (y + h < H) ys.push([sh - 1, 1, y + h, H - y - h])
    for (const [sx, rw, dx, dw] of xs)
      for (const [sy, rh, dy, dh] of ys)
        g.drawImage(src, sx, sy, rw, rh, dx, dy, dw, dh)
    return
  }
  const segments = (start: number, span: number, limit: number, native: number) => {
    const result = [[0, native, start, span, 1]]
    const margin = (gap: number, end: boolean) => {
      if (gap <= 0) return
      const sample = Math.min(Math.max(1, native * 0.05), Math.max(1, (gap * native) / span))
      result.push([end ? native - sample : 0, sample, end ? limit : start, gap, -1])
    }
    margin(start, false)
    margin(limit - start - span, true)
    return result
  }
  const xs = segments(x, w, W, sw),
    ys = segments(y, h, H, sh)
  for (const [sx, rw, dx, dw, fx] of xs)
    for (const [sy, rh, dy, dh, fy] of ys) {
      g.save()
      g.translate(dx, dy)
      g.scale(fx, fy)
      g.drawImage(src, sx, sy, rw, rh, 0, 0, dw, dh)
      g.restore()
    }
}
export function drawBoard(
  out: HTMLCanvasElement,
  src: HTMLCanvasElement,
  c: Channel,
  b: Board,
  style: Styling,
  cut: boolean,
) {
  if (out.width !== c.width) out.width = c.width
  if (out.height !== c.height) out.height = c.height
  const g = ctx(out),
    { width: W, height: H } = out
  const { x, y, w, h } = placement(src, c, b)
  g.save()
  g.fillStyle = b.paper
  g.fillRect(0, 0, W, H)
  g.imageSmoothingQuality = 'high'
  g.globalAlpha = style.opacity
  if (style.blend !== 'source-over' && b.fill !== 'solid') {
    g.fillStyle = style.blend === 'multiply' ? '#a1b5cd' : '#3b4957'
    g.fillRect(0, 0, W, H)
  }
  g.globalCompositeOperation = style.blend
  // Reflect a narrow band toward each open edge, keeping the central product out of the margins.
  if (b.fill !== 'solid' && !cut) {
    drawExtended(g, src, x, y, w, h, !!style.mock)
  } else g.drawImage(src, x, y, w, h)
  g.restore()
  const lightTarget = (b.veil !== 'none' || style.light) && style.protectMask ? surface(W, H) : null
  const effect = lightTarget ? ctx(lightTarget) : g
  if (b.veil !== 'none') {
    const dark = b.veil === 'blue'
    const grad = g.createLinearGradient(0, 0, dark ? 0 : W, dark ? H : 0)
    const color = dark ? '8,20,42' : b.veil === 'ice' ? '215,235,255' : '255,237,217'
    grad.addColorStop(0, 'rgba(' + color + ',.91)')
    grad.addColorStop(0.32, 'rgba(' + color + ',' + (dark ? '.18' : '.87') + ')')
    if (!dark) grad.addColorStop(0.5, 'rgba(' + color + ',.68)')
    grad.addColorStop(dark ? 0.46 : 0.6, 'rgba(' + color + ',0)')
    effect.fillStyle = grad
    effect.fillRect(0, 0, W, H)
  }
  if (style.light) {
    const { angle, power, soft } = style.light
    const a = ((angle - 90) * Math.PI) / 180,
      px = W * (0.5 + 0.47 * Math.cos(a)),
      py = H * (0.5 + 0.47 * Math.sin(a))
    const glow = g.createRadialGradient(px, py, 0, px, py, Math.max(W, H) * (0.32 + soft * 0.0072))
    glow.addColorStop(0, 'rgba(255,255,255,' + power / 180 + ')')
    glow.addColorStop(1, 'rgba(255,255,255,0)')
    effect.fillStyle = glow
    effect.fillRect(0, 0, W, H)
  }
  if (lightTarget && style.protectMask) {
    effect.globalCompositeOperation = 'destination-out'
    effect.drawImage(style.protectMask, x, y, w, h)
    g.drawImage(lightTarget, 0, 0)
  }
  g.save()
  const font = Math.round((Math.min(W, H) * b.size) / 100)
  g.font = '600 ' + font + 'px "PingFang SC", sans-serif'
  g.fillStyle = b.ink
  g.textBaseline = 'top'
  g.shadowColor = '#11192840'
  g.shadowBlur = font * 0.1
  const lines = [...style.texts, b.caption].filter(Boolean).flatMap((t) => t.split('\n'))
  const top = Math.min(H - lines.length * font * 1.28, H * b.ty)
  const left = Math.min(b.tx, 0.9) * W,
    maxWidth = Math.max(0.08, 0.97 - b.tx) * W
  if (b.autoInk && lines.length) {
    const width = Math.max(
      1,
      Math.min(maxWidth, Math.max(...lines.map((l) => g.measureText(l).width))),
    )
    const sample = surface(8, 3)
    ctx(sample).drawImage(
      out,
      left,
      Math.max(0, top),
      width,
      Math.min(H, lines.length * font * 1.28),
      0,
      0,
      8,
      3,
    )
    const data = ctx(sample).getImageData(0, 0, 8, 3).data
    let light = 0
    for (let i = 0; i < data.length; i += 4)
      light += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    g.fillStyle = light / 24 > 132 ? '#1d3043' : '#ffffff'
  }
  lines.forEach((line, i) => g.fillText(line, left, Math.max(0, top) + i * font * 1.28, maxWidth))
  g.restore()
  drawItems(g, b.items)
}
export function png(out: HTMLCanvasElement) {
  return new Promise<Blob>((ok, fail) =>
    out.toBlob((b) => (b ? ok(b) : fail(Error('无法编码 PNG'))), 'image/png'),
  )
}

// Scene work happens in source coordinates. The protected cutout is composited last.
export function adjustMatte(input: HTMLCanvasElement, e: Edition) {
  const { width: w, height: h } = input
  let m = input
  if (e.contract) {
    const out = copy(input),
      g = ctx(out)
    g.globalCompositeOperation = e.contract > 0 ? 'destination-in' : 'source-over'
    const d = Math.abs(e.contract)
    for (const [x, y] of [
      [d, 0],
      [0, d],
      [-d, 0],
      [0, -d],
    ])
      g.drawImage(input, x, y)
    m = out
  }
  if (e.edge) {
    const out = surface(w, h),
      g = ctx(out)
    if (typeof g.filter === 'string') {
      g.filter = 'blur(' + e.edge + 'px)'
      g.drawImage(m, 0, 0)
    } else {
      const small = surface(Math.ceil(w / (1 + e.edge)), Math.ceil(h / (1 + e.edge)))
      ctx(small).drawImage(m, 0, 0, small.width, small.height)
      g.drawImage(small, 0, 0, w, h)
    }
    m = out
  }
  const g = ctx(m)
  g.save()
  g.globalCompositeOperation = 'source-over'
  g.fillStyle = 'white'
  for (const z of e.zones) g.fillRect(z.x * w, z.y * h, z.w * w, z.h * h)
  g.restore()
  return m
}
export function toneAmount(peak: number, high: number, soft: number) {
  return (Math.pow(peak / 255, 2.8 - soft * 2) * high) / 100
}
export function stage(
  base: HTMLCanvasElement,
  subject: HTMLCanvasElement,
  e: Edition,
  source: HTMLCanvasElement | null,
) {
  const w = base.width,
    h = base.height,
    out = surface(w, h),
    g = ctx(out)
  if (e.scene === 'candidate' && source) {
    const scale = Math.max(w / source.width, h / source.height)
    g.drawImage(
      source,
      (w - source.width * scale) / 2,
      (h - source.height * scale) / 2,
      source.width * scale,
      source.height * scale,
    )
  } else {
    const colors =
      e.scene === 'water'
        ? ['#061424', '#25567c', '#102e46']
        : e.scene === 'ice'
          ? ['#718ca9', '#eef8ff', '#adc2d9']
          : ['#bd9276', '#fff1e0', '#dec4af']
    const sky = g.createLinearGradient(0, 0, w * 0.38, h)
    colors.forEach((v, i) => sky.addColorStop(i / 2, v))
    g.fillStyle = sky
    g.fillRect(0, 0, w, h)
  }
  if (e.ambient !== 0.5) {
    const glow = g.createRadialGradient(w * 0.68, h * 0.3, 0, w * 0.68, h * 0.3, Math.max(w, h))
    glow.addColorStop(0, e.ambient > 0.5 ? '#fffbec' : '#02101f')
    glow.addColorStop(1, e.ambient > 0.5 ? '#fffbec00' : '#02101f00')
    g.globalAlpha = Math.abs(e.ambient - 0.5)
    g.fillStyle = glow
    g.fillRect(0, 0, w, h)
    g.globalAlpha = 1
  }
  const a = ctx(subject).getImageData(0, 0, w, h).data
  let bottom = -1,
    left = w,
    right = 0
  for (let i = 3; i < a.length; i += 4)
    if (a[i] > 140) {
      const x = (i >> 2) % w
      left = Math.min(x, left)
      right = Math.max(x, right)
      bottom = Math.floor((i >> 2) / w)
    }
  if (bottom < 0) return out
  const mid = (left + right) / 2,
    width = Math.max(1, right - left)
  if (e.scene === 'water') {
    g.save()
    const surfaceGlow = g.createRadialGradient(0, 0, 0, 0, 0, w * 0.62)
    surfaceGlow.addColorStop(0, '#68bbd676')
    surfaceGlow.addColorStop(1, '#4777a400')
    g.translate(mid, bottom)
    g.scale(1, 0.31)
    g.fillStyle = surfaceGlow
    g.fillRect(-w, -h, w * 2, h * 2)
    g.scale(1, 0.58)
    for (let n = 0; n < 25; n++) {
      const radius = width * (0.49 + 0.07 * n + 0.0015 * n * n + 0.03 * Math.sin(n * 3))
      for (let j = 0; j < 12; j++) {
        const angle = (j * Math.PI) / 6 + 0.09 * Math.cos(n + j)
        const highlight = (0.15 + 0.85 * Math.pow(Math.cos(angle + 0.35 * n), 6)) / (1 + n * 0.16)
        g.beginPath()
        g.ellipse(0, 0, radius, radius * (1 + 0.03 * Math.cos(n)), -0.03, angle, angle + 0.44)
        g.strokeStyle = 'rgba(195,238,254,' + highlight + ')'
        g.lineWidth = w * (0.001 + 0.01 * highlight)
        g.stroke()
      }
    }
    g.restore()
  }
  if (e.reflection) {
    const ref = surface(w, h),
      r = ctx(ref)
    r.save()
    r.translate(0, 2 * bottom)
    r.scale(1, -1)
    r.drawImage(masked(base, subject), 0, 0)
    r.restore()
    r.globalCompositeOperation = 'destination-in'
    const fade = r.createLinearGradient(0, bottom, 0, bottom + h * 0.24)
    fade.addColorStop(0, '#fff')
    fade.addColorStop(1, 'transparent')
    r.fillStyle = fade
    r.fillRect(0, 0, w, h)
    g.globalAlpha = e.reflection
    g.drawImage(ref, 0, 0)
    g.globalAlpha = 1
  }
  g.save()
  g.translate(mid, bottom)
  g.scale(1, 0.14)
  const shadow = g.createRadialGradient(0, 0, 0, 0, 0, width * 0.88)
  shadow.addColorStop(0, 'rgba(5,9,16,' + e.shade + ')')
  shadow.addColorStop(1, 'rgba(5,9,16,0)')
  g.fillStyle = shadow
  g.fillRect(-width, -width, width * 2, width * 2)
  g.restore()
  if (e.protect) g.drawImage(masked(base, subject), 0, 0)
  return out
}
export function applyTone(
  base: HTMLCanvasElement,
  subject: HTMLCanvasElement,
  patch: HTMLCanvasElement,
  e: Edition,
) {
  const { high, soft, local } = e.tone
  if (!high) return base
  const out = copy(base),
    g = ctx(out),
    w = out.width,
    h = out.height,
    im = g.getImageData(0, 0, w, h)
  const d = im.data
  const curve = new Float32Array(256)
  for (let i = 0; i < 256; i++) curve[i] = toneAmount(i, high, soft)
  for (let i = 0; i < d.length; i += 4) {
    const amount = curve[Math.max(d[i], d[i + 1], d[i + 2])]
    for (let j = i; j < i + 3; j++) d[j] += (amount < 0 ? d[j] : 255 - d[j]) * amount
  }
  g.putImageData(im, 0, 0)
  if (local) {
    const c = copy(base)
    ctx(c).drawImage(masked(out, patch), 0, 0)
    return c
  }
  if (e.protect) g.drawImage(masked(base, subject), 0, 0)
  return out
}
