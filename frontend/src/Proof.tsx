import { useEffect, useMemo, useState, useRef, type PointerEvent as PE } from 'react'
import { Check, ChevronRight, Plus, Shield, Trash2, LockKeyhole, UnlockKeyhole, Wand2 } from 'lucide-react'
import { boardPixels, useArtwork, Pixels, useImage } from './Artwork'
import { bound, type Edition } from './recipe'
import { type Zone, uid } from './layout'
import type { Studio } from './studio'
import { Button, Range, Select } from './ui'
import { ctx } from './render'
import { RepairWorkspace } from './RepairWorkspace'
import {
  nextProofZoneId,
  proofConfirmLabel,
  repairEdition,
  repairEntriesFromVersion,
  resolveZoneSource,
  type RepairRect,
  type ZoneSource,
} from './repair'
import { fromAsset } from './document'
import { api, type Asset, type RepairResult, type SourceMapping } from './api'
import { detailPlan, secondImagePlan } from './proofGeometry'

function Detail({
  source,
  second,
  zone,
  secondZone = zone,
  mode = '并排',
  zoom = 1,
}: {
  source: HTMLCanvasElement
  second?: HTMLCanvasElement
  zone: Zone
  secondZone?: Zone
  mode?: string
  zoom?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const g = ctx(c)
    const plan = detailPlan(
      { width: source.width, height: source.height },
      zone,
      zoom,
      c.width,
      c.height,
    )
    g.clearRect(0, 0, c.width, c.height)
    g.save()
    g.drawImage(
      source,
      plan.primary.sx,
      plan.primary.sy,
      plan.primary.sw,
      plan.primary.sh,
      plan.primary.dx,
      plan.primary.dy,
      plan.primary.dw,
      plan.primary.dh,
    )
    if (mode !== '并排' && second) {
      const secondPlan = secondImagePlan(
        plan,
        { width: second.width, height: second.height },
        secondZone,
      )
      if (secondPlan) {
        if (mode === '差异') g.globalCompositeOperation = 'difference'
        else g.globalAlpha = 0.5
        g.drawImage(second, secondPlan.dx, secondPlan.dy, secondPlan.dw, secondPlan.dh)
      }
    }
    g.restore()
  }, [source, second, zone, secondZone, mode, zoom])
  return <canvas ref={ref} width={720} height={360} aria-label={zone.name} />
}

function ProofPair({
  zone,
  index,
  source,
  asset,
  defaultSource,
  result,
  mode,
  zoom,
  active,
  onSelect,
}: {
  zone: Zone
  index: number
  source: ZoneSource
  asset?: Asset
  defaultSource: HTMLCanvasElement
  result: HTMLCanvasElement
  mode: string
  zoom: number
  active: boolean
  onSelect: () => void
}) {
  const picture = asset ? fromAsset(asset) : undefined
  const mapped = useImage(picture)
  const mappedId = source.kind === 'mapped' ? source.assetId : undefined
  const mappedZone = source.kind === 'default' || source.kind === 'mapped' ? source.zone : undefined
  let sourceCanvas: HTMLCanvasElement | undefined
  let unavailable = ''
  if (source.kind === 'unavailable') unavailable = source.reason
  else if (source.kind === 'mapped') {
    if (!mappedId) unavailable = '该区域缺少可定位的原图对照，未显示可能错位的原图。'
    else if (!asset) unavailable = '该区域对应的原图素材已不存在，无法对照。'
    else if (!mapped?.image) unavailable = mapped?.error || '正在载入该区域的原图…'
    else sourceCanvas = mapped.image
  } else sourceCanvas = defaultSource
  const available = !!sourceCanvas && !!mappedZone && !unavailable
  return (
    <button
      type="button"
      className={'proof-pair ' + (active ? 'active' : '')}
      onClick={onSelect}
      title={asset ? '原图对照：' + asset.original_filename : undefined}
    >
      <b>{String(index + 1).padStart(2, '0')}</b>
      {available && mappedZone ? (
        <Detail source={sourceCanvas!} zone={mappedZone as Zone} zoom={zoom} />
      ) : (
        <div className="proof-missing" role="note">
          {unavailable || '正在定位原图对照…'}
        </div>
      )}
      {unavailable && mode !== '并排' ? (
        <div className="proof-missing" role="note">
          缺少可靠原图对照，无法{mode}
        </div>
      ) : (
        <Detail
          source={result}
          second={available ? sourceCanvas : undefined}
          zone={zone}
          secondZone={(mappedZone ?? zone) as Zone}
          mode={mode}
          zoom={zoom}
        />
      )}
    </button>
  )
}

export function Protection({ s }: { s: Studio }) {
  const d = s.design,
    e = d.edition,
    base = useImage(s.selected)?.image
  return (
    <section className="protection">
      <div className="row">
        <Shield size={16} />
        <button className="grow text-left" onClick={() => s.setPage('proof')}>
          商品保真
        </button>
        <Button
          small
          label="切换主体保护"
          icon={e.protect ? LockKeyhole : UnlockKeyhole}
          onClick={() => d.change({ protect: !e.protect })}
        >
          {e.protect ? '已锁定' : '未锁定'}
        </Button>
      </div>
      <div className="row">
        {base &&
          e.zones.slice(0, 2).map((z) => (
            <button className="tiny-crop" key={z.id} title={z.name} onClick={() => s.setPage('proof')}>
              <Detail source={base} zone={z} />
            </button>
          ))}
        {!e.zones.length && (
          <Button small icon={Plus} label="标注保护区" onClick={() => s.setPage('proof')}>
            标注保护区
          </Button>
        )}
        <div className="grow" />
        <Button label="细节核对" small onClick={() => s.setPage('proof')}>
          细节核对
          <ChevronRight size={14} />
        </Button>
      </div>
    </section>
  )
}
type Rect = Pick<Zone, 'x' | 'y' | 'w' | 'h'>
function position(r: Rect) {
  return { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }
}
export function Proof({ s }: { s: Studio }) {
  const d = s.design,
    e = d.edition
  const [temp, patch] = useState<Partial<Edition>>(() =>
    s.offer
      ? {
          candidate: s.offer.candidate,
          scene: s.offer.local ? 'original' : 'candidate',
          cut: false,
          protect: true,
        }
      : {},
  )
  const scene = s.page === 'scene'
  const draft = scene ? { ...e, ...temp } : e
  const art = useArtwork(s, s.selected, draft)
  const raw = useImage(s.selected?.version ? art.source : undefined)
  const selectedVersion = s.selected?.version
  const [sourceMap, setSourceMap] = useState<{
    id: string
    loading: boolean
    data?: SourceMapping
    error?: string
  }>({ id: '', loading: false })
  useEffect(() => {
    const versionId = selectedVersion?.id
    if (!versionId || !s.id) {
      setSourceMap({ id: '', loading: false })
      return
    }
    let live = true
    setSourceMap({ id: versionId, loading: true })
    api
      .repairSourceMapping(s.id, versionId)
      .then((data) => {
        if (live) setSourceMap({ id: versionId, loading: false, data })
      })
      .catch(() => {
        if (live) setSourceMap({ id: versionId, loading: false, error: '未能读取该版本的原图位置记录' })
      })
    return () => {
      live = false
    }
  }, [selectedVersion?.id, s.id])
  const [mode, setMode] = useState('并排')
  const [zoom, changeZoom] = useState(1)
  const [split, setSplit] = useState(31)
  const [compare, hold] = useState(false)
  const [select, choose] = useState(e.zones[0]?.id)
  const [mark, marking] = useState(!e.zones.length)
  const [repairing, setRepairing] = useState(!!s.repairAuto)
  useEffect(() => {
    if (!s.repairAuto) return
    setRepairing(true)
    s.consumeRepairAuto()
  }, [s.repairAuto])
  const [area, draw] = useState<Rect>()
  const start = useRef<{ x: number; y: number } | null>(null)
  const zones = e.zones
  const active = zones.find((z) => z.id === select) ?? zones[0]
  const main = art.base,
    original = raw?.image ?? main
  const result = useMemo(
    () =>
      art.merged && art.masks
        ? boardPixels(art, scene ? { ...d.board, backdrop: undefined } : d.board)
        : null,
    [art.merged, art.masks, scene, d.board],
  )
  const mappingState = selectedVersion?.id && sourceMap.id === selectedVersion.id ? sourceMap : undefined
  const fallbackRepairs = repairEntriesFromVersion(selectedVersion, s.data?.versions ?? [])
  const repairs = mappingState?.data?.repairs?.length ? mappingState.data.repairs : fallbackRepairs
  const trialGeometry =
    mappingState?.data?.trial_geometry ??
    fallbackRepairs.find((entry) => entry.trial_geometry)?.trial_geometry ??
    selectedVersion?.meta?.repair?.trial_geometry ??
    null
  const trialSourceAssetId =
    mappingState?.data?.trial_source_asset_id ?? trialGeometry?.source_asset_id ?? null
  let trialError = mappingState?.data?.trial_error ?? null
  const needsSourceMapping =
    selectedVersion?.kind === 'trial' ||
    selectedVersion?.kind === 'repair' ||
    fallbackRepairs.length > 0
  const mappingPending =
    !!selectedVersion?.id &&
    !!s.id &&
    needsSourceMapping &&
    (!mappingState || mappingState.loading)
  if (selectedVersion?.id && s.id && needsSourceMapping) {
    if (mappingPending && !trialGeometry && !trialError) trialError = '正在定位原图对照…'
    else if (mappingState?.error && !trialGeometry && !trialError) trialError = mappingState.error
    else if (
      selectedVersion.kind === 'trial' &&
      !trialGeometry &&
      !trialError &&
      !mappingState?.loading
    )
      trialError = '该试拍版本缺少几何记录，无法定位原图对照；请重新修复或返回画布。'
  }
  const editionHints = (draft.sourceHints ?? []).filter(
    (hint) =>
      hint.referenceAssetId !== s.selected?.asset?.id &&
      (s.data?.assets ?? []).some((asset) => asset.id === hint.referenceAssetId),
  )
  const zoneSources = zones.map((zone) => ({
    zone,
    source: resolveZoneSource(zone, {
      versionKind: selectedVersion?.kind,
      repairs,
      trialGeometry,
      trialSourceAssetId,
      trialError,
      trustedHints: editionHints,
      sourceAssetId: art.source?.id,
      sourceSize: raw?.image
        ? { width: raw.image.width, height: raw.image.height }
        : undefined,
      targetSize: main ? { width: main.width, height: main.height } : undefined,
    }),
  }))
  const activeSource = active ? zoneSources.find((item) => item.zone.id === active.id)?.source : undefined
  const activeUnavailable = activeSource?.kind === 'unavailable' ? activeSource.reason : ''
  const activeReferenceName =
    activeSource?.kind === 'mapped' && activeSource.assetId
      ? s.data?.assets.find((asset) => asset.id === activeSource.assetId)?.original_filename
      : undefined
  const zoneAvailable = (id: string) =>
    zoneSources.find((item) => item.zone.id === id)?.source.kind !== 'unavailable'
  const allZonesChecked = zones.every((zone) => zone.checked && zoneAvailable(zone.id))
  const checkedCount = zones.filter((zone) => zone.checked && zoneAvailable(zone.id)).length
  const hasOriginal =
    !!raw?.image || zoneSources.some((item) => item.source.kind === 'mapped')
  const repairSourceHints = zones.flatMap((zone) => {
    const resolved = zoneSources.find((item) => item.zone.id === zone.id)?.source
    if (resolved?.kind !== 'mapped' || !resolved.assetId) return []
    return [
      {
        zoneId: zone.id,
        referenceAssetId: resolved.assetId,
        source: resolved.zone,
      },
    ]
  })
  async function finishRepair(result: RepairResult, targetRect: RepairRect) {
    const target = s.selected
    if (!target) throw Error('请先选择待修图片')
    const parent = s.writer.current.editions[target.id] ?? e
    const { edition: repaired, addedZone, affected } = repairEdition(parent, targetRect, {
      versionKind: target.version?.kind,
    })
    await s.refresh()
    s.edit({
      editions: { ...s.writer.current.editions, [result.version_id]: repaired },
      right: result.version_id,
      pair: false,
      selected: 'b',
      previewLight: false,
    })
    setRepairing(false)
    marking(false)
    const next =
      addedZone?.id ??
      affected[0] ??
      repaired.zones.find((zone) => !zone.checked)?.id ??
      repaired.zones[0]?.id
    choose(next)
    s.toastFor(
      addedZone
        ? '已应用原图修复并新增待核对区域；原图与旧成图已保留'
        : affected.length
          ? '已应用原图修复；受影响区域已恢复待核对'
          : '已应用原图修复；核对区域已满 12 个，未新增区域',
    )
  }
  if (repairing && s.selected) {
    return (
      <RepairWorkspace
        s={s}
        target={s.selected}
        zones={e.zones}
        initialZoneId={active?.id}
        sourceHints={repairSourceHints}
        onClose={() => setRepairing(false)}
        onApplied={finishRepair}
        onResolveCanvasConflict={() => {
          setRepairing(false)
          s.setPage('conflict')
        }}
        onOpenStandalone={() => {
          s.close()
          s.showWork({ view: 'repair' })
        }}
      />
    )
  }
  if (!main || !result || !original || art.error)
    return <p role="status">{art.error || '正在准备图像…'}</p>
  function point(ev: PE) {
    const r = ev.currentTarget.getBoundingClientRect()
    return { x: bound((ev.clientX - r.left) / r.width), y: bound((ev.clientY - r.top) / r.height) }
  }
  function end() {
    if (!start.current) return
    start.current = null
    draw(undefined)
    if (!area || area.w < 0.006 || area.h < 0.006) return
    const zone = {
      id: uid(),
      name: ['品牌标识', '包装小字'][zones.length] || '细节 ' + (zones.length + 1),
      checked: false,
      ...area,
    }
    d.change({ protect: true, zones: [...zones.map((z) => ({ ...z, checked: false })), zone] })
    choose(zone.id)
    marking(false)
  }
  function update(z: Zone, fields: Partial<Zone>) {
    d.change({ zones: zones.map((o) => (o.id === z.id ? { ...o, ...fields } : o)) })
  }
  const size = Math.min(
    scene ? 61 : mark ? 58 : 25,
    (scene ? 60 : mark ? 57 : 25) * (main.height / main.width) * 1.45,
  )
  const areaView = (
    <div
      className={'source-map ' + (mark && !scene ? 'marking' : '')}
      style={{
        aspectRatio: main.width + '/' + main.height,
        width: 'min(100%, ' + (size * main.width) / main.height + 'vh)',
      }}
      onPointerDown={(ev) => {
        if (!mark || scene || zones.length >= 12) return
        start.current = point(ev)
        ev.currentTarget.setPointerCapture(ev.pointerId)
      }}
      onPointerMove={(ev) => {
        if (!start.current) return
        const p = start.current,
          q = point(ev)
        draw({
          x: Math.min(p.x, q.x),
          y: Math.min(p.y, q.y),
          w: Math.abs(p.x - q.x),
          h: Math.abs(p.y - q.y),
        })
      }}
      onPointerUp={end}
      onPointerCancel={() => {
        start.current = null
        draw(undefined)
      }}
    >
      <Pixels source={mark && !scene ? main : result} label="换景预览" />
      {scene ? (
        <>
          <div
            className="wipe"
            style={{ clipPath: 'inset(0 ' + (compare ? 0 : 100 - split) + '% 0 0)' }}
          >
            <Pixels source={main} label="换景前" />
          </div>
          <b className="wipe-line" style={{ left: (compare ? 100 : split) + '%' }}>
            ‹ ›
          </b>
          <small>原图</small>
          <small>预览</small>
          <input
            type="range"
            min={0}
            max={100}
            value={split}
            aria-label="换景对比"
            onChange={(ev) => setSplit(+ev.target.value)}
          />
        </>
      ) : (
        <>
          {zones.map((z, i) => (
            <button
              className="region"
              aria-label={'定位 ' + z.name}
              style={position(z)}
              key={z.id}
              disabled={mark}
              onClick={() => choose(z.id)}
            >
              <b>{String(i + 1).padStart(2, '0')}</b>
            </button>
          ))}
          {area && <i className="region" style={position(area)} />}
        </>
      )}
    </div>
  )
  return (
    <section className="proof-grid">
      <div className="proof-stage">
        {scene || mark ? (
          <>
            {areaView}
            <p>{scene ? '拖动分割线对照换景前后' : '在图上拖出矩形，标记需要保留的品牌或包装小字。'}</p>
          </>
        ) : (
          <>
            <div className="pair-grid">
              <span>{hasOriginal ? '商品原图' : '编辑前'}</span>
              <span>{mode === '并排' ? '成图' : mode}</span>
              {zones.map((z, i) => {
                const resolved = zoneSources.find((item) => item.zone.id === z.id)?.source ?? {
                  kind: 'default' as const,
                  zone: z,
                }
                const compareTarget =
                  selectedVersion?.kind === 'repair' ||
                  selectedVersion?.kind === 'trial' ||
                  repairs.length > 0
                    ? main
                    : result
                const asset =
                  resolved.kind === 'mapped' && resolved.assetId
                    ? s.data?.assets.find((item) => item.id === resolved.assetId)
                    : undefined
                return (
                  <ProofPair
                    key={z.id}
                    zone={z}
                    index={i}
                    source={resolved}
                    asset={asset}
                    defaultSource={original}
                    result={compareTarget}
                    mode={mode}
                    zoom={zoom}
                    active={active?.id === z.id}
                    onSelect={() => choose(z.id)}
                  />
                )
              })}
            </div>
            <div className="row proof-tools">
              {['并排', '叠加', '差异'].map((v) => (
                <Button key={v} small label={v} active={mode === v} onClick={() => setMode(v)}>
                  {v}
                </Button>
              ))}
              <Select
                label="同步缩放"
                value={String(zoom)}
                items={[0.5, 1, 2, 4].map((n) => [String(n), '同步 ' + n + '×'])}
                change={(v) => changeZoom(+v)}
              />
            </div>
          </>
        )}
      </div>
      {scene ? (
        <div className="proof-options glass">
          <h3>场景与光影</h3>
          {s.offer?.local && draft.scene === 'original' && (
            <p>候选仅合入涂抹区域，应用后进入细节核对。</p>
          )}
          <div className="scene-row">
            {(
              [
                ['sand', '柔光砂岩'],
                ['water', '深海水影'],
                ['ice', '雾面玻璃'],
              ] as const
            ).map(([key, t]) => (
              <button
                key={key}
                aria-pressed={draft.scene === key}
                onClick={() => patch({ ...temp, scene: key, cut: false, protect: true })}
              >
                <i className={key} />
                {t}
              </button>
            ))}
          </div>
          <Select
            label="换景底图"
            value={draft.scene === 'candidate' ? draft.candidate : draft.scene}
            items={[
              ['original', '原背景'],
              ['sand', '柔光砂岩'],
              ['water', '深海水影'],
              ['ice', '雾面玻璃'],
              ...art.candidates.map((p) => [p.id, p.name] as [string, string]),
            ]}
            change={(v) =>
              patch({
                ...temp,
                ...(art.candidates.some((p) => p.id === v)
                  ? { candidate: v, scene: 'candidate' }
                  : { scene: v as Edition['scene'] }),
                protect: true,
                cut: false,
              })
            }
          />
          <small>本机预设或已有候选。复杂背景请先修边，避免候选图出现重影。</small>
          <label className="row">
            <input
              type="checkbox"
              checked={draft.protect}
              onChange={() => patch({ ...temp, protect: !draft.protect })}
            />
            保留商品主体
          </label>
          <Range
            label="环境光"
            value={Math.round(draft.ambient * 100)}
            change={(v) => patch({ ...temp, ambient: v / 100 })}
          />
          <Range
            label="接触阴影"
            value={Math.round(draft.shade * 100)}
            change={(v) => patch({ ...temp, shade: v / 100 })}
          />
          <Range
            label="水面倒影"
            value={Math.round(draft.reflection * 100)}
            change={(v) => patch({ ...temp, reflection: v / 100 })}
          />
          <label className="row">
            收缩 {draft.contract}px
            <input
              aria-label="收缩"
              type="range"
              value={draft.contract}
              min="-6"
              max="6"
              onChange={(ev) => patch({ ...temp, contract: +ev.target.value })}
            />
          </label>
          <label className="row">
            羽化 {draft.edge}px
            <input
              type="range"
              aria-label="羽化"
              min="0"
              max="10"
              value={draft.edge}
              onChange={(ev) => patch({ ...temp, edge: +ev.target.value })}
            />
          </label>
          <button
            className="btn bevel"
            onPointerDown={(ev) => {
              ev.currentTarget.setPointerCapture(ev.pointerId)
              hold(true)
            }}
            onLostPointerCapture={() => hold(false)}
            onKeyDown={(ev) => {
              if (ev.key === ' ') hold(true)
            }}
            onKeyUp={() => hold(false)}
            onBlur={() => hold(false)}
          >
            按住看原图
          </button>
          <Button
            label="应用换景"
            className="primary"
            disabled={draft.scene !== 'original' && !draft.protect}
            onClick={() => {
              d.change({
                ...temp,
                boards: { ...e.boards, [d.ratio]: { ...d.board, backdrop: undefined } },
              })
              s.setView('proof')
              patch({})
            }}
          >
            应用并核对
          </Button>
          <Button label="取消换景" onClick={s.close}>
            取消
          </Button>
        </div>
      ) : (
        <div className="proof-options glass">
          <div className="row">
            <h3 className="grow">核对区域</h3>
            <small>
              {checkedCount} / {zones.length}
            </small>
          </div>
          {s.selected?.version?.meta?.repair && (
            <p className="repair-note" role="status">
              此版本来自原图修复
              {activeReferenceName ? ' · 参考原图：' + activeReferenceName : ''}
              {s.selected.version.parent_version_id ? ' · 父版本已保留' : ''}
            </p>
          )}
          {!mark && areaView}
          {zones.map((z, i) => (
            <Button
              key={z.id}
              label={z.name}
              active={z.id === active?.id}
              onClick={() => {
                choose(z.id)
                marking(false)
              }}
            >
              {String(i + 1).padStart(2, '0')}　{z.name}
              <span className="grow" />
              {z.checked && zoneAvailable(z.id) ? <Check size={16} /> : '待核对'}
            </Button>
          ))}
          {active && (
            <div className="row">
              <input
                aria-label="区域名称"
                value={active.name}
                maxLength={36}
                onChange={(ev) => update(active, { name: ev.target.value })}
              />
              <Button
                icon={Trash2}
                label="移除区域"
                onClick={() => {
                  d.change({
                    zones: zones
                      .filter((o) => o.id !== active.id)
                      .map((o) => ({ ...o, checked: false })),
                  })
                  if (zones.length === 1) marking(true)
                }}
              />
            </div>
          )}
          <Button
            className="bevel"
            label="添加保护区域"
            icon={Plus}
            disabled={zones.length >= 12}
            onClick={() => marking(!mark || !zones.length)}
          >
            {mark ? '在图中框选' : '添加保护区域'}
          </Button>
          <div className="row proof-actions">
            <Button label="返回修边" onClick={() => s.setPage('mask')}>
              返回修边
            </Button>
            <Button label="智能换景" onClick={() => s.setPage('scene')}>
              智能换景
            </Button>
            <Button label="返回画布" className="bevel" onClick={s.close}>
              返回画布
            </Button>
          </div>
          {activeUnavailable && (
            <p className="warn" role="alert">
              {activeUnavailable}
            </p>
          )}
          <small>人工核对包装与小字，确认后保存核对状态。</small>
          <div className="proof-sticky">
            <Button
              className="bevel repair-open"
              label="用原图修复"
              icon={Wand2}
              onClick={() => setRepairing(true)}
            >
              用原图修复
            </Button>
            {active &&
              (() => {
                const confirmText = proofConfirmLabel({
                  unavailable: activeUnavailable || undefined,
                  allChecked: allZonesChecked,
                  checked: active.checked,
                })
                return (
                  <Button
                    className="primary"
                    label={confirmText}
                    disabled={mark || !!activeUnavailable}
                    onClick={() => {
                      if (allZonesChecked) {
                        s.close()
                        return
                      }
                      if (activeUnavailable) return
                      if (active.checked) {
                        const next = nextProofZoneId(zones, active.id, zoneAvailable)
                        if (next) choose(next)
                        return
                      }
                      update(active, { checked: true })
                      const after = zones.map((zone) =>
                        zone.id === active.id ? { ...zone, checked: true } : zone,
                      )
                      const next = nextProofZoneId(after, active.id, zoneAvailable)
                      choose(next ?? active.id)
                    }}
                  >
                    {confirmText}
                  </Button>
                )
              })()}
          </div>
        </div>
      )}
    </section>
  )
}
