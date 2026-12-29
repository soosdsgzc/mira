import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as PE,
} from 'react'
import {
  Eye,
  ImageUp,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  Wand2,
} from 'lucide-react'
import {
  api,
  getBlob,
  StudioError,
  validateImage,
  type Asset,
  type RepairPreview,
  type RepairResult,
} from './api'
import type { Picture } from './document'
import type { Zone } from './layout'
import type { Studio } from './studio'
import {
  adjustSourceRect,
  bound,
  clampRect,
  decodedImageSize,
  defaultSourceRect,
  MAX_REPAIR_FEATHER,
  MAX_ZONES,
  moveRect,
  newRequestId,
  normalizeRect,
  pickInitialZone,
  regionPixelValid,
  regionPixels,
  repairErrorHint,
  traceRepairSource,
  type DecodedSize,
  type RepairAlignment,
  type RepairRect,
} from './repair'
import './repair.css'

const ALIGNMENT_NOTE_PREFIXES = [
  '已自动局部对齐',
  '原位与来源完整一致',
  '原位一致',
  '存在多个',
  '已尝试局部对齐',
  '已按试拍几何',
  '当前试拍成图',
  '试拍版本与当前成图',
  '当前参考原图不是这张试拍',
  '目标区域超出试拍',
  '参考图与目标区域差异较大',
  '使用手动指定的来源框',
]

function isAlignmentNote(note: string) {
  return ALIGNMENT_NOTE_PREFIXES.some((prefix) => note.startsWith(prefix))
}

const toRect = (z: Pick<Zone, 'x' | 'y' | 'w' | 'h'>): RepairRect => ({
  x: z.x,
  y: z.y,
  w: z.w,
  h: z.h,
})

function styleOf(rect: RepairRect) {
  return {
    left: rect.x * 100 + '%',
    top: rect.y * 100 + '%',
    width: rect.w * 100 + '%',
    height: rect.h * 100 + '%',
  }
}

function labelStyle(rect: RepairRect): CSSProperties {
  const top = Math.max(0, Math.min(100, rect.y * 100))
  const bottom = Math.max(0, Math.min(100, (rect.y + rect.h) * 100))
  const left = Math.min(Math.max(rect.x * 100, 1), 72)
  if (top > 12) return { left: left + '%', top: top + '%', transform: 'translateY(calc(-100% - 4px))' }
  if (bottom < 88) return { left: left + '%', top: bottom + '%', transform: 'translateY(4px)' }
  return { left: left + '%', top: '4px' }
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0
  return {
    background:
      'linear-gradient(to right, var(--blue) 0%, var(--blue) ' +
      pct +
      '%, #e3ebf5 ' +
      pct +
      '%, #e3ebf5 100%)',
  }
}

function inside(rect: RepairRect, point: { x: number; y: number }) {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.w &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.h
  )
}

function errorText(e: unknown) {
  if (e instanceof StudioError) return repairErrorHint(e.code, e.message)
  return repairErrorHint('', e instanceof Error ? e.message : '修复处理失败，请重试')
}

export function useBlobUrl(url?: string) {
  const [state, set] = useState<{
    key: string
    url?: string
    error?: string
    size?: DecodedSize
  }>()
  useEffect(() => {
    if (!url) {
      set(undefined)
      return
    }
    let live = true
    let objectUrl: string | undefined
    getBlob(url)
      .then(async (blob) => {
        const size = await decodedImageSize(blob)
        if (!live) return
        try {
          objectUrl = URL.createObjectURL(blob)
          set({ key: url, url: objectUrl, size })
        } catch {
          set({ key: url, error: '无法显示这张图片' })
        }
      })
      .catch(() => {
        if (live) set({ key: url, error: '图片载入失败，请重新选择或导入。' })
      })
    return () => {
      live = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  return state?.key === url ? state : undefined
}

type DragState =
  | {
      kind: 'target-draw'
      pointerId: number
      start: { x: number; y: number }
    }
  | {
      kind: 'source-draw'
      pointerId: number
      start: { x: number; y: number }
    }
  | {
      kind: 'source-move'
      pointerId: number
      start: { x: number; y: number }
      origin: RepairRect
      base: RepairRect
      align: RepairAlignment
      scalePct: number
      nudgeX: number
      nudgeY: number
    }

export type RepairSourceHint = {
  zoneId: string
  referenceAssetId: string
  source: RepairRect
}

export type RepairWorkspaceProps = {
  s: Studio
  target: Picture
  zones: Zone[]
  initialZoneId?: string
  sourceHints?: RepairSourceHint[]
  onClose: () => void
  onApplied: (result: RepairResult, targetRect: RepairRect) => Promise<void> | void
  onOpenStandalone?: () => void
  onResolveCanvasConflict?: () => void
}

export function RepairWorkspace({
  s,
  target,
  zones,
  initialZoneId,
  sourceHints,
  onClose,
  onApplied,
  onOpenStandalone,
  onResolveCanvasConflict,
}: RepairWorkspaceProps) {
  const assets: Asset[] = s.data?.assets ?? []
  const hintForZone = (zoneId?: string): RepairSourceHint | undefined => {
    if (!zoneId || !sourceHints?.length) return undefined
    const hint = sourceHints.find((item) => item.zoneId === zoneId)
    if (!hint) return undefined
    if (hint.referenceAssetId === target.asset?.id) return undefined
    if (!assets.some((asset) => asset.id === hint.referenceAssetId)) return undefined
    return hint
  }
  const hintKey = (hint: RepairSourceHint) =>
    [
      hint.zoneId,
      hint.referenceAssetId,
      hint.source.x,
      hint.source.y,
      hint.source.w,
      hint.source.h,
    ].join('|')
  const persistable = !!s.id && !!(target.version || target.asset)
  const traced = useMemo(
    () =>
      traceRepairSource({
        version: target.version,
        asset: target.asset,
        assets,
        tasks: s.tasks ?? [],
        versions: s.data?.versions ?? [],
        preferredRef: s.doc?.ref,
        excludeAssetId: target.asset?.id,
      }),
    [assets, s.data?.versions, s.doc?.ref, s.tasks, target.asset, target.version],
  )
  useEffect(() => {
    let live = true
    const pending: Asset[] = []
    for (const asset of assets) {
      if (asset.id === target.asset?.id || requestedAssets.current.has(asset.id)) continue
      requestedAssets.current.add(asset.id)
      pending.push(asset)
    }
    for (const asset of pending) {
      getBlob(asset.preview_url)
        .then((blob) => decodedImageSize(blob))
        .then((size) => {
          if (live && size)
            setAssetDims((prev) => (prev[asset.id] ? prev : { ...prev, [asset.id]: size }))
        })
        .catch(() => {})
    }
    return () => {
      live = false
    }
  }, [assets, target.asset?.id])
  const initialZone = pickInitialZone(zones, initialZoneId)
  const initialRect = initialZone ? toRect(initialZone) : undefined
  const initialHint = hintForZone(initialZone?.id)
  const [selectedZoneId, setSelectedZoneId] = useState<string | undefined>(initialZone?.id)
  const [targetRect, setTargetRect] = useState<RepairRect | undefined>(initialRect)
  const [sourceBase, setSourceBase] = useState<RepairRect | undefined>(
    initialHint ? { ...initialHint.source } : initialRect ? defaultSourceRect(initialRect) : undefined,
  )
  const [align, setAlign] = useState<RepairAlignment>(initialHint ? 'manual' : 'auto')
  const [scalePct, setScalePct] = useState(100)
  const [nudgeX, setNudgeX] = useState(0)
  const [nudgeY, setNudgeY] = useState(0)
  const [feather, setFeather] = useState(0)
  const [refId, setRefId] = useState(initialHint?.referenceAssetId ?? traced.assetId ?? '')
  const [preview, setPreview] = useState<{ meta: RepairPreview; url: string }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [applyError, setApplyError] = useState('')
  const [pendingApply, setPendingApply] = useState<{
    project_id: string
    request_id: string
    preview_id: string
    params_hash: string
    targetRect: RepairRect
  }>()
  const [applying, setApplying] = useState(false)
  const [canvasStale, setCanvasStale] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [split, setSplit] = useState(100)
  const [holdBefore, setHoldBefore] = useState(false)
  const [zoomFocus, setZoomFocus] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [drawingTarget, setDrawingTarget] = useState<RepairRect>()
  const [drawingSource, setDrawingSource] = useState<RepairRect>()
  const [targetNatural, setTargetNatural] = useState<DecodedSize>()
  const [refNatural, setRefNatural] = useState<DecodedSize>()
  const [assetDims, setAssetDims] = useState<Record<string, DecodedSize>>({})
  const [mobilePane, setMobilePane] = useState<'reference' | 'target' | 'options'>('target')

  const previewUrlRef = useRef<string | undefined>(undefined)
  const activePreviewId = useRef<string | undefined>(undefined)
  const sequence = useRef(0)
  const mounted = useRef(true)
  const applyingRef = useRef(false)
  const drag = useRef<DragState | null>(null)
  const splitDrag = useRef<{ pointerId: number; origin: number; current: number } | null>(null)
  const requestedAssets = useRef<Set<string>>(new Set())
  const manualSourceEdit = useRef(false)
  const appliedHintKey = useRef<string | undefined>(
    initialHint ? hintKey(initialHint) : undefined,
  )
  const tempTarget = useRef<RepairRect | undefined>(undefined)
  const tempSource = useRef<RepairRect | undefined>(undefined)
  const viewRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef<HTMLDivElement>(null)
  const refBoxRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const writer = s.writer
  const writerStatus = writer?.status ?? s.status
  const canvasBlockedReason = canvasStale
    ? '画布已被其他窗口修改，本次修复没有生成版本。请先处理画布冲突或重新打开项目，再重新预览并应用修复。'
    : writerStatus === '版本冲突'
      ? '画布版本冲突：另一个窗口已保存新内容。请先处理画布冲突或重新打开项目，再应用修复。'
      : writerStatus === '未保存'
        ? '画布尚未保存成功，请先检查本机连接或磁盘并重试保存，再应用修复。'
        : ''
  const canvasDisabled = !!canvasBlockedReason
  const referenceAsset = assets.find((a) => a.id === refId)
  const referenceAvailable = !!referenceAsset && referenceAsset.id !== target.asset?.id
  const refOptions = assets.filter((a) => a.id !== target.asset?.id)
  const targetUrl = persistable ? target.url : undefined
  const targetImage = useBlobUrl(targetUrl)
  const referenceImage = useBlobUrl(referenceAvailable ? referenceAsset.preview_url : undefined)
  // Prefer decoded visual dimensions (EXIF orientation applied), falling back to legacy stored dimensions.
  const targetDims: DecodedSize = targetImage?.size ??
    targetNatural ?? {
      width: target.version?.width ?? target.asset?.width ?? target.width ?? 0,
      height: target.version?.height ?? target.asset?.height ?? target.height ?? 0,
    }
  const refDims: DecodedSize = referenceImage?.size ??
    refNatural ??
    (referenceAsset
      ? { width: referenceAsset.width, height: referenceAsset.height }
      : { width: 0, height: 0 })
  const sourceRect = useMemo(
    () => (sourceBase ? adjustSourceRect(sourceBase, scalePct, nudgeX, nudgeY) : undefined),
    [sourceBase, scalePct, nudgeX, nudgeY],
  )
  const targetSourceKey = target.version?.id
    ? 'v:' + target.version.id
    : target.asset?.id
      ? 'a:' + target.asset.id
      : ''
  const requestContext = {
    target_version_id: target.version?.id,
    target_asset_id: target.asset?.id,
    reference_asset_id: refId,
    target: targetRect,
    source: sourceRect,
    align,
    feather_px: feather,
  }
  const localProblem = !persistable
    ? ''
    : !targetRect
      ? '请先选择已有核对区域，或在中间成图上拖出需要修复的区域。'
      : !regionPixelValid(targetRect, targetDims.width, targetDims.height)
        ? '目标区域过小或为空，请重新框选更大的区域。'
        : !refId
          ? '请先选择或导入参考原图。'
          : !referenceAvailable
            ? '参考原图无效或与待修图片相同，请重新选择。'
            : !sourceRect
              ? '请在参考原图上框出取样区域。'
              : !regionPixelValid(sourceRect, refDims.width, refDims.height)
                ? '来源区域过小或为空，请重新框选参考区域。'
                : ''
  const previewKey = localProblem
    ? ''
    : JSON.stringify({
        project: s.id,
        target: targetSourceKey,
        refId,
        targetRect,
        sourceRect,
        align,
        feather,
        dims: [targetDims.width, targetDims.height, refDims.width, refDims.height],
        reloadTick,
      })

  function revokePreviewUrl() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = undefined
    }
  }
  function cancelServerPreview(id?: string) {
    if (id && s.id) void api.repairPreviewCancel(s.id, id).catch(() => {})
  }
  function clearPreviewState() {
    revokePreviewUrl()
    setPreview(undefined)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      sequence.current++
      revokePreviewUrl()
      const id = activePreviewId.current
      activePreviewId.current = undefined
      cancelServerPreview(id)
    }
  }, [])

  // Source mapping from Proof can arrive asynchronously; apply it once per zone unless the user
  // has already manually changed the reference/source in this zone.
  useEffect(() => {
    if (!selectedZoneId || applyingRef.current) return
    const hint = hintForZone(selectedZoneId)
    if (!hint) return
    const key = hintKey(hint)
    if (manualSourceEdit.current || appliedHintKey.current === key) return
    setRefId(hint.referenceAssetId)
    setSourceBase({ ...hint.source })
    setAlign('manual')
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setDrawingSource(undefined)
    setDrawingTarget(undefined)
    setApplyError('')
    setNotice('')
    appliedHintKey.current = key
  }, [sourceHints, selectedZoneId])

  // Preview is regenerated after the user pauses; late responses never overwrite newer choices.
  useEffect(() => {
    const seq = ++sequence.current
    const oldId = activePreviewId.current
    activePreviewId.current = undefined
    if (oldId) cancelServerPreview(oldId)
    clearPreviewState()
    setError('')
    setApplyError('')
    if (!previewKey) {
      setLoading(false)
      return
    }
    setLoading(true)
    const timer = window.setTimeout(async () => {
      let createdId: string | undefined
      try {
        const body = requestContext.target_version_id
          ? { ...requestContext, target_asset_id: undefined }
          : { ...requestContext, target_version_id: undefined }
        const meta = await api.repairPreview(s.id, body)
        createdId = meta.preview_id
        if (!mounted.current || seq !== sequence.current) {
          cancelServerPreview(createdId)
          return
        }
        const blob = await getBlob(meta.preview_url)
        if (!mounted.current || seq !== sequence.current) {
          cancelServerPreview(createdId)
          return
        }
        const url = URL.createObjectURL(blob)
        if (!mounted.current || seq !== sequence.current) {
          URL.revokeObjectURL(url)
          cancelServerPreview(createdId)
          return
        }
        createdId = undefined
        previewUrlRef.current = url
        activePreviewId.current = meta.preview_id
        setPreview({ meta, url })
        setSplit(100)
        setHoldBefore(false)
        // Trial mapping gives the real source box; reflect it in the editable source control once.
        if (meta.alignment.mode === 'trial' && meta.alignment.applied && sourceBase) {
          const mapped = clampRect(meta.effective_source)
          if (
            Math.abs(mapped.x - sourceBase.x) > 1e-4 ||
            Math.abs(mapped.y - sourceBase.y) > 1e-4 ||
            Math.abs(mapped.w - sourceBase.w) > 1e-4 ||
            Math.abs(mapped.h - sourceBase.h) > 1e-4
          ) {
            setSourceBase(mapped)
            setScalePct(100)
            setNudgeX(0)
            setNudgeY(0)
          }
        }
      } catch (e) {
        if (createdId) cancelServerPreview(createdId)
        if (!mounted.current || seq !== sequence.current) return
        setError(errorText(e))
      } finally {
        if (mounted.current && seq === sequence.current) setLoading(false)
      }
    }, 260)
    return () => window.clearTimeout(timer)
  }, [previewKey])

  function selectZone(zone: Zone) {
    if (applyingRef.current) return
    const rect = toRect(zone)
    const hint = hintForZone(zone.id)
    manualSourceEdit.current = false
    if (hint) {
      setRefId(hint.referenceAssetId)
      setSourceBase({ ...hint.source })
      setAlign('manual')
      appliedHintKey.current = hintKey(hint)
    } else {
      setSourceBase(defaultSourceRect(rect))
      setAlign('auto')
      appliedHintKey.current = undefined
    }
    setSelectedZoneId(zone.id)
    setTargetRect(rect)
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setFeather(0)
    setApplyError('')
    setError('')
    setNotice('')
    setDrawingTarget(undefined)
    setDrawingSource(undefined)
  }

  function resetSource() {
    if (!targetRect) return
    manualSourceEdit.current = true
    appliedHintKey.current = undefined
    setSourceBase(defaultSourceRect(targetRect))
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setAlign('auto')
    setFeather(0)
    setApplyError('')
    setNotice('')
    setDrawingSource(undefined)
  }

  function chooseReference(id: string) {
    if (applyingRef.current) return
    manualSourceEdit.current = true
    appliedHintKey.current = undefined
    setRefId(id)
    if (targetRect) setSourceBase(defaultSourceRect(targetRect))
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setAlign('auto')
    setApplyError('')
    setError('')
    setNotice('')
  }

  async function uploadReference(file: File) {
    if (!s.id || applyingRef.current || uploading) return
    setUploading(true)
    setError('')
    setApplyError('')
    try {
      if (!persistable) throw Error('当前图片不能保存项目素材')
      await validateImage(file)
      const asset = await api.upload(s.id, file)
      await s.refresh()
      chooseReference(asset.id)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setUploading(false)
    }
  }

  function viewPoint(ev: PE) {
    const el = zoomRef.current ?? viewRef.current
    if (!el) return { x: 0.5, y: 0.5 }
    const r = el.getBoundingClientRect()
    return {
      x: bound(r.width ? (ev.clientX - r.left) / r.width : 0.5),
      y: bound(r.height ? (ev.clientY - r.top) / r.height : 0.5),
    }
  }
  function viewportPoint(ev: PE) {
    const el = viewRef.current
    if (!el) return { x: 0.5, y: 0.5 }
    const r = el.getBoundingClientRect()
    return {
      x: bound(r.width ? (ev.clientX - r.left) / r.width : 0.5),
      y: bound(r.height ? (ev.clientY - r.top) / r.height : 0.5),
    }
  }
  function refPoint(ev: PE) {
    const el = refBoxRef.current
    if (!el) return { x: 0.5, y: 0.5 }
    const r = el.getBoundingClientRect()
    return {
      x: bound(r.width ? (ev.clientX - r.left) / r.width : 0.5),
      y: bound(r.height ? (ev.clientY - r.top) / r.height : 0.5),
    }
  }
  function cancelDrag() {
    const d = drag.current
    if (d?.kind === 'source-move') {
      setSourceBase(d.base)
      setAlign(d.align)
      setScalePct(d.scalePct)
      setNudgeX(d.nudgeX)
      setNudgeY(d.nudgeY)
    }
    drag.current = null
    tempTarget.current = undefined
    tempSource.current = undefined
    setDrawingTarget(undefined)
    setDrawingSource(undefined)
  }
  function onViewDown(ev: PE) {
    if (!persistable || applyingRef.current || ev.button !== 0) return
    if (!targetImage?.url) return
    const p = viewPoint(ev)
    drag.current = { kind: 'target-draw', pointerId: ev.pointerId, start: p }
    tempTarget.current = { x: p.x, y: p.y, w: 0, h: 0 }
    setDrawingTarget(tempTarget.current)
    ev.currentTarget.setPointerCapture?.(ev.pointerId)
    ev.preventDefault()
  }
  function onViewMove(ev: PE) {
    const d = drag.current
    if (!d || d.pointerId !== ev.pointerId || d.kind !== 'target-draw') return
    const p = viewPoint(ev)
    tempTarget.current = normalizeRect(d.start, p)
    setDrawingTarget(tempTarget.current)
  }
  function onViewUp(ev: PE) {
    const d = drag.current
    if (!d || d.pointerId !== ev.pointerId || d.kind !== 'target-draw') return
    const rect = tempTarget.current
    drag.current = null
    tempTarget.current = undefined
    setDrawingTarget(undefined)
    if (!rect) return
    if (!regionPixelValid(rect, targetDims.width, targetDims.height)) {
      setError('框选区域过小或为空，请拖出更大的修复区域。')
      return
    }
    setSelectedZoneId(undefined)
    setTargetRect(rect)
    setSourceBase(defaultSourceRect(rect))
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setAlign('auto')
    setFeather(0)
    setError('')
    setApplyError('')
    setNotice('')
  }
  function onRefDown(ev: PE) {
    if (!persistable || applyingRef.current || ev.button !== 0 || !targetRect || !sourceBase)
      return
    if (!referenceAvailable || !referenceImage?.url) return
    manualSourceEdit.current = true
    appliedHintKey.current = undefined
    const p = refPoint(ev)
    const current = sourceRect
    if (current && inside(current, p)) {
      manualSourceEdit.current = true
      appliedHintKey.current = undefined
      drag.current = {
        kind: 'source-move',
        pointerId: ev.pointerId,
        start: p,
        origin: sourceBase,
        base: sourceBase,
        align,
        scalePct,
        nudgeX,
        nudgeY,
      }
    } else {
      drag.current = { kind: 'source-draw', pointerId: ev.pointerId, start: p }
      tempSource.current = { x: p.x, y: p.y, w: 0, h: 0 }
      setDrawingSource(tempSource.current)
      setAlign('manual')
    }
    ev.currentTarget.setPointerCapture?.(ev.pointerId)
    ev.preventDefault()
  }
  function onRefMove(ev: PE) {
    const d = drag.current
    if (!d || d.pointerId !== ev.pointerId || d.kind === 'target-draw') return
    const p = refPoint(ev)
    if (d.kind === 'source-move') {
      setSourceBase(moveRect(d.origin, p.x - d.start.x, p.y - d.start.y))
      setScalePct(100)
      setNudgeX(0)
      setNudgeY(0)
      setAlign('manual')
    } else {
      tempSource.current = normalizeRect(d.start, p)
      setDrawingSource(tempSource.current)
    }
  }
  function onRefUp(ev: PE) {
    const d = drag.current
    if (!d || d.pointerId !== ev.pointerId || d.kind === 'target-draw') return
    drag.current = null
    if (d.kind === 'source-move') return
    const rect = tempSource.current
    tempSource.current = undefined
    setDrawingSource(undefined)
    if (!rect || !referenceAsset) return
    if (!regionPixelValid(rect, refDims.width, refDims.height)) {
      setError('来源区域过小或为空，请拖出更大的参考区域。')
      return
    }
    setSourceBase(clampRect(rect))
    setScalePct(100)
    setNudgeX(0)
    setNudgeY(0)
    setAlign('manual')
    setError('')
    setNotice('')
  }
  function onDragCancel(ev: PE) {
    const d = drag.current
    if (d && d.pointerId === ev.pointerId) cancelDrag()
  }
  function onDividerDown(ev: PE) {
    if (!preview || applyingRef.current || ev.button !== 0) return
    ev.preventDefault()
    ev.stopPropagation()
    splitDrag.current = { pointerId: ev.pointerId, origin: split, current: split }
    ev.currentTarget.setPointerCapture?.(ev.pointerId)
    setHoldBefore(false)
  }
  function onDividerMove(ev: PE) {
    const d = splitDrag.current
    if (!d || d.pointerId !== ev.pointerId) return
    ev.preventDefault()
    ev.stopPropagation()
    const next = Math.min(100, Math.max(0, Math.round(viewportPoint(ev).x * 100)))
    d.current = next
    setSplit(next)
  }
  function onDividerUp(ev: PE) {
    const d = splitDrag.current
    if (!d || d.pointerId !== ev.pointerId) return
    ev.preventDefault()
    ev.stopPropagation()
    splitDrag.current = null
  }
  function onDividerCancel(ev: PE) {
    const d = splitDrag.current
    if (!d || d.pointerId !== ev.pointerId) return
    setSplit(d.origin)
    splitDrag.current = null
  }

  async function apply() {
    if (!preview || applyingRef.current || !targetRect || !persistable || canvasDisabled) return
    applyingRef.current = true
    setApplying(true)
    setApplyError('')
    setNotice('')
    try {
      // If a previous response was lost but the preview/params have since changed, recover its history first.
      if (pendingApply) {
        const samePending =
          pendingApply.project_id === s.id &&
          pendingApply.preview_id === preview.meta.preview_id &&
          pendingApply.params_hash === preview.meta.params_hash
        if (!samePending) {
          try {
            const list = await api.repairs(s.id)
            const found = list.find((r) => r.request_id === pendingApply.request_id)
            if (found) {
              const oldRect = pendingApply.targetRect
              setPendingApply(undefined)
              activePreviewId.current = undefined
              clearPreviewState()
              await onApplied(found, oldRect)
              return
            }
            if (!mounted.current) return
            setPendingApply(undefined)
          } catch (e) {
            if (!mounted.current) return
            setApplyError(
              '上一份修复请求的结果尚未确认，请恢复连接后重试；不会重复提交。' + errorText(e),
            )
            return
          }
        }
      }
      // Flush local canvas edits first so the backend can compare a current revision transactionally.
      if (writer?.pending || writer?.status === '保存中' || writer?.status === '草稿已恢复')
        await writer?.flush()
      if (!mounted.current) return
      const freshStatus = writer?.status ?? s.status
      if (writer?.pending || freshStatus === '版本冲突' || freshStatus === '未保存') {
        if (freshStatus === '版本冲突') setCanvasStale(true)
        setApplyError(
          freshStatus === '版本冲突'
            ? '画布版本冲突：另一个窗口已保存新内容。请先处理画布冲突或重新打开项目，再应用修复。'
            : '画布尚未保存成功，请先检查本机连接或磁盘并重试保存，再应用修复。',
        )
        return
      }
      const canvasRevision =
        typeof writer?.revisionNumber === 'number' ? writer.revisionNumber : 0
      const reuse =
        pendingApply &&
        pendingApply.project_id === s.id &&
        pendingApply.preview_id === preview.meta.preview_id &&
        pendingApply.params_hash === preview.meta.params_hash
          ? pendingApply
          : undefined
      const body = reuse
        ? {
            preview_id: reuse.preview_id,
            request_id: reuse.request_id,
            params_hash: reuse.params_hash,
            canvas_revision: canvasRevision,
          }
        : {
            preview_id: preview.meta.preview_id,
            request_id: newRequestId(),
            params_hash: preview.meta.params_hash,
            canvas_revision: canvasRevision,
          }
      setPendingApply({
        project_id: s.id,
        request_id: body.request_id,
        preview_id: body.preview_id,
        params_hash: body.params_hash,
        targetRect,
      })
      try {
        const result = await api.repairApply(s.id, body)
        if (!mounted.current) return
        activePreviewId.current = undefined
        setPendingApply(undefined)
        clearPreviewState()
        await onApplied(result, targetRect)
      } catch (e) {
        if (!mounted.current) return
        const uncertain =
          !(e instanceof StudioError) || e.code === 'OFFLINE' || !e.status || e.status >= 500
        if (uncertain) {
          try {
            const list = await api.repairs(s.id)
            const found = list.find((r) => r.request_id === body.request_id)
            if (found) {
              activePreviewId.current = undefined
              setPendingApply(undefined)
              clearPreviewState()
              await onApplied(found, targetRect)
              return
            }
          } catch {
            // Keep the pending request for an idempotent retry.
          }
          if (!mounted.current) return
          setApplyError(errorText(e))
          return
        }
        setPendingApply(undefined)
        const code = e.code
        if (code === 'REVISION_CONFLICT') {
          setCanvasStale(true)
          setApplyError(
            '画布已被其他窗口修改，本次修复没有生成版本。请先处理画布冲突或重新打开项目，再重新预览并应用修复。',
          )
          return
        }
        if (code === 'PREVIEW_EXPIRED' || code === 'PREVIEW_NOT_FOUND' || code === 'PREVIEW_INVALID') {
          activePreviewId.current = undefined
          clearPreviewState()
          setNotice('修复预览已过期或失效，正在重新生成预览；请确认后再次点击「应用修复」。')
          setReloadTick((n) => n + 1)
          return
        }
        setApplyError(errorText(e))
      }
    } finally {
      applyingRef.current = false
      if (mounted.current) setApplying(false)
    }
  }

  function cancelRepair() {
    if (applyingRef.current) return
    sequence.current++
    const id = activePreviewId.current
    activePreviewId.current = undefined
    if (id) cancelServerPreview(id)
    clearPreviewState()
    onClose()
  }

  const escape = useEffectEvent(() => {
    if (splitDrag.current) {
      setSplit(splitDrag.current.origin)
      splitDrag.current = null
      return
    }
    if (drag.current) {
      cancelDrag()
      return
    }
    if (!applyingRef.current) cancelRepair()
  })
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.isComposing) return
      if (
        ev.target instanceof HTMLInputElement ||
        ev.target instanceof HTMLTextAreaElement ||
        ev.target instanceof HTMLSelectElement
      )
        return
      ev.preventDefault()
      ev.stopPropagation()
      escape()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const holdBeforeSafe = () => {
    if (applyingRef.current) return
    setHoldBefore(true)
  }
  const releaseBefore = () => setHoldBefore(false)
  const targetPixels = targetRect
    ? regionPixels(targetRect, targetDims.width, targetDims.height)
    : { width: 0, height: 0 }
  const zoomAmount =
    zoomFocus && targetRect
      ? Math.max(
          1,
          Math.min(
            6,
            Math.min(0.82 / Math.max(targetRect.w, 0.01), 0.82 / Math.max(targetRect.h, 0.01)),
          ),
        )
      : 1
  const originX = targetRect ? targetRect.x + targetRect.w / 2 : 0.5
  const originY = targetRect ? targetRect.y + targetRect.h / 2 : 0.5
  const zoomOrigin = {
    transformOrigin: '0 0',
    transform:
      zoomAmount > 1
        ? 'translate(' +
          (0.5 - zoomAmount * originX) * 100 +
          '%, ' +
          (0.5 - zoomAmount * originY) * 100 +
          '%) scale(' +
          zoomAmount +
          ')'
        : undefined,
  }
  function viewRect(rect: RepairRect): RepairRect {
    if (zoomAmount <= 1) return rect
    return {
      x: 0.5 + (rect.x - originX) * zoomAmount,
      y: 0.5 + (rect.y - originY) * zoomAmount,
      w: rect.w * zoomAmount,
      h: rect.h * zoomAmount,
    }
  }
  const aspect =
    targetDims.width && targetDims.height ? targetDims.width + ' / ' + targetDims.height : '1 / 1'
  const refAspect =
    referenceAvailable && refDims.width && refDims.height
      ? refDims.width + ' / ' + refDims.height
      : '1 / 1'
  const showingPreview = !!preview && !holdBefore && split > 0
  // split is a percentage of the currently visible viewport; convert to image coordinates for clip-path.
  const splitImage = zoomAmount > 1 ? originX + (split / 100 - 0.5) / zoomAmount : split / 100
  const previewRightInset = Math.min(100, Math.max(0, (1 - splitImage) * 100))
  const previewClip = holdBefore
    ? 'inset(0 0 0 100%)'
    : split >= 100
      ? 'inset(0 0% 0 0)'
      : split <= 0
        ? 'inset(0 100% 0 0)'
        : 'inset(0 ' + previewRightInset + '% 0 0)'
  const targetView = targetRect ? viewRect(targetRect) : undefined
  const drawingView = drawingTarget ? viewRect(drawingTarget) : undefined
  const alignmentNote = preview?.meta.notes.find(isAlignmentNote)
  const otherNotes = preview?.meta.notes.filter((note) => !isAlignmentNote(note)) ?? []
  const alignmentText =
    align === 'manual'
      ? '已使用手动来源框，不再自动对齐。'
      : preview
        ? alignmentNote ??
          (preview.meta.alignment.mode === 'trial'
            ? '已按试拍几何把目标区域映射到原始商品图。'
            : preview.meta.alignment.mode === 'unmapped'
              ? '无法自动换算来源位置，请在参考图上手动框选来源区域。'
              : '原位一致，保持当前来源位置；如仍有错位，可拖动或微调来源框。')
        : '默认原位取样，并尝试自动对齐。'

  return (
    <section
      className="repair-grid"
      aria-label="用原图修复"
      aria-busy={applying}
      data-pane={mobilePane}
    >
      <div className="repair-mobile-tabs" role="tablist" aria-label="修复工作区面板">
        {(
          [
            ['reference', '参考图'],
            ['target', '成图'],
            ['options', '操作'],
          ] as const
        ).map(([key, label]) => (
          <button
            type="button"
            key={key}
            role="tab"
            aria-selected={mobilePane === key}
            className={mobilePane === key ? 'on' : ''}
            onClick={() => setMobilePane(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="repair-panel repair-reference glass">
        <div className="repair-head">
          <h3>参考原图</h3>
          <span className="repair-badge">原图</span>
        </div>
        <label className="repair-select">
          <span>参考素材</span>
          <select
            aria-label="参考原图"
            value={referenceAvailable ? refId : ''}
            disabled={!persistable || applying || uploading}
            onChange={(ev) => chooseReference(ev.target.value)}
          >
            <option value="">未选择参考原图</option>
            {refOptions.map((asset) => {
              const decoded =
                assetDims[asset.id] ??
                (asset.id === refId && referenceImage?.size ? referenceImage.size : undefined)
              const width = decoded?.width ?? asset.width
              const height = decoded?.height ?? asset.height
              return (
                <option key={asset.id} value={asset.id}>
                  {asset.original_filename} · {width}×{height}
                </option>
              )
            })}
          </select>
        </label>
        <div className="row repair-ref-actions">
          <button
            type="button"
            className="btn bevel compact"
            disabled={!persistable || applying || uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={14} />
            {uploading ? '正在导入…' : '导入参考图'}
          </button>
          <input
            hidden
            ref={fileInput}
            type="file"
            aria-label="导入参考图文件"
            accept="image/png,image/jpeg,image/webp"
            onChange={(ev) => {
              const file = ev.target.files?.[0]
              ev.target.value = ''
              if (file) void uploadReference(file)
            }}
          />
          <small className="truncate">
            {traced.assetId === refId && traced.via ? '已追溯：' + traced.via : '选择或导入'}
          </small>
        </div>
        {traced.reason && (
          <p className="repair-note" role="status">
            {traced.reason}
          </p>
        )}
        <div
          className="repair-ref-view"
          ref={refBoxRef}
          style={{ aspectRatio: refAspect }}
          onPointerDown={onRefDown}
          onPointerMove={onRefMove}
          onPointerUp={onRefUp}
          onPointerCancel={onDragCancel}
          onLostPointerCapture={onDragCancel}
        >
          {referenceImage?.url ? (
            <img
              className="repair-layer"
              src={referenceImage.url}
              alt="参考原图预览"
              draggable={false}
              onLoad={(ev) => {
                const { naturalWidth: w, naturalHeight: h } = ev.currentTarget
                if (w && h)
                  setRefNatural((prev) =>
                    prev && prev.width === w && prev.height === h ? prev : { width: w, height: h },
                  )
              }}
            />
          ) : (
            <div className="repair-placeholder">
              {referenceImage?.error || (referenceAvailable ? '正在载入参考原图…' : '尚未选择参考原图')}
            </div>
          )}
          {sourceRect && referenceAvailable && (
            <div className="repair-box source" style={styleOf(sourceRect)} />
          )}
          {sourceRect && referenceAvailable && (
            <span className="repair-box-label" style={labelStyle(sourceRect)}>
              来源取样
            </span>
          )}
          {drawingSource && (
            <div className="repair-box source drawing" style={styleOf(drawingSource)} />
          )}
          {preview?.meta.alignment.applied &&
            preview.meta.alignment.mode !== 'trial' &&
            preview.meta.effective_source && (
              <div
                className="repair-box source effective"
                style={styleOf(preview.meta.effective_source)}
                aria-hidden="true"
              />
            )}
        </div>
        <p className="repair-hint">在参考图上拖动重框来源，拖动框内可移动。</p>
        <div className="repair-sliders">
          <label>
            <span>来源缩放</span>
            <input
              type="range"
              aria-label="来源缩放"
              min={50}
              max={200}
              step={1}
              value={scalePct}
              style={rangeStyle(scalePct, 50, 200)}
              disabled={!targetRect || !referenceAvailable || applying || uploading}
              onChange={(ev) => {
                manualSourceEdit.current = true
                appliedHintKey.current = undefined
                setScalePct(+ev.target.value)
                setAlign('manual')
              }}
            />
            <output>{scalePct}%</output>
          </label>
          <label>
            <span>水平微调</span>
            <input
              type="range"
              aria-label="来源水平微调"
              min={-10}
              max={10}
              step={0.5}
              value={nudgeX}
              style={rangeStyle(nudgeX, -10, 10)}
              disabled={!targetRect || !referenceAvailable || applying || uploading}
              onChange={(ev) => {
                manualSourceEdit.current = true
                appliedHintKey.current = undefined
                setNudgeX(+ev.target.value)
                setAlign('manual')
              }}
            />
            <output>
              {nudgeX > 0 ? '+' : ''}
              {nudgeX}%
            </output>
          </label>
          <label>
            <span>垂直微调</span>
            <input
              type="range"
              aria-label="来源垂直微调"
              min={-10}
              max={10}
              step={0.5}
              value={nudgeY}
              style={rangeStyle(nudgeY, -10, 10)}
              disabled={!targetRect || !referenceAvailable || applying || uploading}
              onChange={(ev) => {
                manualSourceEdit.current = true
                appliedHintKey.current = undefined
                setNudgeY(+ev.target.value)
                setAlign('manual')
              }}
            />
            <output>
              {nudgeY > 0 ? '+' : ''}
              {nudgeY}%
            </output>
          </label>
        </div>
      </div>

      <div className="repair-panel repair-target-panel">
        <div className="repair-head">
          <h3>{holdBefore ? '修复前（待修成图）' : '待修成图与修复预览'}</h3>
          <span className="repair-badge blue">本机</span>
        </div>
        <div
          className="repair-viewport"
          ref={viewRef}
          style={
            {
              aspectRatio: aspect,
              '--ar': targetDims.width && targetDims.height ? targetDims.width / targetDims.height : 1,
            } as CSSProperties
          }
          onPointerDown={onViewDown}
          onPointerMove={onViewMove}
          onPointerUp={onViewUp}
          onPointerCancel={onDragCancel}
          onLostPointerCapture={onDragCancel}
        >
          <div className="repair-zoom" ref={zoomRef} style={zoomOrigin}>
            {targetImage?.url ? (
              <img
                className="repair-layer target"
                src={targetImage.url}
                alt="待修成图"
                draggable={false}
                onLoad={(ev) => {
                  const { naturalWidth: w, naturalHeight: h } = ev.currentTarget
                  if (w && h)
                    setTargetNatural((prev) =>
                      prev && prev.width === w && prev.height === h
                        ? prev
                        : { width: w, height: h },
                    )
                }}
              />
            ) : (
              <div className="repair-placeholder">
                {targetImage?.error || (persistable ? '正在载入成图…' : '当前图片无法作为待修成图')}
              </div>
            )}
            {preview && targetImage?.url && (
              <img
                className="repair-layer preview"
                src={preview.url}
                alt="修复预览"
                draggable={false}
                style={{
                  clipPath: previewClip,
                }}
              />
            )}
          </div>
          {targetView && <div className="repair-box target" style={styleOf(targetView)} />}
          {targetView && (
            <span className="repair-box-label" style={labelStyle(targetView)}>
              修复目标
            </span>
          )}
          {drawingView && (
            <div className="repair-box target drawing" style={styleOf(drawingView)} />
          )}
          {preview && !holdBefore && split > 0 && split < 100 && (
            <div
              className="repair-divider"
              style={{ left: split + '%' }}
              role="separator"
              aria-label="对比分割线"
              aria-orientation="vertical"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={split}
              tabIndex={0}
              onPointerDown={onDividerDown}
              onPointerMove={onDividerMove}
              onPointerUp={onDividerUp}
              onPointerCancel={onDividerCancel}
              onLostPointerCapture={onDividerCancel}
              onKeyDown={(ev) => {
                if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
                  ev.preventDefault()
                  ev.stopPropagation()
                  const delta = ev.key === 'ArrowLeft' ? -2 : 2
                  setSplit((value) => Math.min(100, Math.max(0, value + delta)))
                } else if (ev.key === 'Home' || ev.key === 'End') {
                  ev.preventDefault()
                  ev.stopPropagation()
                  setSplit(ev.key === 'Home' ? 0 : 100)
                }
              }}
            >
              <i>‹ ›</i>
            </div>
          )}
          <span className="repair-tag left">
            {showingPreview ? '修复预览' : '待修成图（修复前）'}
          </span>
          {preview && !holdBefore && split > 0 && split < 100 && (
            <span className="repair-tag right">修复前</span>
          )}
          {(loading || uploading) && (
            <div className="repair-busy" role="status">
              <LoaderCircle size={17} className="spin" />
              {uploading ? '正在导入参考图…' : '正在生成修复预览…'}
            </div>
          )}
        </div>
        <div className="repair-compare row">
          <label className="repair-split">
            <span>对比分割线</span>
            <input
              type="range"
              aria-label="修复前后对比分割线"
              min={0}
              max={100}
              value={split}
              style={rangeStyle(split, 0, 100)}
              disabled={!preview || applying}
              onChange={(ev) => setSplit(+ev.target.value)}
            />
          </label>
          <button
            type="button"
            className={'btn bevel compact' + (!holdBefore && split < 100 ? ' on' : '')}
            aria-label="对比修复前后"
            aria-pressed={!holdBefore && split < 100}
            disabled={!preview || applying}
            onClick={() => setSplit((value) => (value < 100 ? 100 : 50))}
          >
            对比
          </button>
          <button
            type="button"
            className="btn bevel compact"
            aria-label="按住看修改前"
            disabled={!preview || applying}
            onPointerDown={(ev) => {
              ev.currentTarget.setPointerCapture?.(ev.pointerId)
              holdBeforeSafe()
            }}
            onPointerUp={releaseBefore}
            onPointerLeave={releaseBefore}
            onPointerCancel={releaseBefore}
            onLostPointerCapture={releaseBefore}
            onKeyDown={(ev) => {
              if (ev.key === ' ' || ev.key === 'Enter') {
                ev.preventDefault()
                holdBeforeSafe()
              }
            }}
            onKeyUp={(ev) => {
              if (ev.key === ' ' || ev.key === 'Enter') releaseBefore()
            }}
            onBlur={releaseBefore}
          >
            <Eye size={14} /> 按住看修改前
          </button>
          <button
            type="button"
            className="btn bevel compact"
            aria-label={zoomFocus ? '显示全图' : '放大修复区'}
            aria-pressed={zoomFocus}
            disabled={!targetRect || applying || uploading}
            onClick={() => setZoomFocus((v) => !v)}
          >
            {zoomFocus ? '显示全图' : '放大修复区'}
          </button>
          <button
            type="button"
            className="btn bevel compact"
            aria-label="重新生成预览"
            disabled={!!localProblem || loading || applying || uploading}
            onClick={() => setReloadTick((n) => n + 1)}
          >
            <RefreshCw size={14} /> 刷新预览
          </button>
        </div>
      </div>

      <aside className="repair-panel repair-options glass" aria-label="修复操作" aria-busy={applying}>
        <div className="repair-title">
          <h3>
            <Wand2 size={18} /> 用原图修复
          </h3>
          <small>不调用模型</small>
        </div>
        {(canvasBlockedReason || applyError) && (
          <div className="repair-canvas-alert" role="alert">
            <p>{canvasBlockedReason || applyError}</p>
            {canvasBlockedReason && (canvasStale || writerStatus === '版本冲突') && onResolveCanvasConflict && (
              <button
                type="button"
                className="btn bevel compact"
                disabled={applying}
                onClick={onResolveCanvasConflict}
              >
                处理画布冲突
              </button>
            )}
            {canvasBlockedReason && !canvasStale && writerStatus === '未保存' && writer && (
              <button
                type="button"
                className="btn bevel compact"
                disabled={applying}
                onClick={() => void writer.flush()}
              >
                重试保存画布
              </button>
            )}
          </div>
        )}
        {!persistable ? (
          <div className="repair-demo" role="status">
            <ShieldCheck size={20} />
            <p>
              {s.id
                ? '当前图片没有可保存的成图或素材，暂时不能应用修复。请先在项目中导入成图或选择已有版本。'
                : '当前是内置示例画布，无法保存修复结果。请从首页「商品图还原」载入本机示例，或导入自己的成图与参考原图。'}
            </p>
            {onOpenStandalone && (
              <button type="button" className="btn bevel" onClick={onOpenStandalone}>
                <ImageUp size={15} /> 打开商品图还原
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="repair-options-scroll">
              <div className="repair-summary">
                <div>
                  <span>待修成图</span>
                  <b className="truncate">{target.name}</b>
                </div>
                <div>
                  <span>参考原图</span>
                  <b className="truncate">{referenceAsset?.original_filename || '未选择'}</b>
                </div>
              </div>
              <section>
                <h4>修复区域</h4>
                {zones.length > 0 ? (
                  <div className="repair-zones" role="group" aria-label="已有核对区域">
                    {zones.slice(0, MAX_ZONES).map((zone, i) => (
                      <button
                        type="button"
                        key={zone.id}
                        className={'btn bevel compact' + (selectedZoneId === zone.id ? ' on' : '')}
                        aria-pressed={selectedZoneId === zone.id}
                        disabled={applying || uploading}
                        onClick={() => selectZone(zone)}
                      >
                        {String(i + 1).padStart(2, '0')} {zone.name} ·{' '}
                        {zone.checked ? '已核对' : '待核对'}
                      </button>
                    ))}
                  </div>
                ) : null}
                {targetRect ? (
                  <div className="row repair-target-row">
                    <small>
                      目标区域 {targetPixels.width}×{targetPixels.height} 像素
                    </small>
                    <button
                      type="button"
                      className="btn bevel compact"
                      disabled={applying || uploading}
                      onClick={() => {
                        setTargetRect(undefined)
                        setSelectedZoneId(undefined)
                        setSourceBase(undefined)
                        setDrawingTarget(undefined)
                        setError('')
                        setApplyError('')
                        setNotice('')
                      }}
                    >
                      清除目标
                    </button>
                  </div>
                ) : null}
              </section>
              <section>
                <h4>对齐与边缘</h4>
                <label className="repair-check">
                  <input
                    type="checkbox"
                    aria-label="尝试自动局部对齐"
                    checked={align === 'auto'}
                    disabled={applying || uploading}
                    onChange={(ev) => setAlign(ev.target.checked ? 'auto' : 'manual')}
                  />
                  尝试自动局部对齐
                </label>
                <p className="repair-hint" role="status">
                  {alignmentText}
                </p>
                <label className="repair-slider">
                  <span>边缘柔化</span>
                  <input
                    type="range"
                    aria-label="边缘柔化"
                    min={0}
                    max={MAX_REPAIR_FEATHER}
                    step={1}
                    value={feather}
                    style={rangeStyle(feather, 0, MAX_REPAIR_FEATHER)}
                    disabled={applying || uploading}
                    onChange={(ev) => setFeather(+ev.target.value)}
                  />
                  <output>{feather} px</output>
                </label>
                <button
                  type="button"
                  className="btn bevel"
                  disabled={!targetRect || applying || uploading}
                  onClick={resetSource}
                >
                  <RotateCcw size={15} /> 重置来源与边缘
                </button>
              </section>
              {error && (
                <p className="repair-error" role="alert">
                  {error}
                </p>
              )}
              {!error && localProblem && (
                <p className="repair-note" role="status">
                  {localProblem}
                </p>
              )}
              {notice && (
                <p className="repair-note" role="status">
                  {notice}
                </p>
              )}
              {preview && !error && !applyError && !canvasBlockedReason && (
                <p className="repair-ok" role="status">
                  预览已就绪，点击「应用修复」生成新版本。
                </p>
              )}
              {otherNotes.length > 0 && (
                <ul className="repair-notes" aria-label="处理说明">
                  {otherNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
              <p className="repair-hint">
                应用后生成可回退版本，原图与旧成图保留；只重置受影响区域的核对状态。
              </p>
              {preview && (
                <span className="visually-hidden" aria-live="polite">
                  修复预览已更新
                </span>
              )}
            </div>
            <div className="repair-actions">
              <button
                type="button"
                className="btn primary"
                disabled={
                  !preview || loading || applying || uploading || !!localProblem || canvasDisabled
                }
                onClick={() => void apply()}
              >
                {applying ? (
                  <>
                    <LoaderCircle className="spin" size={16} /> 正在应用修复…
                  </>
                ) : pendingApply && applyError ? (
                  '重试应用修复'
                ) : (
                  '应用修复'
                )}
              </button>
              <button type="button" className="btn bevel" disabled={applying} onClick={cancelRepair}>
                取消
              </button>
            </div>
          </>
        )}
      </aside>
    </section>
  )
}
