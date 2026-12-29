import type { Art } from '../event/api'
import {
  SIZES,
  type Format,
  type Frame,
  type Pose,
  type Product,
  type Rect,
  type Scene,
  type Stroke,
} from './model'

/**
 * 映造 0.7.0 实景摄影棚 · 共用绘制与几何
 * 本文件不依赖 React，也不在模块初始化时访问 DOM；活动构图可直接复用
 * drawBase / drawFront / drawShade / placement / paint。
 */

const TAU = Math.PI * 2
// 有效像素阈值：alpha > 64 才算商品/素材实际内容（忽略微透明边缘与杂点）
const ALPHA_ON = 65
const SHADOW_RGB = '56,39,24'

type Ctx = CanvasRenderingContext2D

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const clamp01 = (v: number) => clamp(v, 0, 1)
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

function frameOf(scene: Scene, f: Format): Frame {
  return scene?.frames?.[f] ?? scene?.frames?.sq
}

/** 商品/素材图片的自然尺寸（兼容尚未 decode 的图片与测试替身） */
function imageSize(img: HTMLImageElement | undefined | null): [number, number] {
  if (!img) return [0, 0]
  const w = Number(img.naturalWidth || img.width || 0)
  const h = Number(img.naturalHeight || img.height || 0)
  return [Number.isFinite(w) ? w : 0, Number.isFinite(h) ? h : 0]
}

/* ------------------------------------------------------------------ */
/* 图片实际像素范围（透明外框、底部支撑宽度）                          */
/* ------------------------------------------------------------------ */

type RawAlpha = { w: number; h: number; a: Uint8Array }
type ContentBounds = {
  /** 实际有内容像素的范围（图片归一化坐标） */
  x: number
  y: number
  w: number
  h: number
  /** 底部支撑（与摆放线接触处）的中心与宽度，图片归一化 x 坐标 */
  support: { cx: number; w: number }
}

const coarseAlphaCache = new WeakMap<HTMLImageElement, RawAlpha | null>()
const boundsCache = new WeakMap<HTMLImageElement, ContentBounds>()

function readAlpha(img: HTMLImageElement, maxDim: number): RawAlpha | null {
  const [iw, ih] = imageSize(img)
  if (!(iw > 0) || !(ih > 0)) return null
  const k = Math.min(1, maxDim / Math.max(iw, ih))
  const w = Math.max(1, Math.round(iw * k))
  const h = Math.max(1, Math.round(ih * k))
  try {
    let cv: HTMLCanvasElement | OffscreenCanvas | null = null
    if (typeof OffscreenCanvas !== 'undefined') cv = new OffscreenCanvas(w, h)
    else if (typeof document !== 'undefined') {
      const el = document.createElement('canvas')
      el.width = w
      el.height = h
      cv = el
    }
    if (!cv) return null
    const c = cv.getContext('2d', { willReadFrequently: true }) as unknown as Ctx | null
    if (!c || typeof c.getImageData !== 'function') return null
    c.drawImage(img, 0, 0, w, h)
    const data = c.getImageData(0, 0, w, h).data
    if (!data || data.length < w * h * 4) return null
    const a = new Uint8Array(w * h)
    for (let i = 0, n = w * h; i < n; i++) a[i] = data[i * 4 + 3]
    return { w, h, a }
  } catch {
    return null
  }
}

function alphaOf(
  cache: WeakMap<HTMLImageElement, RawAlpha | null>,
  img: HTMLImageElement | undefined | null,
  maxDim: number,
): RawAlpha | null {
  if (!img) return null
  if (cache.has(img)) return cache.get(img) ?? null
  const value = readAlpha(img, maxDim)
  cache.set(img, value)
  return value
}

function alphaAt(map: RawAlpha, u: number, v: number): number {
  if (!(u >= 0) || !(v >= 0) || u >= 1 || v >= 1) return 0
  const x = Math.min(map.w - 1, Math.max(0, Math.floor(u * map.w)))
  const y = Math.min(map.h - 1, Math.max(0, Math.floor(v * map.h)))
  return map.a[y * map.w + x]
}

/**
 * 量出图片里真正不透明的像素范围与底部支撑宽度。
 * 只把 alpha > 64 的像素当作有效内容，并用行/列投影排除极少数孤立杂点；
 * 无法读取像素时退回整张图。
 */
export function measureContent(img: HTMLImageElement): ContentBounds {
  const hit = boundsCache.get(img)
  if (hit) return hit
  const fallback: ContentBounds = { x: 0, y: 0, w: 1, h: 1, support: { cx: 0.5, w: 0.72 } }
  const raw = readAlpha(img, 2048)
  if (!raw) {
    boundsCache.set(img, fallback)
    return fallback
  }
  const { w, h, a } = raw
  const rowCounts = new Uint32Array(h)
  const colCounts = new Uint32Array(w)
  let maxRow = 0
  let maxCol = 0
  for (let y = 0; y < h; y++) {
    const row = y * w
    let count = 0
    for (let x = 0; x < w; x++) {
      if (a[row + x] >= ALPHA_ON) {
        count++
        colCounts[x]++
      }
    }
    rowCounts[y] = count
    if (count > maxRow) maxRow = count
  }
  for (let x = 0; x < w; x++) if (colCounts[x] > maxCol) maxCol = colCounts[x]
  if (maxRow === 0 || maxCol === 0) {
    boundsCache.set(img, fallback)
    return fallback
  }
  // 行/列至少要有一定数量的有效像素，孤立杂点（1~2 像素）不参与外框
  const rowMin = Math.max(3, Math.ceil(w * 0.002), Math.ceil(maxRow * 0.008))
  const colMin = Math.max(3, Math.ceil(h * 0.002), Math.ceil(maxCol * 0.008))
  const rowOk = new Uint8Array(h)
  const colOk = new Uint8Array(w)
  for (let y = 0; y < h; y++) if (rowCounts[y] >= rowMin) rowOk[y] = 1
  for (let x = 0; x < w; x++) if (colCounts[x] >= colMin) colOk[x] = 1
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    if (!rowOk[y]) continue
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (!colOk[x] || a[row + x] < ALPHA_ON) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  if (x1 < 0) {
    boundsCache.set(img, fallback)
    return fallback
  }
  // 底部 4% 高度内的实际内容宽度（同样排除零星杂点），作为接触阴影与"落地"宽度
  const band = Math.max(1, Math.round((y1 - y0 + 1) * 0.04))
  const bandTop = Math.max(y0, y1 - band + 1)
  const bandCols = new Uint32Array(w)
  for (let y = bandTop; y <= y1; y++) {
    const row = y * w
    for (let x = x0; x <= x1; x++) {
      if (a[row + x] >= ALPHA_ON) bandCols[x]++
    }
  }
  const bandMin = Math.max(2, Math.ceil(band * 0.5))
  let sx0 = w
  let sx1 = -1
  for (let x = x0; x <= x1; x++) {
    if (bandCols[x] < bandMin) continue
    if (x < sx0) sx0 = x
    if (x > sx1) sx1 = x
  }
  if (sx1 < 0) {
    sx0 = x0
    sx1 = x1
  }
  const contentW = (x1 - x0 + 1) / w
  const bounds: ContentBounds = {
    x: x0 / w,
    y: y0 / h,
    w: contentW,
    h: (y1 - y0 + 1) / h,
    support: {
      cx: (sx0 + sx1 + 1) / 2 / w,
      w: Math.max((sx1 - sx0 + 1) / w, contentW * 0.2),
    },
  }
  boundsCache.set(img, bounds)
  return bounds
}

/* ------------------------------------------------------------------ */
/* 定位与几何                                                         */
/* ------------------------------------------------------------------ */

/** 当前商品在目标画幅下实际使用的姿势：单张覆盖优先，其次该外形的公共摆法 */
export function placement(scene: Scene, p: Product, f: Format, override?: Pose): Pose {
  const frame = frameOf(scene, f)
  const base = frame?.poses?.[p.shape] ?? { x: 0.5, y: 0, s: 1 }
  const src = override ?? base
  return {
    x: clamp(num(src?.x, base.x), 0, 1),
    y: clamp(num(src?.y, base.y), -0.6, 0.6),
    s: clamp(num(src?.s, base.s), 0.15, 1.8),
  }
}

export type Layout = {
  pose: Pose
  frame: Frame
  W: number
  H: number
  /** 目标画幅归一化坐标：整张商品图的绘制框（含透明外框） */
  image: Rect
  /** 目标画幅归一化坐标：实际有内容像素的框（也是 paint 返回的框） */
  box: Rect
  /** 目标画幅归一化坐标：底部支撑中心与宽度（px 归一化） */
  support: { cx: number; w: number }
  /** 目标画幅归一化坐标：标签保护区（protect 相对图片坐标） */
  protect: Rect | null
}

/** 商品在目标画幅中的完整几何；拖动、缩放、保护区与渲染共用同一套计算 */
export function layout(scene: Scene, p: Product, f: Format, art: Art, override?: Pose): Layout {
  const [W, H] = SIZES[f] ?? SIZES.sq
  const frame = frameOf(scene, f)
  const pose = placement(scene, p, f, override)
  const img = art?.[p.image]
  const [iw, ih] = imageSize(img)
  const bounds = iw > 0 && ih > 0 ? measureContent(img) : { x: 0, y: 0, w: 1, h: 1, support: { cx: 0.5, w: 0.72 } }

  const availW = Math.max(0.05 * W, (frame.right - frame.left) * W)
  const availH = Math.max(0.05 * H, (frame.floor - frame.head) * H)
  const contentPxW = Math.max(1, bounds.w * (iw || W))
  const contentPxH = Math.max(1, bounds.h * (ih || H))
  const aspect = contentPxW / contentPxH

  let cw: number
  let ch: number
  if (p.shape === 'tall') {
    // 高瓶：按高度定大小
    ch = pose.s * availH
    cw = ch * aspect
  } else if (p.shape === 'jar') {
    // 矮罐：按宽度定大小
    cw = pose.s * availW
    ch = cw / aspect
  } else {
    // 盒装：按完整外框适配可用区域
    const fit = Math.min(availW / contentPxW, availH / contentPxH)
    cw = fit * contentPxW * pose.s
    ch = fit * contentPxH * pose.s
  }

  const box: Rect = {
    x: pose.x - cw / W / 2,
    y: frame.floor + pose.y - ch / H,
    w: cw / W,
    h: ch / H,
  }
  // 按实际内容像素反推整张图片的绘制框：透明外框不参与落地，也不会漂浮
  const k = cw / contentPxW // 目标画幅像素 / 源图像素
  const drawW = (iw || W) * k
  const drawH = (ih || H) * k
  const image: Rect = {
    x: box.x - bounds.x * (drawW / W),
    y: box.y - bounds.y * (drawH / H),
    w: drawW / W,
    h: drawH / H,
  }
  const support = {
    cx: image.x + bounds.support.cx * image.w,
    w: bounds.support.w * image.w,
  }
  const protect = p.protect
    ? {
        x: image.x + p.protect.x * image.w,
        y: image.y + p.protect.y * image.h,
        w: p.protect.w * image.w,
        h: p.protect.h * image.h,
      }
    : null
  return { pose, frame, W, H, image, box, support, protect }
}

/** 前景素材在目标画幅中的实际绘制框：overlayBox 内居中 contain（归一化坐标） */
export function overlayRect(scene: Scene, f: Format, imgW: number, imgH: number): Rect {
  const [W, H] = SIZES[f] ?? SIZES.sq
  const b = scene.overlayBox
  if (!(imgW > 0) || !(imgH > 0)) return { ...b }
  const bw = b.w * W
  const bh = b.h * H
  const s = Math.min(bw / imgW, bh / imgH)
  const dw = imgW * s
  const dh = imgH * s
  return {
    x: (b.x * W + (bw - dw) / 2) / W,
    y: (b.y * H + (bh - dh) / 2) / H,
    w: dw / W,
    h: dh / H,
  }
}

/** 背景照片 cover 居中后，原始背景归一化坐标到目标画幅归一化坐标的映射 */
export function backgroundRect(scene: Scene, f: Format, art: Art): { rect: Rect; iw: number; ih: number } {
  const [W, H] = SIZES[f] ?? SIZES.sq
  const img = art?.[scene.background]
  const [iw, ih] = imageSize(img)
  if (!(iw > 0) || !(ih > 0)) return { rect: { x: 0, y: 0, w: 1, h: 1 }, iw: W, ih: H }
  const s = Math.max(W / iw, H / ih)
  const dw = iw * s
  const dh = ih * s
  return { rect: { x: (W - dw) / 2 / W, y: (H - dh) / 2 / H, w: dw / W, h: dh / H }, iw, ih }
}

/* ------------------------------------------------------------------ */
/* 前景遮挡判断（按实际像素，不按矩形误报）                            */
/* ------------------------------------------------------------------ */

type PreparedStroke = {
  tool: Stroke['tool']
  dots: Stroke['dots']
  r: number
  minX: number
  maxX: number
  minY: number
  maxY: number
}

function prepareStrokes(strokes: Stroke[], iw: number, ih: number): PreparedStroke[] {
  const short = Math.min(iw, ih)
  return (strokes || []).map((s) => {
    const r = Math.max(0.5, num(s.radius, 0.02) * short)
    const rx = r / iw
    const ry = r / ih
    let minX = 1
    let maxX = 0
    let minY = 1
    let maxY = 0
    for (const d of s.dots || []) {
      if (d.x < minX) minX = d.x
      if (d.x > maxX) maxX = d.x
      if (d.y < minY) minY = d.y
      if (d.y > maxY) maxY = d.y
    }
    return { tool: s.tool, dots: s.dots || [], r, minX: minX - rx, maxX: maxX + rx, minY: minY - ry, maxY: maxY + ry }
  })
}

/** 前景笔刷在某点是否可见：按笔画顺序，"保留"涂上、"擦除"去掉，后画覆盖先画 */
function strokeCovers(list: PreparedStroke[], u: number, v: number, iw: number, ih: number): boolean {
  let on = false
  for (const s of list) {
    if (u < s.minX || u > s.maxX || v < s.minY || v > s.maxY) continue
    let hit = false
    for (const d of s.dots) {
      const dx = (u - d.x) * iw
      const dy = (v - d.y) * ih
      if (dx * dx + dy * dy <= s.r * s.r + 1e-9) {
        hit = true
        break
      }
    }
    if (hit) on = s.tool === 'keep'
  }
  return on
}

type Occlusion = { valid: number; overlay: number; strokes: number }

function protectOcclusion(scene: Scene, p: Product, f: Format, art: Art, lay: Layout): Occlusion | null {
  if (!p.protect) return null
  const pimg = art?.[p.image]
  const pmap = alphaOf(coarseAlphaCache, pimg, 384)
  if (!pmap) return null
  const oimg = scene.overlay ? art?.[scene.overlay] : undefined
  const omap = oimg ? alphaOf(coarseAlphaCache, oimg, 384) : null
  const [ow, oh] = imageSize(oimg)
  const orect = oimg && omap && ow > 0 && oh > 0 ? overlayRect(scene, f, ow, oh) : null
  const bg = backgroundRect(scene, f, art)
  const strokes = prepareStrokes(scene.strokes || [], bg.iw, bg.ih)

  const N = 26
  let valid = 0
  let overlay = 0
  let strokesHit = 0
  const pr = p.protect
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const u = pr.x + ((i + 0.5) / N) * pr.w
      const v = pr.y + ((j + 0.5) / N) * pr.h
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue
      // 只统计真正落在商品不透明图案上的保护区像素
      if (alphaAt(pmap, u, v) < ALPHA_ON) continue
      valid++
      const cx = lay.image.x + u * lay.image.w
      const cy = lay.image.y + v * lay.image.h
      if (cx < 0 || cy < 0 || cx > 1 || cy > 1) continue
      if (omap && orect && orect.w > 0 && orect.h > 0) {
        const ou = (cx - orect.x) / orect.w
        const ov = (cy - orect.y) / orect.h
        if (alphaAt(omap, ou, ov) >= ALPHA_ON) overlay++
      }
      if (strokes.length && bg.rect.w > 0 && bg.rect.h > 0) {
        const bu = (cx - bg.rect.x) / bg.rect.w
        const bv = (cy - bg.rect.y) / bg.rect.h
        if (bu >= 0 && bv >= 0 && bu <= 1 && bv <= 1 && strokeCovers(strokes, bu, bv, bg.iw, bg.ih)) strokesHit++
      }
    }
  }
  return { valid, overlay, strokes: strokesHit }
}

/* ------------------------------------------------------------------ */
/* 检查提醒（中文、面向日常设计师）                                    */
/* ------------------------------------------------------------------ */

function checkIssues(scene: Scene, p: Product, f: Format, art: Art, lay: Layout): string[] {
  const out: string[] = []
  const img = art?.[p.image]
  const [iw, ih] = imageSize(img)
  if (!img || !(iw > 0) || !(ih > 0)) out.push('缺少商品图片，请重新选择')
  if (!art?.[scene.background]) out.push('缺少背景照片，请重新上传')
  if (scene.overlay && !art?.[scene.overlay]) out.push('前景素材尚未载入，请重新上传')

  const { frame, box, pose } = lay
  const eps = 0.004
  if (box.x < -eps || box.y < -eps || box.x + box.w > 1 + eps || box.y + box.h > 1 + eps)
    out.push('商品超出画面边缘，请缩小或移回画面内')
  if (pose.y < -0.008) out.push('悬空：商品底部高于摆放线，请向下拖回线上')
  else if (pose.y > 0.012) out.push('压线：商品底部低于摆放线，请向上拖回')
  if (box.x < frame.left - eps || box.x + box.w > frame.right + eps)
    out.push('商品越出台面左右范围，请移回台面内')
  if (box.y < frame.head - eps) out.push('商品进入上方留白，可能挤占标题')

  const occ = protectOcclusion(scene, p, f, art, lay)
  if (occ) {
    if (occ.valid === 0) {
      out.push('保护区没有落在商品上，请重新框选')
    } else {
      const ratio = 0.05
      const ho = occ.overlay >= 3 && occ.overlay / occ.valid >= ratio
      const hs = occ.strokes >= 3 && occ.strokes / occ.valid >= ratio
      if (ho && hs) out.push('前景素材和笔刷挡住了标签保护区，请调整位置或擦除笔刷')
      else if (ho) out.push('前景素材挡住了标签保护区，请移动前景或商品')
      else if (hs) out.push('前景笔刷挡住了标签保护区，请擦除或移动商品')
    }
  }
  return out
}

/** 只计算落点框与提醒，不改动画布；Stage 面板与测试可直接读取 */
export function diagnose(
  scene: Scene,
  p: Product,
  f: Format,
  art: Art,
  override?: Pose,
): { box: Rect; issues: string[] } {
  const lay = layout(scene, p, f, art, override)
  return { box: lay.box, issues: checkIssues(scene, p, f, art, lay) }
}

/* ------------------------------------------------------------------ */
/* 绘制：背景 / 前景 / 光影                                            */
/* ------------------------------------------------------------------ */

/** 把场景背景按 cover 居中铺满整个画布（使用 ctx.canvas 实际像素尺寸） */
export function drawBase(ctx: Ctx, scene: Scene, art: Art): void {
  const cv = ctx?.canvas
  if (!cv) return
  const W = cv.width || 1
  const H = cv.height || 1
  ctx.save()
  ctx.setTransform(W, 0, 0, H, 0, 0)
  ctx.fillStyle = '#ece7dd'
  ctx.fillRect(0, 0, 1, 1)
  const img = art?.[scene?.background]
  const [iw, ih] = imageSize(img)
  if (img && iw > 0 && ih > 0) {
    const s = Math.max(W / iw, H / ih)
    const pw = iw * s
    const ph = ih * s
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, (W - pw) / 2 / W, (H - ph) / 2 / H, pw / W, ph / H)
  }
  ctx.restore()
}

type Layer = { cv: HTMLCanvasElement | OffscreenCanvas; ctx: Ctx }

function makeLayer(w: number, h: number): Layer | null {
  const W = Math.max(1, Math.round(w))
  const H = Math.max(1, Math.round(h))
  try {
    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas')
      cv.width = W
      cv.height = H
      const c = cv.getContext('2d') as unknown as Ctx | null
      if (c) return { cv, ctx: c }
    }
  } catch {
    // 退回离屏画布
  }
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const cv = new OffscreenCanvas(W, H)
      const c = cv.getContext('2d') as unknown as Ctx | null
      if (c) return { cv, ctx: c }
    }
  } catch {
    // 无可用离屏画布时退回直接裁剪绘制
  }
  return null
}

/** 将场景前景笔画（保留/擦除）按原始背景归一化坐标映射到画布 */
function drawStrokes(ctx: Ctx, scene: Scene, art: Art, W: number, H: number): void {
  const strokes = scene.strokes || []
  if (!strokes.length) return
  const img = art?.[scene.background]
  const [iw, ih] = imageSize(img)
  if (!img || !(iw > 0) || !(ih > 0)) return
  const s = Math.max(W / iw, H / ih)
  const pw = iw * s
  const ph = ih * s
  const ox = (W - pw) / 2
  const oy = (H - ph) / 2
  const short = Math.min(iw, ih)

  const layer = makeLayer(W, H)
  if (layer) {
    const lc = layer.ctx
    lc.clearRect(0, 0, W, H)
    for (const st of strokes) {
      if (!st.dots?.length) continue
      const r = Math.max(0.4, num(st.radius, 0.02) * short * s)
      lc.globalCompositeOperation = st.tool === 'erase' ? 'destination-out' : 'source-over'
      lc.fillStyle = st.tool === 'erase' ? '#000000' : '#ffffff'
      for (const d of st.dots) {
        const x = ox + d.x * pw
        const y = oy + d.y * ph
        lc.beginPath()
        lc.arc(x, y, r, 0, TAU)
        lc.fill()
      }
    }
    lc.globalCompositeOperation = 'source-in'
    lc.imageSmoothingEnabled = true
    lc.imageSmoothingQuality = 'high'
    lc.drawImage(img, ox, oy, pw, ph)
    lc.globalCompositeOperation = 'source-over'
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(layer.cv as CanvasImageSource, 0, 0, W, H)
    ctx.restore()
    return
  }

  // 退化路径：无离屏画布时仅把"保留"笔画裁剪重画背景（无法做擦除合成）
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.beginPath()
  let any = false
  for (const st of strokes) {
    if (st.tool !== 'keep' || !st.dots?.length) continue
    const r = Math.max(0.4, num(st.radius, 0.02) * short * s)
    for (const d of st.dots) {
      const x = ox + d.x * pw
      const y = oy + d.y * ph
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, TAU)
      any = true
    }
  }
  if (any) {
    ctx.clip()
    ctx.drawImage(img, ox, oy, pw, ph)
  }
  ctx.restore()
}

/**
 * 绘制前景层：先按原始背景映射的保留/擦除笔刷，再叠加透明前景素材（居中 contain）。
 * 独立透明前景带一层极轻的柔和落影（随光源略偏左右、向下几像素），保留原透明通道，不会形成黑边。
 */
export function drawFront(ctx: Ctx, scene: Scene, art: Art): void {
  const cv = ctx?.canvas
  if (!cv) return
  const W = cv.width || 1
  const H = cv.height || 1
  ctx.save()
  ctx.setTransform(W, 0, 0, H, 0, 0)
  drawStrokes(ctx, scene, art, W, H)
  ctx.restore()

  const oimg = scene.overlay ? art?.[scene.overlay] : null
  const [ow, oh] = imageSize(oimg)
  if (scene.overlay && oimg && ow > 0 && oh > 0) {
    const b = scene.overlayBox
    const bw = b.w * W
    const bh = b.h * H
    const s = Math.min(bw / ow, bh / oh)
    const dw = ow * s
    const dh = oh * s
    const dx = b.x * W + (bw - dw) / 2
    const dy = b.y * H + (bh - dh) / 2
    const k = Math.max(0.5, Math.min(W, H) / 1080)
    const light = clamp(num(scene.light, 0), -1, 1)
    const shade = clamp01(num(scene.shade, 0))
    const shadowAlpha = (0.16 + 0.14 * shade).toFixed(3)
    ctx.save()
    // 阴影偏移与模糊按画布像素计算，不受归一化坐标变换影响
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.shadowColor = `rgba(${SHADOW_RGB},${shadowAlpha})`
    ctx.shadowBlur = 9 * k
    ctx.shadowOffsetX = -light * 4 * k
    ctx.shadowOffsetY = 5 * k
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(oimg, dx, dy, dw, dh)
    ctx.restore()
  }
}

/**
 * 光影：柔和的方向投影 + 脚底接触阴影。
 * 全画布尺寸、box 为归一化落点框；颜色为暖灰褐半透明，多层径向渐变叠加，不使用生硬黑椭圆或纯色块。
 */
export function drawShade(ctx: Ctx, scene: Scene, box: Rect): void {
  if (!ctx || !ctx.canvas || !scene || !box) return
  const support = { cx: box.x + box.w / 2, w: box.w * 0.72 }
  shade(ctx, scene, box, support)
}

function shade(
  ctx: Ctx,
  scene: Scene,
  box: Rect,
  support: { cx: number; w: number },
  productShade?: number,
): void {
  const cv = ctx?.canvas
  if (!cv) return
  const W = cv.width || 1
  const H = cv.height || 1
  // 单张阴影强度：0~1 绝对强度，未传（或非有限数）时跟随场景 shade
  const strength = clamp01(num(productShade, num(scene.shade, 0)))
  if (strength <= 0.001) return
  const soft = clamp01(num(scene.soft, 0.5))
  const length = clamp01(num(scene.length, 0.5))
  const light = clamp(num(scene.light, 0), -1, 1)
  const mag = Math.abs(light)
  const dir = -light // 光从左侧来时投影落向右侧
  const baseX = support.cx * W
  const floorY = (box.y + box.h) * H
  const sw = Math.max(6, support.w * W)
  const boxWpx = Math.max(sw, (box.w || 0) * W)
  const ph = Math.max(1, box.h * H)
  const castA = strength * (0.45 + 0.55 * mag)
  const reach = mag * length

  const ellipse = (cx: number, cy: number, rx: number, ry: number, rot: number, opacity: number) => {
    if (!(opacity > 0.0005) || !(rx > 0) || !(ry > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    // 柔度越高，峰值越靠内、边缘过渡越长
    g.addColorStop(0, `rgba(${SHADOW_RGB},${opacity.toFixed(4)})`)
    g.addColorStop(clamp(0.32 + 0.2 * soft, 0, 0.9), `rgba(${SHADOW_RGB},${(opacity * (0.82 - 0.22 * soft)).toFixed(4)})`)
    g.addColorStop(clamp(0.62 + 0.16 * soft, 0, 0.95), `rgba(${SHADOW_RGB},${(opacity * (0.42 - 0.2 * soft)).toFixed(4)})`)
    g.addColorStop(clamp(0.84 + 0.05 * soft, 0, 0.98), `rgba(${SHADOW_RGB},${(opacity * (0.14 - 0.08 * soft)).toFixed(4)})`)
    g.addColorStop(1, `rgba(${SHADOW_RGB},0)`)
    ctx.save()
    ctx.translate(cx, cy)
    if (rot) ctx.rotate(rot)
    ctx.scale(rx, ry)
    ctx.fillStyle = g
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)

  if (reach > 0.02) {
    const extent = ph * (0.1 + 0.7 * reach) + sw * (0.14 + 0.42 * reach)
    const rot = dir * (0.03 + 0.06 * length)
    // 远、中、近三层投影：越远越窄越淡，边缘全为渐隐
    ellipse(
      baseX + dir * extent * 0.95,
      floorY + extent * 0.08 + sw * 0.006,
      sw * 0.2 + extent * 0.46,
      sw * (0.045 + 0.03 * soft) + extent * 0.06,
      rot,
      0.2 * castA,
    )
    ellipse(
      baseX + dir * extent * 0.55,
      floorY + extent * 0.045 + sw * 0.005,
      sw * 0.36 + extent * 0.55,
      sw * (0.065 + 0.04 * soft) + extent * 0.09,
      rot,
      0.24 * castA,
    )
    ellipse(
      baseX + dir * extent * 0.2,
      floorY + extent * 0.018 + sw * 0.004,
      sw * 0.44 + extent * 0.22,
      sw * (0.07 + 0.04 * soft),
      rot * 0.5,
      0.24 * castA,
    )
  } else {
    // 顶光/居中光：贴底的一圈柔和环境阴影
    ellipse(baseX, floorY + sw * 0.008, sw * 0.62, sw * (0.085 + 0.05 * soft), 0, 0.16 * castA)
  }

  // 脚底接触阴影：宽度来自底部实际内容支撑宽度，中心压在摆放线稍下方，紧贴实物底部
  ellipse(baseX + dir * sw * 0.02, floorY + sw * 0.006, sw * 0.56, sw * (0.075 + 0.045 * soft), 0, 0.2 * strength)
  // 底部左右两条细短接触线，延展到包装底边两侧，避免宽罐/礼盒两侧显得浮起（仍是柔和渐隐）
  ellipse(baseX - boxWpx * 0.36, floorY + sw * 0.003, sw * 0.26, sw * (0.016 + 0.012 * soft), 0, 0.26 * strength)
  ellipse(baseX + boxWpx * 0.36, floorY + sw * 0.003, sw * 0.26, sw * (0.016 + 0.012 * soft), 0, 0.26 * strength)
  ellipse(baseX + dir * sw * 0.03, floorY + sw * 0.005, sw * 0.4, sw * (0.045 + 0.032 * soft), 0, 0.36 * strength)
  ellipse(baseX + dir * sw * 0.04, floorY + sw * 0.003, sw * 0.33, sw * (0.016 + 0.012 * soft), 0, 0.34 * strength)
  ctx.restore()
}

/**
 * 渲染一张干净的成片（无辅助线、无保护区框），铺满 ctx.canvas。
 * 第 7 个可选参数 productShade 为当前商品的绝对阴影强度（0~1；不传时跟随 scene.shade），
 * 只影响该商品的投影与脚底接触阴影，不改松枝、场景、商品几何与标签。
 * 返回实际内容框（归一化到成片坐标）与中文提醒列表。
 */
export function paint(
  ctx: Ctx,
  scene: Scene,
  p: Product,
  f: Format,
  art: Art,
  override?: Pose,
  productShade?: number,
): { box: Rect; issues: string[] } {
  const lay = layout(scene, p, f, art, override)
  drawBase(ctx, scene, art)
  shade(ctx, scene, lay.box, lay.support, productShade)

  const img = art?.[p.image]
  const [iw, ih] = imageSize(img)
  const cv = ctx?.canvas
  if (cv && img && iw > 0 && ih > 0) {
    const W = cv.width || 1
    const H = cv.height || 1
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, lay.image.x * W, lay.image.y * H, lay.image.w * W, lay.image.h * H)
    ctx.restore()
  }

  drawFront(ctx, scene, art)
  return { box: lay.box, issues: checkIssues(scene, p, f, art, lay) }
}
