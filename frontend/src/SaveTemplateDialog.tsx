import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle, Save } from 'lucide-react'
import { DeskDialog, DeskHeader } from './DeskUI'
import { batchApi } from './batch'
import type { Studio } from './studio'
import { blank } from './recipe'
import {
  RATIOS,
  canvasLayerChoices,
  cloneBoard,
  ratioLabels,
  roleLabels,
  snapshotFromBoard,
  snapshotFromEdition,
  templateApi,
  templateErrorHint,
  templateSnapshotSchema,
  type LayerRoleChoice,
  type RatioKey,
  type SelectionCandidate,
  type TemplateBrand,
  type TemplateDetail,
  type TemplatePreview,
  type TemplateSnapshot,
} from './templates'
import { Base64Image } from './TemplateMedia'
import './desk.css'
import './workspace-templates.css'

type Props = {
  s: Studio
  close: () => void
  candidate?: SelectionCandidate
  selectionId?: string
  onCreated?: (tpl: TemplateDetail) => void
  onDone?: (tpl: TemplateDetail) => void
  onUse?: (tpl: TemplateDetail) => void
}

const fillLabels = { extend: '延展补边', solid: '纯色底', cover: '铺满裁切' }
const veilLabels = { none: '无', cream: '暖米色', blue: '冰蓝', ice: '冷白' }

export default function SaveTemplateDialog({
  s,
  close,
  candidate,
  selectionId,
  onCreated,
  onDone,
  onUse,
}: Props) {
  const selectionMode = !!candidate && !!selectionId
  const pic = !selectionMode ? s.selected : undefined
  const projectId = s.id
  const edition = useMemo(
    () => (pic ? (s.writer.current.editions[pic.id] ?? s.writer.current.editions[s.doc.asset] ?? blank) : blank),
    [pic, s.writer.current, s.doc.asset],
  )
  const currentRatio = s.doc.ratio as RatioKey
  const source = useMemo(() => {
    if (selectionMode && candidate && selectionId)
      return { selection_id: selectionId, candidate_id: candidate.id }
    if (!pic || !projectId || s.demo) return undefined
    if (pic.version) return { project_id: projectId, version_id: pic.version.id }
    if (pic.asset) return { project_id: projectId, asset_id: pic.asset.id }
    return undefined
  }, [selectionMode, candidate, selectionId, pic, projectId, s.demo])
  const [name, setName] = useState(
    selectionMode
      ? ((candidate?.product_name || candidate?.sku_id || '选稿成片').slice(0, 68) + ' · 样板').slice(0, 80)
      : (((s.data?.info.name || '当前画板') + ' · 样板').slice(0, 80)),
  )
  const [channels, setChannels] = useState<RatioKey[]>(() =>
    selectionMode && candidate && (RATIOS as readonly string[]).includes(candidate.channel_key)
      ? [candidate.channel_key as RatioKey]
      : [(RATIOS as readonly string[]).includes(currentRatio) ? currentRatio : '1:1'],
  )
  const [includeBrand, setIncludeBrand] = useState(() => !!candidate?.snapshot.brand)
  const [layerRoles, setLayerRoles] = useState<Record<string, LayerRoleChoice>>({})
  const [kit, setKit] = useState<Awaited<ReturnType<typeof batchApi.brandKit>>>()
  const [preview, setPreview] = useState<TemplatePreview>()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<TemplateDetail>()
  const seq = useRef(0)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    void batchApi
      .brandKit()
      .then((value) => {
        if (live.current) setKit(value)
      })
      .catch(() => {})
    return () => {
      live.current = false
    }
  }, [])
  const layerChoices = useMemo(
    () => (selectionMode ? [] : canvasLayerChoices(edition, currentRatio)),
    [selectionMode, edition, currentRatio],
  )
  const projectTextLines = useMemo(() => {
    if (selectionMode) return 0
    const texts =
      s.data?.layers
        ?.filter((l) => l.visible && l.layer_type === 'text')
        .map((l) => l.text_content || '') ?? []
    const styleTexts = edition.showText ? texts : []
    return styleTexts.filter(Boolean).flatMap((t) => t.split('\n')).length
  }, [selectionMode, s.data?.layers, edition.showText])
  const effectiveChoices = useMemo(() => {
    const out: Record<string, LayerRoleChoice> = {}
    for (const choice of layerChoices) {
      out[choice.key] =
        layerRoles[choice.key] ?? (choice.ignored ? 'ignore' : choice.role)
    }
    return out
  }, [layerChoices, layerRoles])
  const ignoredCount = layerChoices.filter(
    (c) => (layerRoles[c.key] ?? (c.ignored ? 'ignore' : c.role)) === 'ignore',
  ).length
  const brandSnapshot: TemplateBrand | null = includeBrand
    ? kit
      ? {
          brand_name: kit.brand_name,
          slogan: kit.slogan,
          primary_color: kit.primary_color,
          text_color: kit.text_color,
          price_prefix: kit.price_prefix,
          font_family: kit.font_family,
        }
      : (candidate?.snapshot.brand ?? null)
    : null
  const snapshot: TemplateSnapshot | undefined = useMemo(() => {
    if (!source || !channels.length) return undefined
    let snap: TemplateSnapshot
    if (selectionMode && candidate) {
      snap = snapshotFromBoard(candidate.board, channels, null)
      for (const ch of channels) {
        const board = cloneBoard(snap.boards[ch])
        board.items = board.items.map((item) => {
          if (item.role === 'title') return { ...item, sample_text: candidate.product_name }
          if (item.role === 'selling') return { ...item, sample_text: candidate.selling_point }
          if (item.role === 'price') return { ...item, sample_text: candidate.price }
          return item
        })
        snap.boards[ch] = board
      }
    } else {
      snap = snapshotFromEdition(edition, channels, currentRatio, {
        choices: effectiveChoices,
        projectTextLines,
      })
    }
    snap.brand = brandSnapshot
    return snap
  }, [source, channels, selectionMode, candidate, edition, currentRatio, includeBrand, kit, effectiveChoices, brandSnapshot, projectTextLines])
  useEffect(() => {
    if (!source || !snapshot) {
      setPreview(undefined)
      return
    }
    const token = ++seq.current
    setLoading(true)
    setError('')
    const timer = window.setTimeout(() => {
      templateApi
        .previewTemplate({
          snapshot,
          source,
          cover_channel: channels[0] ?? snapshot.channels[0],
        })
        .then((value) => {
          if (!live.current || token !== seq.current) return
          setPreview(value)
          setLoading(false)
        })
        .catch((e) => {
          if (!live.current || token !== seq.current) return
          setPreview(undefined)
          setError(templateErrorHint(e))
          setLoading(false)
        })
    }, 180)
    return () => window.clearTimeout(timer)
  }, [snapshot, source, channels])
  function toggle(ch: RatioKey) {
    setChannels((old) => (old.includes(ch) ? old.filter((v) => v !== ch) : [...old, ch]))
  }
  async function create() {
    if (!source || !snapshot || saving) return
    if (!name.trim()) {
      setError('请填写样板名称')
      return
    }
    if (!channels.length) {
      setError('请至少选择一个尺寸')
      return
    }
    setSaving(true)
    setError('')
    try {
      const parsed = templateSnapshotSchema.parse(snapshot)
      const tpl = await templateApi.createTemplate({
        name: name.trim(),
        snapshot: parsed,
        source,
        include_brand: includeBrand,
        cover_channel: channels[0],
      })
      if (!live.current) return
      setCreated(tpl)
      onCreated?.(tpl)
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setSaving(false)
    }
  }
  const board = snapshot?.boards[channels[0] ?? snapshot?.channels[0] ?? '1:1']
  const missing = !source
  const safeClose = () => {
    if (saving) return
    close()
  }
  return (
    <DeskDialog title="存为样板" close={safeClose} className="tw-dialog save-template-dialog">
      <DeskHeader title="存为样板" close={safeClose} disabled={saving}>
        <span className="tw-pill">本机制作</span>
      </DeskHeader>
      <div className="tw-save-body">
        <section className="tw-save-preview" aria-label="样板预览">
          <div className="tw-canvas-frame">
            {preview ? (
              <Base64Image image={preview.image} alt="样板预览" />
            ) : loading ? (
              <span role="status" className="tw-muted">
                <LoaderCircle className="spin" size={16} /> 正在生成预览…
              </span>
            ) : (
              <span className="tw-muted">{missing ? '当前画板没有可用的成片或素材，请先打开本机项目并选图。' : '选择尺寸后显示预览'}</span>
            )}
          </div>
          <p className="tw-muted">
            {preview
              ? `预览 ${preview.width} × ${preview.height} · 所选尺寸 ${channels.map((c) => ratioLabels[c]).join('、')}`
              : '封面只作参考，不会把当前成图当新商品背景。'}
          </p>
          <p className="tw-note">
            封面来源：
            {selectionMode
              ? candidate?.editable
                ? '选稿中的这张成片，仅作封面参考；旧样板保持不变。'
                : '选稿中的锁定原片，仅作封面参考；不会复制原成片的文字或排版。'
              : '当前画板所选成片或素材，仅作封面参考；新商品换用自己的图片与文字。'}
          </p>
          {selectionMode && candidate && !candidate.editable && (
            <div className="tw-guide" role="note">
              <h4>原批量成片为锁定原片，没有可还原的可编辑版式</h4>
              <p>
                保存样板只会复用尺寸与空白画布设置，封面取自这张成片，不会自动套用通用版式或复制其原有文字。下一步：回到原批次修改后重新选稿，或从项目素材库新建独立样板草稿重新排版。
              </p>
            </div>
          )}
        </section>
        <section className="tw-save-form">
          <label className="tw-field">
            <span>样板名称</span>
            <input
              aria-label="样板名称"
              value={name}
              maxLength={80}
              disabled={saving || !!created}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <fieldset className="tw-fieldset">
            <legend>所含尺寸（可多选）</legend>
            <div className="tw-chip-row">
              {RATIOS.map((ch) => (
                <label className={`tw-check ${channels.includes(ch) ? 'on' : ''}`} key={ch}>
                  <input
                    type="checkbox"
                    checked={channels.includes(ch)}
                    disabled={saving || !!created}
                    onChange={() => toggle(ch)}
                  />
                  {ratioLabels[ch]}
                </label>
              ))}
            </div>
          </fieldset>
          {!selectionMode && (
            <fieldset className="tw-fieldset tw-layer-choices">
              <legend>从画板带入的可编辑图层（可改角色或忽略）</legend>
              {layerChoices.length === 0 && (
                <p className="tw-hint">当前画板暂无独立文字层与独立画板文案，保存后可在换商品时逐件添加。</p>
              )}
              {layerChoices.map((choice) => {
                const selected: LayerRoleChoice =
                  layerRoles[choice.key] ?? (choice.ignored ? 'ignore' : choice.role)
                return (
                  <div className="tw-layer-row" key={choice.key}>
                    <span className="tw-layer-info">
                      <strong>{choice.name}</strong>
                      <small>
                        {choice.text ? `“${choice.text.slice(0, 18)}${choice.text.length > 18 ? '…' : ''}”` : '（空）'} ·{' '}
                        {choice.reason}
                      </small>
                    </span>
                    <select
                      aria-label={`图层角色 ${choice.name}`}
                      value={selected}
                      onChange={(e) =>
                        setLayerRoles((old) => ({
                          ...old,
                          [choice.key]: e.target.value as LayerRoleChoice,
                        }))
                      }
                    >
                      <option value="title">标题（用商品名称）</option>
                      <option value="selling">卖点（用商品卖点）</option>
                      <option value="price">价格（用商品价格）</option>
                      <option value="brand">品牌文字</option>
                      <option value="custom">自定义（保留位置，逐件填写）</option>
                      <option value="ignore">忽略（不带过旧内容）</option>
                    </select>
                  </div>
                )
              })}
              {layerChoices.length > 0 && (
                <p className="tw-hint">
                  将复用 {layerChoices.length - ignoredCount} 个图层，忽略 {ignoredCount} 个旧层；标题/卖点/价格会在套用时替换为新商品字段，不沿用旧商品文案。
                </p>
              )}
              {projectTextLines > 0 && (
                <p className="tw-hint">
                  检测到 {projectTextLines} 行项目旧文字未带入新商品；独立画板文案按原排版行偏移保留位置。
                </p>
              )}
            </fieldset>
          )}
          <label className="tw-check-line">
            <input
              type="checkbox"
              checked={includeBrand}
              disabled={saving || !!created}
              onChange={(e) => setIncludeBrand(e.target.checked)}
            />
            <span>
              带入当前本机品牌色和品牌文字
              <small>以快照保存到样板，不改写全局品牌设置</small>
            </span>
          </label>
          <div className="tw-reuse-card">
            <h4>会复用</h4>
            <ul>
              <li>尺寸：{channels.length ? channels.map((c) => ratioLabels[c]).join('、') : '未选择'}</li>
              {board && (
                <>
                  <li>
                    图片位置 {Math.round(board.x * 100)}% · {Math.round(board.y * 100)}%，缩放{' '}
                    {Math.round(board.zoom * 100)}%
                  </li>
                  <li>
                    填充：{fillLabels[board.fill]} · 底色 {board.paper} · 淡色层 {veilLabels[board.veil]}
                  </li>
                  <li>
                    {selectionMode && candidate && !candidate.editable
                      ? '可编辑文字层：无（锁定原片不还原旧排版，保存后可在换商品时自行添加）'
                      : `可编辑文字层 ${board.items.length} 个：${
                          board.items.length
                            ? board.items
                                .map((it) => `${roleLabels[it.role]}「${it.name}」${it.color}`)
                                .join('；')
                            : '暂无，保存后仍可逐件添加标题、卖点、价格'
                        }`}
                  </li>
                </>
              )}
              {includeBrand && (
                <li>
                  品牌快照：{kit?.brand_name || '未命名品牌'} · 主色 {kit?.primary_color || '#a8cff4'} ·
                  文字色 {kit?.text_color || '#ffffff'}
                </li>
              )}
            </ul>
          </div>
          <div className="tw-exclude-card">
            <h4>不会带走</h4>
            <p>
              原图与渲染成片不作新商品背景；照片里烘焙的文字、原商品名称/卖点/价格文案、专属蒙版、
              核对区域、重绘/场景记录与旧数据都不带入新商品。
            </p>
          </div>
        </section>
      </div>
      <footer className="tw-save-footer">
        {error && (
          <p className="tw-error" role="alert">
            {error}
          </p>
        )}
        {created ? (
          <div className="tw-success tw-save-success" role="status">
            <p>
              <Check size={16} /> 已存为样板「{created.name}」，所含尺寸{' '}
              {created.sizes.map((c) => ratioLabels[c]).join('、')}。
            </p>
            <div className="tw-actions">
              <button
                className="btn bevel"
                onClick={() => {
                  if (onDone) onDone(created)
                  else close()
                }}
              >
                完成
              </button>
              {onUse && (
                <button className="btn primary" onClick={() => onUse(created)}>
                  立即换商品
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="tw-actions">
            <button className="btn bevel" onClick={close} disabled={saving}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => void create()}
              disabled={saving || !source || !channels.length || !name.trim()}
            >
              {saving ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}
              {saving ? '正在保存样板…' : '保存样板'}
            </button>
          </div>
        )}
      </footer>
    </DeskDialog>
  )
}
