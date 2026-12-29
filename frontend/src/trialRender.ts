import { api, getBlob, validateImage, type TrialGeometry, type TrialSettings } from './api'
import { bound } from './recipe'
import { ctx, surface } from './render'

export const backdrops = [
  {
    key: 'ice',
    name: '冰川水境',
    prompt: '浅冰蓝山景与通透冰块，清澈水面映出柔和折射光，保留商品原有包装和材质。',
  },
  {
    key: 'stone',
    name: '暖阳石台',
    prompt: '浅米色石灰岩展台，午后暖阳从左上方洒下，背景有柔和的树影，保持商品包装清晰。',
  },
  {
    key: 'rouge',
    name: '绯红光影',
    prompt: '深酒红色摄影棚，漆面台座映出微弱倒影，斜向光束勾勒商品轮廓，保留原有材质和标识。',
  },
  {
    key: 'pearl',
    name: '珍珠柔光',
    prompt: '银灰色弧形展厅，淡紫色柔光落在浅色大理石台面，保留真实材质和标识。',
  },
  {
    key: 'white',
    name: '纯净白底',
    prompt: '纯白无缝背景，商品居中完整展示，柔和棚拍光与自然接触阴影，保持包装、颜色与标识不变。',
  },
] as const

export type TrialScene = TrialSettings['scene']
export const neutralPose = { scale: 1, x: 0.5, y: 0.8 }
export function initialScene(prompt: string): TrialScene {
  const selected = backdrops.find((b) => prompt.startsWith(b.prompt))
  if (selected) return selected.key
  if (/纯白|白底|white background/i.test(prompt)) return 'white'
  if (/酒红|绯红|深红|红色|勃艮第|burgundy/i.test(prompt)) return 'rouge'
  if (/冰|海洋|水面|水影|水波|雪山|glacier|ocean/i.test(prompt)) return 'ice'
  if (/珍珠|大理石台面|银灰色弧形展厅|pearl/i.test(prompt)) return 'pearl'
  if (/石台|午后|米白|米色|树影|叶影|阳光|暖阳|晨光|夕阳|sunlight/i.test(prompt)) return 'stone'
  return prompt ? 'pearl' : 'ice'
}

export type Capture = {
  file: File
  original: HTMLCanvasElement
  cut: HTMLCanvasElement
  crop: { x: number; y: number }
  method: Awaited<ReturnType<typeof api.subject>>['method']
}
async function pixels(data: Blob | string) {
  const img = new Image()
  const url = typeof data === 'string' ? data : URL.createObjectURL(data)
  try {
    img.src = url
    await img.decode()
    const factor = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = surface(
      Math.max(1, Math.round(img.naturalWidth * factor)),
      Math.max(1, Math.round(img.naturalHeight * factor)),
    )
    ctx(canvas).drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    if (typeof data !== 'string') URL.revokeObjectURL(url)
  }
}

export async function loadBackdrops() {
  const sets = await getBlob('/api/v1/studio-trial/sets')
  return pixels(sets.slice(0, sets.size, 'image/png'))
}

export async function loadSample() {
  const result = await fetch('/mira-trial.png')
  if (!result.ok) throw Error('示例读取失败，请换用自己的商品图')
  return new File([await result.blob()], 'mira 香氛.png', { type: 'image/png' })
}

export async function prepareSubject(file: File) {
  await validateImage(file)
  const [original, matte] = await Promise.all([pixels(file), api.subject(file)])
  const [l, t, r, b] = matte.bounds
  const w = original.width,
    h = original.height
  const x = Math.floor(l * w),
    y = Math.floor(t * h)
  const cut = surface(Math.max(1, Math.ceil(r * w) - x), Math.max(1, Math.ceil(b * h) - y))
  const g = ctx(cut)
  g.drawImage(original, -x, -y)
  if (matte.method === 'solid' && matte.mask) {
    const mask = await pixels('data:image/png;base64,' + matte.mask)
    g.globalCompositeOperation = 'destination-in'
    g.drawImage(mask, -x, -y, w, h)
    g.globalCompositeOperation = 'source-over'
  }
  return { file, original, cut, crop: { x, y }, method: matte.method }
}

export function drawOriginal(canvas: HTMLCanvasElement, item: Capture, options: TrialSettings) {
  const g = ctx(canvas)
  const photo = options.keep ? item.original : item.cut
  const { left, top, width, height } = frameFor(canvas, photo, options)
  const sx = width / photo.width,
    sy = height / photo.height
  const dx = options.keep ? 0 : item.crop.x * sx,
    dy = options.keep ? 0 : item.crop.y * sy
  g.fillStyle = '#fff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(
    item.original,
    left - dx,
    top - dy,
    item.original.width * sx,
    item.original.height * sy,
  )
}

export function frameFor(
  canvas: { width: number; height: number },
  cut: { width: number; height: number },
  pose: Pick<TrialSettings, 'scale' | 'x' | 'y'>,
) {
  const { width: w, height: h } = canvas
  const factor = Math.min((0.76 * w) / cut.width, (0.657 * h) / cut.height) * pose.scale
  const width = cut.width * factor,
    height = cut.height * factor
  // x is the subject centre, y its contact point. Clamp even after changing ratio.
  const cx = bound(pose.x * w, width / 2 + w * 0.02, w * 0.98 - width / 2)
  const bottom = bound(pose.y * h, height + h * 0.025, h * 0.975)
  return { left: cx - width / 2, top: bottom - height, width, height, cx, bottom }
}

// 试拍几何把原始商品图（按 trialRender.prepareSubject/frameFor 裁切与摆放）映射到试拍画面。
// 仅当几何完整、来源/目标宽高比一致时返回像素变换，否则返回 null 让调用方退回原行为。
export function trialMaskTransform(
  geometry: TrialGeometry,
  source: { width: number; height: number },
  target: { width: number; height: number },
) {
  const values = [
    geometry.canvas_width,
    geometry.canvas_height,
    geometry.trial_canvas[0],
    geometry.trial_canvas[1],
    geometry.factor,
    geometry.left,
    geometry.top,
    geometry.crop[0],
    geometry.crop[1],
    geometry.cut_size[0],
    geometry.cut_size[1],
    geometry.photo_size[0],
    geometry.photo_size[1],
  ]
  if (!values.every((v) => Number.isFinite(v))) return null
  if (
    !(source.width > 0 && source.height > 0 && target.width > 0 && target.height > 0) ||
    !(geometry.canvas_width > 0 && geometry.canvas_height > 0) ||
    !(geometry.trial_canvas[0] > 0 && geometry.trial_canvas[1] > 0) ||
    !(geometry.factor > 0)
  )
    return null
  const canvasRatio = geometry.canvas_width / geometry.canvas_height
  const sourceRatio = source.width / source.height
  if (Math.abs(sourceRatio - canvasRatio) > Math.max(0.01, canvasRatio * 0.01)) return null
  const trialRatio = geometry.trial_canvas[0] / geometry.trial_canvas[1]
  const targetRatio = target.width / target.height
  if (Math.abs(targetRatio - trialRatio) > Math.max(0.01, trialRatio * 0.01)) return null
  const offsetX = geometry.keep ? 0 : geometry.crop[0]
  const offsetY = geometry.keep ? 0 : geometry.crop[1]
  if (!(offsetX >= 0 && offsetY >= 0)) return null
  if (!geometry.keep) {
    if (
      !(geometry.cut_size[0] > 0 && geometry.cut_size[1] > 0) ||
      Math.abs(geometry.photo_size[0] - geometry.cut_size[0]) > 1.5 ||
      Math.abs(geometry.photo_size[1] - geometry.cut_size[1]) > 1.5 ||
      offsetX + geometry.cut_size[0] > geometry.canvas_width + 1.5 ||
      offsetY + geometry.cut_size[1] > geometry.canvas_height + 1.5 ||
      offsetX > geometry.canvas_width ||
      offsetY > geometry.canvas_height
    )
      return null
  } else if (
    Math.abs(geometry.photo_size[0] - geometry.canvas_width) > 1.5 ||
    Math.abs(geometry.photo_size[1] - geometry.canvas_height) > 1.5
  ) {
    return null
  }
  const baseScaleX = target.width / geometry.trial_canvas[0]
  const baseScaleY = target.height / geometry.trial_canvas[1]
  const scaleX = (geometry.canvas_width / source.width) * geometry.factor * baseScaleX
  const scaleY = (geometry.canvas_height / source.height) * geometry.factor * baseScaleY
  if (!(scaleX > 0 && scaleY > 0) || !Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return null
  return {
    x: (geometry.left - offsetX * geometry.factor) * baseScaleX,
    y: (geometry.top - offsetY * geometry.factor) * baseScaleY,
    scaleX,
    scaleY,
  }
}

export type TrialMaskVersion = {
  id: string
  kind: string
  width: number
  height: number
  parent_version_id?: string | null
  meta?: {
    source_asset_id?: string | null
    trial?: { keep: boolean; scale: number; x: number; y: number } | null
    repair?: { reference_asset_id?: string | null } | null
  } | null
}

// 试拍或由 repair 父链回到同尺寸 trial 的修复版本，只有版本链/同源/同尺寸都可靠时才复用几何。
export function trialGeometryTrusted(
  version: TrialMaskVersion,
  geometry: TrialGeometry | null | undefined,
  versions: TrialMaskVersion[],
  sourceAssetId: string | undefined,
  mapSourceId: string | undefined,
) {
  if (!geometry || !sourceAssetId || !mapSourceId) return false
  if (sourceAssetId !== mapSourceId) return false
  if (!geometry.trial_version_id) return false
  if (geometry.source_asset_id && geometry.source_asset_id !== mapSourceId) return false
  if (!(version.width > 0 && version.height > 0)) return false
  const byId = new Map<string, TrialMaskVersion>()
  for (const item of versions) byId.set(item.id, item)
  byId.set(version.id, version)
  let current: TrialMaskVersion | undefined = version
  let trial: TrialMaskVersion | undefined
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (current.kind === 'trial') {
      trial = current
      break
    }
    if (current.kind !== 'repair') return false
    // 修复来源必须是这张试拍的原始商品图；另选参考图时不能复用试拍几何。
    const refs = [
      current.meta?.source_asset_id,
      current.meta?.repair?.reference_asset_id,
    ].filter((id): id is string => typeof id === 'string' && id.length > 0)
    if (!refs.length || refs.some((id) => id !== mapSourceId)) return false
    if (!current.parent_version_id) return false
    const parent = byId.get(current.parent_version_id)
    if (!parent || (parent.kind !== 'repair' && parent.kind !== 'trial')) return false
    current = parent
  }
  if (!trial || trial.id !== geometry.trial_version_id) return false
  if (
    Math.abs(trial.width - version.width) > 0.01 ||
    Math.abs(trial.height - version.height) > 0.01
  )
    return false
  if (
    Math.abs(geometry.trial_canvas[0] - trial.width) > 0.01 ||
    Math.abs(geometry.trial_canvas[1] - trial.height) > 0.01
  )
    return false
  if (
    version.kind === 'trial' &&
    version.meta?.source_asset_id &&
    version.meta.source_asset_id !== mapSourceId
  )
    return false
  const settings = trial.meta?.trial
  if (settings) {
    const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6
    if (typeof settings.keep === 'boolean' && settings.keep !== geometry.keep) return false
    if (typeof settings.scale === 'number' && !near(settings.scale, geometry.scale)) return false
    if (typeof settings.x === 'number' && !near(settings.x, geometry.x)) return false
    if (typeof settings.y === 'number' && !near(settings.y, geometry.y)) return false
  }
  return true
}

// 按同一试拍几何把原图 RGB 与 alpha 对齐到目标画布，用于“叠回原图主体”，避免方形原图被拉满。
export function mappedTrialOriginal(
  original: HTMLCanvasElement,
  geometry: TrialGeometry,
  target: { width: number; height: number },
) {
  const transform = trialMaskTransform(geometry, original, target)
  if (!transform) return null
  const out = surface(target.width, target.height)
  const g = ctx(out)
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'
  g.save()
  g.translate(transform.x, transform.y)
  g.scale(transform.scaleX, transform.scaleY)
  g.drawImage(original, 0, 0)
  g.restore()
  return out
}

// 把原始透明 PNG 的 alpha 按试拍几何映射到目标画布，产出白底黑透明的蒙版图。
export function mappedTrialMask(
  original: HTMLCanvasElement,
  geometry: TrialGeometry,
  target: { width: number; height: number },
) {
  const out = mappedTrialOriginal(original, geometry, target)
  if (!out) return null
  const g = ctx(out)
  // 保留映射后的 alpha，把颜色统一成白色，供 maskStart 作为蒙版来源读取。
  g.globalCompositeOperation = 'source-in'
  g.fillStyle = '#fff'
  g.fillRect(0, 0, out.width, out.height)
  g.globalCompositeOperation = 'source-over'
  return out
}
export function drawSet(g: CanvasRenderingContext2D, sheet: HTMLCanvasElement, key: TrialScene) {
  const { width: w, height: h } = g.canvas
  if (key === 'white') {
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, w, h)
    return
  }
  const i = backdrops.findIndex((b) => b.key === key)
  const hw = sheet.width / 2,
    hh = sheet.height / 2
  // Crop the surrounding room, keeping the tabletop at the same relative height.
  const tw = hw - 6,
    th = hh - 6,
    ratio = w / h
  const sw = Math.min(tw, th * ratio),
    sh = Math.min(th, tw / ratio)
  const shiftY = (th - sh) * 0.8
  g.drawImage(
    sheet,
    (i % 2) * hw + 3 + (tw - sw) / 2,
    Math.floor(i / 2) * hh + 3 + shiftY,
    sw,
    sh,
    0,
    0,
    w,
    h,
  )
}

function softShadow(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  alpha: number,
) {
  g.save()
  g.translate(x, y)
  g.scale(rx, ry)
  const tint = g.createRadialGradient(0, 0, 0, 0, 0, 1)
  tint.addColorStop(0, 'rgba(17,21,33,' + alpha + ')')
  tint.addColorStop(0.55, 'rgba(17,21,33,' + alpha * 0.39 + ')')
  tint.addColorStop(1, 'rgba(17,21,33,0)')
  g.fillStyle = tint
  g.fillRect(-1, -1, 2, 2)
  g.restore()
}

export function compose(
  canvas: HTMLCanvasElement,
  sets: HTMLCanvasElement,
  item: Capture,
  opts: TrialSettings,
) {
  const g = ctx(canvas),
    photo = opts.keep ? item.original : item.cut
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'
  drawSet(g, sets, opts.scene)
  const { left, top, width, height, cx, bottom } = frameFor(canvas, photo, opts)
  if (opts.shadow) {
    const flat = opts.scene === 'white'
    if ((opts.scene === 'ice' || opts.scene === 'rouge') && !opts.keep && item.method !== 'whole') {
      // Reflect just the foot of the packshot with a short linear fade.
      const depth = Math.max(1, Math.round(Math.min(height * 0.25, canvas.height - bottom)))
      const reflection = surface(Math.max(1, Math.round(width)), depth)
      const c = ctx(reflection)
      c.save()
      c.scale(1, -1)
      c.drawImage(photo, 0, -height, reflection.width, height)
      c.restore()
      const fade = c.createLinearGradient(0, 0, 0, depth)
      fade.addColorStop(0, 'rgba(0,0,0,.31)')
      fade.addColorStop(1, 'rgba(0,0,0,0)')
      c.globalCompositeOperation = 'destination-in'
      c.fillStyle = fade
      c.fillRect(0, 0, reflection.width, depth)
      g.drawImage(reflection, left, bottom - 1)
      reflection.width = reflection.height = 0
    }
    const base = Math.min(width, height)
    softShadow(
      g,
      cx + width * 0.14,
      bottom - base * 0.015,
      width * 0.88,
      base * 0.115,
      flat ? 0.13 : 0.26,
    )
    softShadow(g, cx, bottom - base * 0.018, width * 0.55, base * 0.057, flat ? 0.18 : 0.48)
  }
  g.drawImage(photo, left, top, width, height)
}
