import { useEffect, useMemo, useRef, useState } from 'react'
import { fromAsset, type Picture } from './document'
import { blank, defaultBoard, type Edition } from './recipe'
import { originalId, type Studio } from './studio'
import { api, type Channel, type TrialGeometry } from './api'
import {
  drawBoard,
  stage,
  applyTone,
  editMasks,
  loadPixels,
  maskStart,
  merge,
  surface,
  ctx,
  png,
  sourceHasAlpha,
  type Styling,
} from './render'
import { mappedTrialMask, mappedTrialOriginal, trialGeometryTrusted } from './trialRender'

export function useImage(pic: Picture | undefined) {
  const [state, set] = useState<{ key: string; image?: HTMLCanvasElement; error?: string }>()
  const key = pic ? [pic.url, pic.side, pic.filter].join('|') : ''
  useEffect(() => {
    if (!pic) return
    let active = true
    loadPixels(pic)
      .then((image) => {
        if (active) set({ key, image })
      })
      .catch(() => {
        if (active) set({ key, error: '无法载入 ' + pic.name })
      })
    return () => {
      active = false
    }
  }, [key])
  return state?.key === key ? state : undefined
}
export function useArtwork(s: Studio, pic?: Picture, override?: Edition) {
  const doc = s.doc
  const recipe = override || (pic && doc.editions[pic.id]) || blank
  const assets = s.data?.assets.map(fromAsset) ?? []
  const candidates = [...s.history, ...assets].filter((p) => p.id !== pic?.id)
  const reference = candidates.find((p) => p.id === recipe.candidate)
  const assetId =
    pic?.asset?.id ||
    pic?.version?.meta?.source_asset_id ||
    pic?.version?.meta?.repair?.reference_asset_id ||
    (pic?.version ? originalId(s.tasks, pic.id) : undefined)
  const source = assets.find((a) => a.id === assetId)
  const localComposition = pic?.version?.kind === 'trial' || pic?.version?.meta?.mock
  const mock = !!pic?.version?.meta?.mock
  const layer = !localComposition
    ? s.data?.layers.find(
        (l) =>
          l.mask_url &&
          l.asset_id === assetId &&
          (recipe.baseMask === 'auto' || recipe.baseMask === l.id),
      )
    : undefined
  const primary = useImage(pic),
    replacement = useImage(reference)
  const restore = !!(
    recipe.restore ||
    (recipe.protect &&
      pic?.version &&
      (layer || recipe.zones.length || recipe.strokes.some((t) => t.tool === 'keep')) &&
      recipe.autoOriginal)
  )
  // 试拍成图是不透明合成画面：若原始素材是透明 PNG，只有把原始 alpha 按试拍
  // 几何映射回成片画布才能得到可靠主体蒙版；保留图层蒙版/空白蒙版等明确自定义选择。
  const opaqueSource =
    /^image\/jpe?g$/i.test(source?.asset?.media_type ?? '') ||
    /\.jpe?g$/i.test(source?.name ?? '')
  const localVersion =
    pic?.version?.kind === 'trial' || pic?.version?.kind === 'repair'
  const wantsGeometry =
    (restore && recipe.baseMask !== 'empty') || (recipe.baseMask === 'auto' && !layer)
  const geometryCandidate =
    !s.demo &&
    !!s.id &&
    localVersion &&
    !pic.side &&
    !!source &&
    !opaqueSource &&
    wantsGeometry
  const original = useImage(
    (restore && pic?.version) || geometryCandidate ? source : undefined,
  )
  const originalAlpha = useMemo(
    () => (geometryCandidate && original?.image ? sourceHasAlpha(original.image) : false),
    [geometryCandidate, original?.image],
  )
  const mappingVersionId = geometryCandidate ? pic?.version?.id ?? '' : ''
  const trialMapKey = mappingVersionId && s.id ? s.id + '|' + mappingVersionId : ''
  const [trialMap, setTrialMap] = useState<{
    key: string
    loading: boolean
    geometry?: TrialGeometry
    sourceAssetId?: string
    referenceAssetId?: string
    repairReferences?: string[]
    failed?: boolean
  }>()
  useEffect(() => {
    if (!trialMapKey || !originalAlpha) return
    let live = true
    setTrialMap({ key: trialMapKey, loading: true })
    api
      .repairSourceMapping(s.id, mappingVersionId)
      .then((data) => {
        if (!live) return
        if (data.version_id !== mappingVersionId) {
          setTrialMap({ key: trialMapKey, loading: false, failed: true })
          return
        }
        const geometry = data.trial_geometry ?? undefined
        setTrialMap({
          key: trialMapKey,
          loading: false,
          geometry,
          sourceAssetId: data.trial_source_asset_id ?? geometry?.source_asset_id ?? undefined,
          referenceAssetId: data.reference_asset_id ?? undefined,
          repairReferences: data.repairs?.map((item) => item.reference_asset_id) ?? [],
          failed: !geometry,
        })
      })
      .catch(() => {
        if (live) setTrialMap({ key: trialMapKey, loading: false, failed: true })
      })
    return () => {
      live = false
    }
  }, [trialMapKey, mappingVersionId, originalAlpha, s.id])
  const matte = useImage(
    layer?.mask_url && pic
      ? { ...pic, url: layer.mask_url, side: undefined, name: '主体蒙版' }
      : undefined,
  )
  const error =
    primary?.error ||
    replacement?.error ||
    matte?.error ||
    (restore && pic?.version ? original?.error : undefined) ||
    (recipe.candidate && !reference ? '重绘候选已失效，请重新选择' : '')
  const base = primary?.image
  const currentMap = trialMap?.key === trialMapKey ? trialMap : undefined
  const mappingPending =
    !!geometryCandidate &&
    !original?.error &&
    (!original?.image || (originalAlpha && (!currentMap || currentMap.loading)))
  const geometry = currentMap?.geometry
  const mapSourceId = currentMap?.sourceAssetId ?? geometry?.source_asset_id ?? undefined
  const versions = [
    ...(s.data?.versions ?? []),
    ...s.history.flatMap((p) => (p.version ? [p.version] : [])),
  ]
  const sourceAssociationOk =
    !currentMap?.referenceAssetId || currentMap.referenceAssetId === source?.id
  const repairReferencesOk = (currentMap?.repairReferences ?? []).every(
    (id) => !id || id === source?.id,
  )
  const geometryReliable =
    !!geometry &&
    !!source &&
    !!pic?.version &&
    sourceAssociationOk &&
    repairReferencesOk &&
    trialGeometryTrusted(pic.version, geometry, versions, source.id, mapSourceId)
  const mappedMask = useMemo(
    () =>
      !mappingPending && geometryReliable && geometry && original?.image && base
        ? mappedTrialMask(original.image, geometry, { width: base.width, height: base.height })
        : null,
    [mappingPending, geometryReliable, geometry, original?.image, base],
  )
  const mappedOriginal = useMemo(
    () =>
      restore && !mappingPending && geometryReliable && geometry && original?.image && base
        ? mappedTrialOriginal(original.image, geometry, {
            width: base.width,
            height: base.height,
          })
        : null,
    [restore, mappingPending, geometryReliable, geometry, original?.image, base],
  )
  const maskPending = !!geometryCandidate && mappingPending
  const start = useMemo(
    () => {
      if (!base || maskPending || (layer && !matte?.image)) return null
      const sourceMask =
        recipe.baseMask === 'empty'
          ? null
          : layer && matte?.image
            ? matte.image
            : recipe.baseMask === 'auto'
              ? (matte?.image ?? mappedMask)
              : null
      return maskStart(base, sourceMask, recipe.baseMask, !!pic?.side)
    },
    [base, maskPending, layer?.id, matte?.image, mappedMask, recipe.baseMask, pic?.side],
  )
  const masks = useMemo(
    () => (start ? editMasks(start, recipe) : null),
    [
      start,
      recipe.strokes,
      recipe.feather,
      recipe.protect,
      recipe.zones,
      recipe.edge,
      recipe.contract,
    ],
  )
  const merged = useMemo(
    () =>
      base &&
      masks &&
      (!reference || replacement?.image) &&
      (!restore || !source || !pic?.version || original?.image)
        ? merge(
            base,
            masks.subject,
            masks.patch,
            { ...recipe, restore },
            replacement?.image ?? null,
            mappedOriginal ?? original?.image ?? null,
          )
        : null,
    [
      base,
      masks,
      replacement?.image,
      reference?.id,
      recipe.cut,
      recipe.tone,
      recipe.scene,
      recipe.ambient,
      recipe.shade,
      recipe.reflection,
      recipe.protect,
      restore,
      mappedOriginal,
      original?.image,
      recipe.strength,
      source?.id,
      pic?.version?.id,
    ],
  )
  const texts =
    s.data?.layers
      .filter((l) => l.visible && l.layer_type === 'text')
      .map((l) => l.text_content || '') ?? []
  const style: Styling = {
    protectMask: recipe.protect ? masks?.subject : undefined,
    opacity: doc.opacity / 100,
    blend: doc.blend === 'normal' ? 'source-over' : doc.blend,
    light:
      doc.previewLight && !doc.hidden.includes('light')
        ? { angle: doc.angle, power: doc.power, soft: doc.soft }
        : undefined,
    texts: recipe.showText ? texts : [],
    mock,
  }
  const maskSource: 'demo' | 'layer' | 'trial-alpha' | 'empty' | 'edge' = pic?.side
    ? 'demo'
    : recipe.baseMask === 'empty'
      ? 'empty'
      : layer && matte?.image
        ? 'layer'
        : recipe.baseMask === 'auto' && mappedMask
          ? 'trial-alpha'
          : 'edge'
  return {
    base,
    mock,
    maskSource,
    hideLight: doc.hidden.includes('light'),
    original: original?.image,
    masks,
    merged,
    candidates,
    recipe,
    style,
    layer,
    source,
    error,
    reference,
  }
}
export type Artwork = ReturnType<typeof useArtwork>
export function boardPixels(a: Artwork, b: typeof defaultBoard) {
  if (!a.merged || !a.masks) throw Error('图像正在载入')
  const { masks, recipe } = a
  const src = b.backdrop
    ? stage(a.merged, masks.subject, { ...recipe, scene: b.backdrop, protect: true }, null)
    : a.merged
  return b.tone ? applyTone(src, masks.subject, masks.patch, { ...recipe, tone: b.tone }) : src
}
export function renderArtwork(
  el: HTMLCanvasElement,
  a: Artwork,
  c: Channel,
  recipe: Edition = a.recipe,
) {
  if (!a.merged || a.error) throw Error(a.error || '图像正在载入')
  const b = recipe.boards[c.key] ?? defaultBoard
  const src = boardPixels(a, b)
  const light = b.light === undefined ? a.style.light : (b.light ?? undefined)
  drawBoard(
    el,
    src,
    c,
    b,
    { ...a.style, light: a.hideLight ? undefined : light, mock: a.mock ?? a.style.mock ?? false },
    recipe.cut,
  )
}
export function renderPNG(a: Artwork, c: Channel) {
  const el = surface(c.width, c.height)
  renderArtwork(el, a, c)
  return png(el)
}
export function Print({
  a,
  channel,
  recipe = a.recipe,
}: {
  a: Artwork
  channel: Channel
  recipe?: Edition
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const ready = a.merged && !a.error
  useEffect(() => {
    if (!ready || !ref.current) return
    renderArtwork(ref.current, a, channel, recipe)
  }, [
    a.merged,
    recipe.boards[channel.key],
    channel.key,
    ready,
    a.hideLight,
    a.mock,
    a.style.protectMask,
    JSON.stringify(a.style),
  ])
  return ready ? (
    <canvas className="print" aria-label={channel.key + ' 合成预览'} ref={ref} />
  ) : (
    <small>{a.error || '载入中…'}</small>
  )
}
export function Pixels({ source, label }: { source: HTMLCanvasElement; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const g = ctx(ref.current)
    g.clearRect(0, 0, source.width, source.height)
    g.drawImage(source, 0, 0)
  }, [source])
  return <canvas aria-label={label} ref={ref} width={source.width} height={source.height} />
}
export function ComposedArt({ s, pic }: { s: Studio; pic: Picture }) {
  const a = useArtwork(s, pic)
  return (
    <div className="art composed">
      <Print
        a={a}
        channel={s.service.channels.find((c) => c.key === s.doc.ratio) ?? s.service.channels[0]}
      />
      {s.doc.guide && <span className="guides" />}
    </div>
  )
}
