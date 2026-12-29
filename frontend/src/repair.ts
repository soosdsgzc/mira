import { uid, type Zone } from './layout'
import { blank, type Edition } from './recipe'
import type { Asset, SourceMappingRepair, Task, TrialGeometry, Version } from './api'

export type RepairRect = Pick<Zone, 'x' | 'y' | 'w' | 'h'>
export type RepairAlignment = 'auto' | 'manual'

export const MAX_REPAIR_FEATHER = 48
export const MAX_ZONES = 12
export const MIN_TARGET_PIXELS = 2

export const bound = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))
const round6 = (n: number) => Math.round(n * 1e6) / 1e6

export function normalizeRect(
  a: { x: number; y: number },
  b: { x: number; y: number },
): RepairRect {
  const x0 = bound(Math.min(a.x, b.x)),
    y0 = bound(Math.min(a.y, b.y)),
    x1 = bound(Math.max(a.x, b.x)),
    y1 = bound(Math.max(a.y, b.y))
  return {
    x: round6(x0),
    y: round6(y0),
    w: round6(Math.max(0, x1 - x0)),
    h: round6(Math.max(0, y1 - y0)),
  }
}

// Shared half-up convention with the backend (for non-negative coordinates JS Math.round = floor(v + 0.5)).
export const roundHalfUp = (value: number) => Math.floor(value + 0.5)

export function pixelBox(
  rect: RepairRect,
  width: number,
  height: number,
): [number, number, number, number] {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v))
  const x0 = clamp(roundHalfUp(rect.x * width), width)
  const y0 = clamp(roundHalfUp(rect.y * height), height)
  const x1 = clamp(roundHalfUp((rect.x + rect.w) * width), width)
  const y1 = clamp(roundHalfUp((rect.y + rect.h) * height), height)
  return [x0, y0, x1, y1]
}

export function regionPixelValid(rect: RepairRect | undefined, width: number, height: number) {
  if (!rect || width <= 0 || height <= 0) return false
  const [x0, y0, x1, y1] = pixelBox(rect, width, height)
  return x1 - x0 >= MIN_TARGET_PIXELS && y1 - y0 >= MIN_TARGET_PIXELS
}

export function regionPixels(rect: RepairRect, width: number, height: number) {
  const [x0, y0, x1, y1] = pixelBox(rect, width, height)
  return { width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

export function clampRect(rect: RepairRect): RepairRect {
  const w = Math.min(1, Math.max(0.0001, round6(rect.w)))
  const h = Math.min(1, Math.max(0.0001, round6(rect.h)))
  return {
    x: round6(Math.min(1 - w, Math.max(0, rect.x))),
    y: round6(Math.min(1 - h, Math.max(0, rect.y))),
    w,
    h,
  }
}

export function moveRect(rect: RepairRect, dx: number, dy: number): RepairRect {
  return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy })
}

export function defaultSourceRect(target: RepairRect): RepairRect {
  return clampRect({ ...target })
}

// Scale around the source centre and nudge it in normalized reference coordinates.
export function adjustSourceRect(
  base: RepairRect,
  scalePercent: number,
  nudgeXPercent: number,
  nudgeYPercent: number,
): RepairRect {
  const requested = Math.max(0.5, Math.min(2, scalePercent / 100))
  const factor = Math.min(requested, 1 / Math.max(base.w, 0.0001), 1 / Math.max(base.h, 0.0001))
  const w = Math.max(0.0001, base.w * factor)
  const h = Math.max(0.0001, base.h * factor)
  const cx = base.x + base.w / 2 + nudgeXPercent / 100
  const cy = base.y + base.h / 2 + nudgeYPercent / 100
  return clampRect({
    x: Math.min(1 - w, Math.max(0, cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, cy - h / 2)),
    w,
    h,
  })
}

export function overlaps(a: RepairRect, b: RepairRect) {
  return (
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-9 &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-9
  )
}

export function isBakedVersion(kind?: string) {
  return kind === 'layout' || kind === 'story'
}

// Prepare the new version's canvas recipe without re-applying original-subject restore
// or baking text/effects already present in a layout/story image a second time.
export function repairEdition(
  parent: Edition,
  target: RepairRect,
  options: { versionKind?: string } = {},
) {
  const baked = isBakedVersion(options.versionKind)
  const inherited: Edition = baked
    ? { ...blank, zones: parent.zones.map((z) => ({ ...z })) }
    : { ...parent, zones: parent.zones.map((z) => ({ ...z })) }
  const affected = inherited.zones.filter((z) => overlaps(z, target)).map((z) => z.id)
  let zones = inherited.zones.map((z) =>
    affected.includes(z.id) ? { ...z, checked: false } : { ...z },
  )
  let addedZone: Zone | undefined
  if (!affected.length && zones.length < MAX_ZONES) {
    addedZone = {
      id: uid(),
      name: '修复区域',
      x: target.x,
      y: target.y,
      w: target.w,
      h: target.h,
      checked: false,
    }
    zones = [...zones, addedZone]
  }
  const edition: Edition = baked
    ? {
        ...inherited,
        zones,
        restore: false,
        autoOriginal: false,
        job: '',
        candidate: '',
        showText: false,
        cut: false,
        scene: 'original',
        tone: { high: 0, soft: 0.4, local: false },
        ambient: 0.5,
        shade: 0.35,
        reflection: 0.2,
        edge: 0,
        contract: 0,
        strokes: [],
      }
    : {
        ...inherited,
        zones,
        restore: false,
        autoOriginal: false,
        job: '',
      }
  return { edition, affected, addedZone }
}

function taskOriginal(tasks: Task[], versionId: string): string {
  const visited = new Set<string>()
  let id = versionId
  while (id && !visited.has(id)) {
    visited.add(id)
    const task = tasks.find((t) => t.steps.some((step) => step.output?.version_id === id))
    if (typeof task?.payload.asset_id === 'string') return task.payload.asset_id
    if (typeof task?.payload.version_id !== 'string') break
    id = task.payload.version_id
  }
  return ''
}

export type RepairSourceTrace = { assetId?: string; via?: string; reason?: string }

// Default to the real original referenced by a trial version, repair history or version/task chain.
export function traceRepairSource(input: {
  version?: Version
  asset?: Asset
  assets: Asset[]
  tasks: Task[]
  versions?: Version[]
  preferredRef?: string
  excludeAssetId?: string
}): RepairSourceTrace {
  const { version, asset, assets, tasks, versions = [], preferredRef, excludeAssetId } = input
  const usable = (id: unknown): string => {
    if (typeof id !== 'string' || !id || id === excludeAssetId) return ''
    return assets.some((a) => a.id === id) ? id : ''
  }
  if (version) {
    const directRepair = usable(version.meta?.repair?.reference_asset_id)
    if (directRepair) return { assetId: directRepair, via: '版本记录的参考原图' }
    const seen = new Set<string>()
    let current: Version | undefined = version
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      const meta = current.meta
      const direct =
        usable(meta?.source_asset_id) ||
        usable((meta as { asset_id?: string } | null | undefined)?.asset_id)
      if (direct)
        return {
          assetId: direct,
          via: current.id === version.id ? '版本记录的商品原图' : '版本链追溯的原图',
        }
      const fromTask = usable(taskOriginal(tasks, current.id))
      if (fromTask)
        return {
          assetId: fromTask,
          via: current.id === version.id ? '生成任务追溯的原图' : '版本链任务追溯的原图',
        }
      const parentId: string | null | undefined = current.parent_version_id
      current = parentId ? versions.find((v) => v.id === parentId) : undefined
    }
    const preferred = usable(preferredRef)
    if (preferred) {
      return {
        assetId: preferred,
        via: '本项目参考图',
        reason: '这张成图没有可追溯的原始商品图记录，已选用本项目参考图；可更换或重新导入。',
      }
    }
    const other = assets.find((a) => usable(a.id))
    if (other) {
      return {
        assetId: other.id,
        via: '本项目素材',
        reason: '这张成图没有可追溯的原始商品图记录，已选用本项目另一张素材；请确认它就是原始参考图。',
      }
    }
    return {
      reason: '这张成图没有可追溯的原始商品图，项目中也没有其他素材。请导入参考原图后再修复。',
    }
  }
  if (asset) {
    const preferred = usable(preferredRef)
    if (preferred) return { assetId: preferred, via: '本项目参考图' }
    const other = assets.find((a) => usable(a.id))
    if (other) {
      return {
        assetId: other.id,
        via: '本项目素材',
        reason: '当前待修图片是直接导入的素材，请确认选用的参考图就是它的原始商品图。',
      }
    }
    return {
      reason: '当前待修图片需要另一张原始商品图作为参考，但项目中还没有可用素材。请先导入参考原图。',
    }
  }
  return { reason: '请先选择一张成图或素材后再修复。' }
}

export function pickInitialZone(zones: Zone[], activeId?: string) {
  return (
    (activeId ? zones.find((zone) => zone.id === activeId) : undefined) ??
    zones.find((zone) => !zone.checked) ??
    zones[0]
  )
}

export type DecodedSize = { width: number; height: number }

// Decode through the same EXIF-oriented view as the displayed image; stored asset dimensions
// may reflect the pre-rotation file for legacy records.
export async function decodedImageSize(blob: Blob): Promise<DecodedSize | undefined> {
  const scope = globalThis as unknown as {
    createImageBitmap?: (
      image: Blob,
      options?: { imageOrientation?: string },
    ) => Promise<{ width?: number; height?: number; close?: () => void }>
  }
  if (typeof scope.createImageBitmap === 'function') {
    try {
      const bitmap = await scope.createImageBitmap(blob, { imageOrientation: 'from-image' })
      const size =
        bitmap &&
        typeof bitmap.width === 'number' &&
        typeof bitmap.height === 'number' &&
        bitmap.width > 0 &&
        bitmap.height > 0
          ? { width: bitmap.width, height: bitmap.height }
          : undefined
      bitmap?.close?.()
      if (size) return size
    } catch {
      // Fall through to the <img> natural size when createImageBitmap is unavailable.
    }
  }
  return undefined
}


export type ZoneSource =
  | { kind: 'mapped'; assetId?: string; zone: RepairRect }
  | { kind: 'default'; zone: RepairRect }
  | { kind: 'unavailable'; reason: string }

function rectInside(zone: RepairRect, container: RepairRect, eps = 1e-4) {
  return (
    zone.x >= container.x - eps &&
    zone.y >= container.y - eps &&
    zone.x + zone.w <= container.x + container.w + eps &&
    zone.y + zone.h <= container.y + container.h + eps
  )
}

export function mapRepairZone(
  zone: RepairRect,
  entry: Pick<SourceMappingRepair, 'target' | 'source' | 'effective_source'>,
): RepairRect | null {
  const from = entry.target
  const to = entry.effective_source ?? entry.source
  if (from.w <= 0 || from.h <= 0 || !rectInside(zone, from)) return null
  const scaleX = to.w / from.w
  const scaleY = to.h / from.h
  const mapped = {
    x: to.x + (zone.x - from.x) * scaleX,
    y: to.y + (zone.y - from.y) * scaleY,
    w: zone.w * scaleX,
    h: zone.h * scaleY,
  }
  if (mapped.x < -1e-5 || mapped.y < -1e-5 || mapped.x + mapped.w > 1 + 1e-5 || mapped.y + mapped.h > 1 + 1e-5)
    return null
  return clampRect(mapped)
}

export function mapTrialZone(zone: RepairRect, geometry: TrialGeometry): RepairRect | null {
  const [width, height] = geometry.trial_canvas
  if (!(geometry.factor > 0 && width > 0 && height > 0 && geometry.canvas_width > 0 && geometry.canvas_height > 0))
    return null
  const [tx0, ty0, tx1, ty1] = pixelBox(zone, width, height)
  if (tx1 <= tx0 || ty1 <= ty0) return null
  const offsetX = geometry.keep ? 0 : geometry.crop[0]
  const offsetY = geometry.keep ? 0 : geometry.crop[1]
  const ox0 = (tx0 - geometry.left) / geometry.factor + offsetX
  const ox1 = (tx1 - geometry.left) / geometry.factor + offsetX
  const oy0 = (ty0 - geometry.top) / geometry.factor + offsetY
  const oy1 = (ty1 - geometry.top) / geometry.factor + offsetY
  const sx0 = ox0 / geometry.canvas_width
  const sx1 = ox1 / geometry.canvas_width
  const sy0 = oy0 / geometry.canvas_height
  const sy1 = oy1 / geometry.canvas_height
  const eps = 1e-7
  if (sx0 < -eps || sy0 < -eps || sx1 > 1 + eps || sy1 > 1 + eps || sx1 - sx0 <= 0 || sy1 - sy0 <= 0)
    return null
  return clampRect({ x: sx0, y: sy0, w: sx1 - sx0, h: sy1 - sy0 })
}

export function repairEntriesFromVersion(
  version: Version | undefined,
  versions: Version[] = [],
): SourceMappingRepair[] {
  const entries: SourceMappingRepair[] = []
  const seen = new Set<string>()
  let current = version
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (current.kind === 'repair') {
      const rep = current.meta?.repair
      if (rep && rep.target && (rep.effective_source || rep.source) && rep.reference_asset_id) {
        const source = rep.source ?? rep.effective_source!
        const effective = rep.effective_source ?? source
        entries.push({
          repair_id: rep.repair_id || current.id,
          reference_asset_id: rep.reference_asset_id,
          target: rep.target,
          source,
          effective_source: effective,
          target_pixels: rep.target_pixels ?? [],
          source_pixels: rep.source_pixels ?? [],
          trial_geometry: rep.trial_geometry ?? null,
        })
      }
    }
    const parentId = current.parent_version_id
    current = parentId ? versions.find((item) => item.id === parentId) : undefined
  }
  return entries
}

export function resolveZoneSource(
  zone: RepairRect & { id?: string },
  options: {
    versionKind?: string
    repairs?: SourceMappingRepair[]
    trialGeometry?: TrialGeometry | null
    trialSourceAssetId?: string | null
    trialError?: string | null
    trustedHints?: Array<{
      zoneId: string
      referenceAssetId: string
      x: number
      y: number
      w: number
      h: number
    }>
    sourceAssetId?: string
    sourceSize?: { width: number; height: number }
    targetSize?: { width: number; height: number }
  },
): ZoneSource {
  const {
    versionKind,
    repairs = [],
    trialGeometry,
    trialSourceAssetId,
    trialError,
    trustedHints = [],
    sourceAssetId,
    sourceSize,
    targetSize,
  } = options
  for (const entry of repairs) {
    if (!entry.reference_asset_id) continue
    const mapped = mapRepairZone(zone, entry)
    if (mapped) return { kind: 'mapped', assetId: entry.reference_asset_id, zone: mapped }
  }
  if (trialGeometry && trialSourceAssetId) {
    const mapped = mapTrialZone(zone, trialGeometry)
    if (mapped) return { kind: 'mapped', assetId: trialSourceAssetId, zone: mapped }
  }
  const trusted = zone.id ? trustedHints.find((hint) => hint.zoneId === zone.id) : undefined
  if (trusted && trusted.referenceAssetId) {
    return {
      kind: 'mapped',
      assetId: trusted.referenceAssetId,
      zone: clampRect({ x: trusted.x, y: trusted.y, w: trusted.w, h: trusted.h }),
    }
  }
  if (versionKind === 'trial' || versionKind === 'repair' || repairs.length > 0 || trialError) {
    return {
      kind: 'unavailable',
      reason:
        trialError ||
        '该区域缺少可定位的原图对照，未显示可能错位的原图。请点「用原图修复」补充来源后再核对。',
    }
  }
  if (!sourceAssetId) return { kind: 'default', zone }
  if (sourceSize && targetSize && sourceSize.width > 0 && targetSize.width > 0) {
    const sourceRatio = sourceSize.width / sourceSize.height
    const targetRatio = targetSize.width / targetSize.height
    if (Math.abs(sourceRatio - targetRatio) / Math.max(sourceRatio, targetRatio) > 0.015) {
      return {
        kind: 'unavailable',
        reason: '原图与成图尺寸比例不同，无法按同一位置可靠对照。',
      }
    }
  }
  return { kind: 'default', zone }
}

export function newRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID().replace(/-/g, '')
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function')
    crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}


export function nextProofZoneId(
  zones: Array<{ id: string; checked: boolean }>,
  activeId: string | undefined,
  available: (id: string) => boolean,
) {
  const others = zones.filter((zone) => zone.id !== activeId)
  return (
    others.find((zone) => !zone.checked && available(zone.id))?.id ??
    others.find((zone) => !zone.checked)?.id ??
    others.find((zone) => !available(zone.id))?.id
  )
}

export function proofConfirmLabel(options: {
  unavailable?: string
  allChecked: boolean
  checked: boolean
}) {
  if (options.unavailable) return '无法核对'
  if (options.allChecked) return '完成核对'
  return options.checked ? '下一处' : '确认此处'
}

export function repairErrorHint(code: string, message: string) {
  const base = message || '修复处理失败，请重试'
  if (code === 'REGION_TOO_SMALL') return base + ' 请拖出更大的目标或来源区域。'
  if (code === 'SAME_SOURCE') return base + ' 请更换参考原图。'
  if (code === 'SOURCE_CHANGED' || code === 'TARGET_CHANGED')
    return base + ' 请重新选择来源或重新载入成图后再预览。'
  if (code === 'STALE_PREVIEW' || code === 'PREVIEW_EXPIRED' || code === 'PREVIEW_INVALID')
    return base + ' 已保留原有版本，请重新预览后再应用。'
  if (code === 'PREVIEW_NOT_FOUND') return base + ' 请重新框选并生成预览。'
  if (code === 'ID_CONFLICT') return base + ' 请重新预览后再应用。'
  if (code === 'REVISION_CONFLICT') return base + ' 请先处理画布冲突或重新打开项目后再试。'
  if (code === 'OFFLINE') return base + ' 可重试，相同请求不会重复生成版本。'
  return base
}
