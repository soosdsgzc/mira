import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  Check,
  CheckCircle2,
  CircleAlert,
  Download,
  Eye,
  FileArchive,
  ImagePlus,
  LoaderCircle,
  Package,
  Plus,
  RefreshCw,
  Replace,
  RotateCcw,
  Save,
  Scissors,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
} from 'lucide-react'
import { FORMAT_LABEL, kitDiff, type Product } from './api'
import { events, type Option } from '../event/api'
import { SHAPE_LABEL, SHAPES, sampleSummary } from './state'
import type { LoftController } from './useLoft'
import { Sheet, SourceImage, formatTime } from './bits'

function shapeCount(products: Product[], shape: Product['shape']) {
  return products.filter((product) => product.shape === shape).length
}

export function ProductPanel({ c }: { c: LoftController }) {
  const addInput = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  const replaceTarget = useRef('')
  const [name, setName] = useState('')
  const [sku, setSku] = useState('')
  const [picker, setPicker] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<Product | null>(null)
  const cancelName = useRef(false)
  const cancelSku = useRef(false)
  const nameError = useRef('')
  const skuError = useRef('')
  const current = c.currentView?.product
  const currentId = current?.id || ''

  useEffect(() => {
    setName(current?.name || '')
    setSku(current?.sku || '')
  }, [currentId, current?.name, current?.sku])

  useEffect(() => {
    if (!c.error) {
      nameError.current = ''
      skuError.current = ''
    }
  }, [c.error])

  const statusByProduct = useMemo(() => {
    const map = new Map<string, { approved: number; total: number; issues: number; active: boolean }>()
    for (const view of c.views) {
      const status = c.slotStatusOf(view)
      const row = map.get(view.product.id) || { approved: 0, total: 0, issues: 0, active: true }
      row.total++
      if (status.approved) row.approved++
      if (status.proof?.issues.length) row.issues++
      map.set(view.product.id, row)
    }
    return map
  }, [c.views, c.slotStatusOf])

  const lastPack = c.server?.last
  const deliveredInLastPack = (product: Product) =>
    !!lastPack &&
    (lastPack.files[product.id + '-sq'] !== undefined ||
      lastPack.files[product.id + '-pt'] !== undefined)
  const sampleProducts = c.design.products.filter((product) =>
    c.design.samples.includes(product.id),
  )
  const sample = sampleSummary(c.design)
  const coveredShapes = sample.shapes
  const remainingSamples = sample.remaining
  const uncoveredSamples = sample.uncoveredShapes.map((shape) => SHAPE_LABEL[shape]).join('、')
  const productViews = c.views.filter((view) => view.product.id === currentId)

  const failField = (ref: { current: string }, message: string) => {
    ref.current = message
    c.reportError(message)
  }

  const clearFieldError = (ref: { current: string }) => {
    const previous = ref.current
    ref.current = ''
    // 只清这个字段自己上次的校验提示；真实保存失败与版本冲突保持原样
    if (previous && !c.conflict && c.error === previous) c.dismissError()
  }

  const commitName = (): boolean => {
    if (!current) return false
    if (cancelName.current) {
      cancelName.current = false
      setName(current.name)
      return false
    }
    const trimmed = name.trim()
    if (!trimmed) {
      failField(nameError, '商品名称不能为空')
      setName(current.name)
      return false
    }
    if (trimmed !== current.name) c.updateProductField(current.id, 'name', trimmed)
    clearFieldError(nameError)
    return true
  }
  const commitSku = (): boolean => {
    if (!current) return false
    if (cancelSku.current) {
      cancelSku.current = false
      setSku(current.sku)
      return false
    }
    const trimmed = sku.trim()
    if (!trimmed) {
      failField(skuError, '货号不能为空')
      setSku(current.sku)
      return false
    }
    const duplicate = c.design.products.some(
      (product) => product.id !== current.id && product.sku.trim().toLowerCase() === trimmed.toLowerCase(),
    )
    if (duplicate) {
      failField(skuError, '货号「' + trimmed + '」已被另一款商品使用，请换一个')
      setSku(current.sku)
      return false
    }
    if (trimmed !== current.sku) c.updateProductField(current.id, 'sku', trimmed)
    clearFieldError(skuError)
    return true
  }
  const shortcutSave = (
    event: React.KeyboardEvent<HTMLInputElement>,
    commit: () => boolean,
  ) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return false
    event.preventDefault()
    event.stopPropagation()
    if (c.busy) return true
    if (!commit()) return true
    void c.saveNow()
    return true
  }

  return (
    <div className="loft-panel loft-panel-products">
      {c.design.products.length > 0 && (
      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>代表试样</h3>
          <span className="loft-count-pill">
            {sampleProducts.length} / 3 款 · {sampleProducts.length * 2} 张
          </span>
        </div>
        <p className="loft-panel-note">
          {c.design.expanded
            ? '已展开全部 ' +
              c.design.products.length +
              ' 款，共 ' +
              c.design.products.length * 2 +
              ' 张。'
            : sampleProducts.length
              ? '已选 ' +
                sampleProducts.length +
                ' 款代表试样（' +
                c.views.length +
                ' 张）；确认后再展开' +
                (remainingSamples ? '其余 ' + remainingSamples + ' 款，' : '') +
                '全部 ' +
                c.design.products.length +
                ' 款共 ' +
                c.design.products.length * 2 +
                ' 张。'
              : '请先选 1~3 款代表试样（建议覆盖高瓶、矮罐、盒装），确认后再展开全部 ' +
                c.design.products.length +
                ' 款共 ' +
                c.design.products.length * 2 +
                ' 张。'}
        </p>
        <div className="loft-shape-checks" aria-label="试样外形覆盖">
          {SHAPES.map((shape) => {
            const hit = coveredShapes.includes(shape)
            return (
              <span key={shape} className={'loft-shape-chip' + (hit ? ' is-on' : '')}>
                {hit ? <Check size={13} /> : <CircleAlert size={13} />}
                {SHAPE_LABEL[shape]}
                <em>{shapeCount(sampleProducts, shape)}</em>
              </span>
            )
          })}
        </div>
        {!c.design.expanded ? (
          <>
            <button
              type="button"
              className="loft-primary-btn loft-block-btn loft-trial-cta"
              disabled={!!c.busy || !c.views.length}
              onClick={() => c.setCenterMode('review')}
              title={
                sampleProducts.length
                  ? '先集中查看 ' +
                    sampleProducts.length +
                    ' 款代表试样的 ' +
                    c.views.length +
                    ' 张试拍，再决定是否展开整批'
                  : '请先选择代表试样'
              }
            >
              <Eye size={16} />
              先看 {c.views.length} 张试拍
            </button>
            <button
              type="button"
              className="loft-secondary-btn loft-block-btn loft-confirm-trial"
              disabled={
                !!c.busy ||
                !c.design.products.length ||
                !sampleProducts.length ||
                !c.views.length
              }
              onClick={c.confirmSample}
              title={
                !c.design.products.length
                  ? '请先添加商品'
                  : !sampleProducts.length
                    ? '请先选择代表试样'
                    : remainingSamples
                      ? '已看过试拍后，确认并展开整批画面'
                      : '确认试样后进入整批审批与交付'
              }
            >
              <Sparkles size={15} />
              已看过试拍，确认试样 · 展开全部 {c.design.products.length} 款 {c.design.products.length * 2} 张
            </button>
            {sampleProducts.length > 0 && remainingSamples > 0 && uncoveredSamples && (
              <p className="loft-tip">
                其余 {remainingSamples} 款中，{uncoveredSamples}外形未覆盖，会按默认摆法生成；
                同类已覆盖的商品沿用当前摆法。
              </p>
            )}
          </>
        ) : (
          <div className="loft-done-line">
            <CheckCircle2 size={16} />
            已确认试样，全部 {c.design.products.length} 款 × 2 个画幅 = {c.design.products.length * 2} 张
          </div>
        )}
      </section>
      )}

      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>商品与分组</h3>
          <span className="loft-count-pill">{c.design.products.length} / 20 款</span>
        </div>
        <div className="loft-panel-actions">
          <button
            type="button"
            className="loft-small-btn"
            disabled={!!c.busy || c.design.products.length >= 20}
            onClick={() => addInput.current?.click()}
          >
            <ImagePlus size={15} />
            添加商品
          </button>
          <button
            type="button"
            className="loft-small-btn"
            disabled={!!c.busy || c.design.products.length >= 20}
            onClick={() => setPicker(true)}
            title="从本机商品库按原记录选择真实商品（包含仅建档、有正面照片的商品）"
          >
            <Boxes size={15} />
            从商品库选
          </button>
          <button
            type="button"
            className="loft-small-btn"
            disabled={!!c.busy}
            onClick={() => {
              c.setCenterMode('edit')
              c.notify('已回到画布：在右侧工具里选「保护框」，在商品标签上拖出范围')
            }}
            title="回到画布，用右侧「保护框」工具圈选标签保护区"
          >
            <ShieldCheck size={15} />
            圈选保护区
          </button>
          <input
            ref={addInput}
            hidden
            multiple
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="添加本地商品图片"
            onChange={(event) => {
              const files = Array.from(event.target.files || [])
              event.target.value = ''
              if (files.length) void c.addProducts(files)
            }}
          />
        </div>
        <p className="loft-panel-note">
          添加的商品只进入本摄影棚草稿，不会写入商品中心；上传素材与原件都保持只读。
        </p>

        {current && (
          <div className="loft-product-editor">
            <div className="loft-product-editor-top">
              <span className="loft-product-editor-thumb">
                <SourceImage hash={current.image} alt={current.name} />
              </span>
              <div className="loft-product-editor-fields">
                <label>
                  <span>商品名称</span>
                  <input
                    aria-label="商品名称"
                    data-loft-edit="product-name"
                    value={name}
                    maxLength={120}
                    disabled={!!c.busy}
                    onChange={(event) => setName(event.target.value)}
                    onBlur={commitName}
                    onKeyDown={(event) => {
                      if (shortcutSave(event, commitName)) return
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') {
                        cancelName.current = true
                        setName(current.name)
                        event.currentTarget.blur()
                        event.stopPropagation()
                        window.setTimeout(() => {
                          cancelName.current = false
                        }, 0)
                      }
                    }}
                  />
                </label>
                <label>
                  <span>货号</span>
                  <input
                    aria-label="货号"
                    data-loft-edit="product-sku"
                    value={sku}
                    maxLength={120}
                    disabled={!!c.busy}
                    onChange={(event) => setSku(event.target.value)}
                    onBlur={commitSku}
                    onKeyDown={(event) => {
                      if (shortcutSave(event, commitSku)) return
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') {
                        cancelSku.current = true
                        setSku(current.sku)
                        event.currentTarget.blur()
                        event.stopPropagation()
                        window.setTimeout(() => {
                          cancelSku.current = false
                        }, 0)
                      }
                    }}
                  />
                </label>
              </div>
            </div>
            <div className="loft-group-row">
              <span>外形分组</span>
              <div className="loft-segmented" role="group" aria-label="商品外形分组">
                {SHAPES.map((shape) => (
                  <button
                    type="button"
                    key={shape}
                    aria-pressed={current.shape === shape}
                    disabled={!!c.busy}
                    onClick={() => c.updateShape(current.id, shape)}
                  >
                    {SHAPE_LABEL[shape]}
                  </button>
                ))}
              </div>
            </div>
            <div className="loft-slot-pills" aria-label="当前商品的画幅">
              {productViews.length ? (
                productViews.map((view) => {
                  const status = c.slotStatusOf(view)
                  return (
                    <button
                      type="button"
                      key={view.slot}
                      aria-pressed={c.currentSlot === view.slot}
                      onClick={() => {
                        c.setSelectedSlot(view.slot)
                        c.setCenterMode('edit')
                      }}
                    >
                      <b>{FORMAT_LABEL[view.format]}</b>
                      <span
                        className={
                          status.approved
                            ? 'is-ok'
                            : status.proof?.issues.length
                              ? 'is-warn'
                              : status.edited
                                ? 'is-warn'
                                : ''
                        }
                      >
                        {status.approved
                          ? '已通过'
                          : status.proof?.issues.length
                            ? '有提醒'
                            : status.edited
                              ? '需复审'
                              : '待审'}
                      </span>
                    </button>
                  )
                })
              ) : (
                <span className="loft-quiet-line">
                  {c.design.expanded ? '请选择商品' : '未进试样：确认试样后会用该类外形的摆法生成'}
                </span>
              )}
            </div>
            <p className="loft-panel-note">
              标签保护区属于这款商品：修改后它的方图与竖版两幅都会重新核对；单张姿势调整只改当前画幅。
            </p>
            <div className="loft-image-mode">
              <span className={current.image === current.original ? 'is-original' : 'is-cut'}>
                {current.image === current.original ? '当前：原图' : '当前：本机抠图'}
              </span>
              <button
                type="button"
                className="loft-mini-btn"
                disabled={!!c.busy}
                onClick={() => void c.cutoutProduct(current.id)}
                title="沿用活动/系列的本机试抠，生成透明商品图并保留原图"
              >
                <Scissors size={13} />
                本机试抠
              </button>
              <button
                type="button"
                className="loft-mini-btn"
                disabled={!!c.busy || current.image === current.original}
                onClick={() => c.useOriginalImage(current.id)}
                title="切回原图，原图归档与已通过主图不变"
              >
                <RotateCcw size={13} />
                切回原图
              </button>
            </div>
            <div className="loft-product-editor-actions">
              <button
                type="button"
                className="loft-mini-btn"
                disabled={!!c.busy}
                onClick={() => c.toggleSample(current.id)}
                aria-pressed={c.design.samples.includes(current.id)}
              >
                <Star size={13} />
                {c.design.samples.includes(current.id) ? '取消代表试样' : '设为代表试样'}
              </button>
              <button
                type="button"
                className="loft-mini-btn"
                disabled={!!c.busy}
                onClick={() => {
                  replaceTarget.current = current.id
                  replaceInput.current?.click()
                }}
              >
                <Replace size={13} />
                换图片
              </button>
              <button
                type="button"
                className="loft-mini-btn is-danger"
                disabled={!!c.busy || c.design.products.length <= 1}
                onClick={(event) => {
                  if (deliveredInLastPack(current)) {
                    event.currentTarget.focus()
                    setRemoveTarget(current)
                  } else c.removeProduct(current.id)
                }}
                title={
                  c.design.products.length <= 1
                    ? '至少保留 1 款商品'
                    : deliveredInLastPack(current)
                      ? '先核对移出已交付商品的影响'
                      : '移出当前商品'
                }
              >
                <Trash2 size={13} />
                移出
              </button>
            </div>
            <input
              ref={replaceInput}
              hidden
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="更换当前商品图片"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file && replaceTarget.current) void c.replaceImage(replaceTarget.current, file)
              }}
            />
          </div>
        )}

        <ul className="loft-product-list">
          {c.design.products.map((product, index) => {
            const sample = c.design.samples.includes(product.id)
            const active = c.design.expanded || sample
            const summary = statusByProduct.get(product.id)
            return (
              <li
                key={product.id}
                className={
                  'loft-product-row' +
                  (product.id === currentId ? ' is-selected' : '') +
                  (sample ? ' is-sample' : '') +
                  (!active ? ' is-muted' : '')
                }
              >
                <button
                  type="button"
                  className="loft-product-pick"
                  aria-pressed={product.id === currentId}
                  onClick={() => {
                    c.selectProduct(product.id)
                    c.setCenterMode('edit')
                  }}
                >
                  <span className="loft-product-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="loft-product-thumb">
                    <SourceImage hash={product.image} alt={product.name} />
                  </span>
                  <span className="loft-product-main">
                    <b title={product.name}>{product.name}</b>
                    <small>
                      {product.sku} · {SHAPE_LABEL[product.shape]}
                      {sample ? ' · 试样' : ''}
                    </small>
                  </span>
                  <span
                    className={
                      'loft-product-state' +
                      (summary?.issues ? ' is-warn' : summary && summary.approved === summary.total ? ' is-ok' : '')
                    }
                  >
                    {!active
                      ? '未进试样'
                      : summary?.issues
                        ? summary.issues + ' 项提醒'
                        : summary
                          ? summary.approved + '/' + summary.total + ' 通过'
                          : '待审'}
                  </span>
                </button>
                <button
                  type="button"
                  className="loft-sample-toggle"
                  aria-label={(sample ? '取消' : '设为') + '代表试样 ' + product.name}
                  aria-pressed={sample}
                  disabled={!!c.busy}
                  title={sample ? '取消代表试样' : '设为代表试样（最多 3 款）'}
                  onClick={() => c.toggleSample(product.id)}
                >
                  <Star size={14} />
                </button>
              </li>
            )
          })}
        </ul>
      </section>
      {picker && (
        <LibraryPicker
          c={c}
          close={() => setPicker(false)}
        />
      )}
      {removeTarget && (
        <Sheet
          title="移出已交付商品？"
          subtitle={
            lastPack
              ? '最近交付包 V' + lastPack.version + ' 已包含这款商品，移出前请核对以下影响'
              : '最近交付包已包含这款商品，移出前请核对以下影响'
          }
          close={() => setRemoveTarget(null)}
          footer={
            <>
              <button
                type="button"
                className="loft-secondary-btn"
                onClick={() => setRemoveTarget(null)}
              >
                取消，保留商品
              </button>
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy}
                onClick={() => {
                  const target = removeTarget
                  setRemoveTarget(null)
                  c.removeProduct(target.id)
                }}
              >
                <Trash2 size={15} />
                确认移出商品
              </button>
            </>
          }
        >
          <div className="loft-remove-confirm">
            <p>
              <b>{removeTarget.name}</b> · 货号 <b>{removeTarget.sku}</b>
            </p>
            <ul>
              <li>这款商品的方图、竖版两个画幅会一起移出当前摄影棚，共 2 张画面。</li>
              <li>商品原件和已上传素材会保留；最近交付包 V{lastPack?.version ?? '-'} 及更早旧包都不变，仍可重新下载。</li>
              <li>下次交付打包时会在清单和补发包中提示核对移除项，旧包不会被改写。</li>
            </ul>
            <p className="loft-tip">取消或按 Esc 会保留商品和当前画面，不做任何改动。</p>
          </div>
        </Sheet>
      )}
    </div>
  )
}

function LibraryPicker({ c, close }: { c: LoftController; close: () => void }) {
  const [options, setOptions] = useState<Option[] | null>(null)
  const [issue, setIssue] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [turn, setTurn] = useState(0)
  const remaining = 20 - c.design.products.length

  useEffect(() => {
    let live = true
    setLoading(true)
    setIssue('')
    events
      .options()
      .then((list) => {
        if (!live) return
        setOptions(list)
        setLoading(false)
      })
      .catch((error) => {
        if (!live) return
        setOptions([])
        setLoading(false)
        setIssue(error instanceof Error ? error.message : '读取商品库失败')
      })
    return () => {
      live = false
    }
  }, [turn])

  const available = (option: Option) =>
    option.photos.some((key) => /^[a-f0-9]{64}$/.test(key)) || option.shots > 0
  const keyword = query.trim().toLowerCase()
  const list = (options || []).filter((option) =>
    (option.name + ' ' + option.sku).toLowerCase().includes(keyword),
  )
  const toggle = (unit: string) => {
    setSelected((prev) =>
      prev.includes(unit)
        ? prev.filter((item) => item !== unit)
        : prev.length >= remaining
          ? prev
          : [...prev, unit],
    )
  }
  const confirm = async () => {
    const chosen = (options || []).filter((option) => selected.includes(option.unit))
    if (!chosen.length) return
    const ok = await c.importLibrary(chosen)
    if (ok) close()
  }

  return (
    <Sheet
      title="从商品库选择真实商品"
      subtitle="按商品原记录读取真实照片；仅建档但有正面照的商品也可以带入，只有同名不会自动匹配"
      close={close}
      wide
      footer={
        <>
          <span className="loft-quiet-line">
            已选 {selected.length} / {remaining} 款（摄影棚最多 20 款）
          </span>
          <span className="grow" />
          <button type="button" className="loft-secondary-btn" onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="loft-primary-btn"
            disabled={!!c.busy || !selected.length || selected.length > remaining}
            onClick={() => void confirm()}
          >
            <Boxes size={15} />
            {c.busy ? c.busy : '带入所选 ' + selected.length + ' 款'}
          </button>
        </>
      }
    >
      <div className="loft-library-picker">
        <div className="loft-picker-tools">
          <label className="loft-picker-search">
            <Search size={15} />
            <input
              aria-label="搜索商品库"
              type="search"
              placeholder="按商品名称或货号搜索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="loft-small-btn"
            disabled={loading || !!c.busy}
            onClick={() => setTurn((n) => n + 1)}
          >
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
        {issue && (
          <div className="loft-inline-alert" role="alert">
            <span>读取商品库失败：{issue}。未读取到真实源的商品不会被带入。</span>
            <button type="button" onClick={() => setTurn((n) => n + 1)}>
              重试
            </button>
          </div>
        )}
        {loading ? (
          <p className="loft-quiet-line" role="status">
            <LoaderCircle size={15} className="spin" />
            正在读取商品库…
          </p>
        ) : !list.length ? (
          <p className="loft-quiet-line">
            <CircleAlert size={15} />
            {options?.length ? '没有符合条件的商品' : '商品库里还没有可用商品档案'}
          </p>
        ) : (
          <ul className="loft-picker-list">
            {list.map((option) => {
              const ok = available(option)
              const on = selected.includes(option.unit)
              return (
                <li key={option.unit}>
                  <label className={'loft-picker-row' + (on ? ' is-on' : '') + (!ok ? ' is-missing' : '')}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!ok || !!c.busy || (!on && selected.length >= remaining)}
                      onChange={() => toggle(option.unit)}
                      aria-label={'选择 ' + option.name + ' ' + option.sku}
                    />
                    <span className="loft-picker-main">
                      <b>{option.name || option.sku || '未命名商品'}</b>
                      <small>
                        {option.sku || '未编货号'} ·{' '}
                        {ok
                          ? option.shots > 0
                            ? '有通过成片 ' + option.shots + ' 张，可取真实原图'
                            : '仅建档 · 有正面照片'
                          : '缺少可用的正面照片'}
                      </small>
                    </span>
                    {!ok && <em>缺正面照</em>}
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        <p className="loft-tip">
          带入时沿用商品原图与已通过主图，只在本机新建摄影棚商品；有底色的普通照片会尝试本机试抠并保留原图，透明原图直接使用；原图归档和商品记录不变。
        </p>
      </div>
    </Sheet>
  )
}

export function SceneLibraryPanel({ c }: { c: LoftController }) {
  const linked = c.loadedKit
  const pending = c.pendingLibrary
  const dirtyFromLibrary = c.sceneDirtyFromLibrary
  const nextRevision = linked ? linked.revision + 1 : 1
  // 最新版与当前绑定版本不同时，不把最新版名称绑定到旧版本标题上。
  const linkedLabel =
    linked && linked.revision === c.design.libraryRevision ? linked.name || '已关联' : '已关联'
  const [name, setName] = useState('')
  const [lastKitId, setLastKitId] = useState<string | null>(null)

  useEffect(() => {
    if (linked?.id !== lastKitId) {
      setLastKitId(linked?.id || null)
      setName(linked?.name || c.design.name || '窗边石台')
    }
  }, [linked?.id, linked?.name, lastKitId, c.design.name])

  const save = (asNewVersion: boolean) => {
    const trimmed = name.trim()
    if (!trimmed) {
      c.reportError('请填写场景库名称')
      return
    }
    void c.saveKit(trimmed, asNewVersion)
  }

  return (
    <div className="loft-panel loft-panel-library">
      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>当前摄影棚场景</h3>
          {c.design.libraryId ? (
            <span className="loft-count-pill">
              {linkedLabel} · V{c.design.libraryRevision}
            </span>
          ) : (
            <span className="loft-count-pill">尚未保存到场景库</span>
          )}
        </div>
        <p className="loft-panel-note">
          场景库只保存空景、前景、画笔、光影、台面、留白和三类外形的摆放规则，不保存商品、标签保护区、价格或文字。
        </p>
        {pending && (
          <div className="loft-library-update" role="status">
            <div>
              <b>场景库有新版本 V{pending.revision}</b>
              <span>默认不改动当前摄影棚；确认后只更新这一个摄影棚，其他摄影棚继续沿用原版本。</span>
            </div>
            <button
              type="button"
              className="loft-small-btn is-primary"
              disabled={!!c.busy}
              onClick={() => void c.loadKit(pending.id, pending.revision)}
            >
              查看更新对照
            </button>
          </div>
        )}
        {linked && dirtyFromLibrary && !pending && (
          <div className="loft-library-drift" role="status">
            <AlertTriangle size={15} />
            <span>
              当前布景与场景库 V{c.design.libraryRevision} 不一致（{kitDiff(linked.scene, c.design.scene).join('、')}）。
              保存为新版本不会影响已绑定旧版本的摄影棚。
            </span>
          </div>
        )}
        <div className="loft-field">
          <label htmlFor="loft-kit-name">场景库名称</label>
          <input
            id="loft-kit-name"
            aria-label="场景库名称"
            value={name}
            maxLength={120}
            disabled={!!c.busy}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：窗边石台"
          />
        </div>
        <div className="loft-panel-actions">
          {c.design.libraryId ? (
            <>
              <button
                type="button"
                className="loft-small-btn is-primary"
                disabled={!!c.busy || !name.trim()}
                onClick={() => save(true)}
                title="在当前场景库下保存下一个版本，旧版本与已绑定旧版本的摄影棚保持不变"
              >
                <Save size={15} />
                存为新版本 V{nextRevision}
              </button>
              <button
                type="button"
                className="loft-small-btn"
                disabled={!!c.busy || !name.trim()}
                onClick={() => save(false)}
              >
                <Plus size={15} />
                另存为新场景
              </button>
            </>
          ) : (
            <button
              type="button"
              className="loft-primary-btn loft-block-btn"
              disabled={!!c.busy || !name.trim()}
              onClick={() => save(false)}
            >
              <Save size={16} />
              保存为场景库 V1
            </button>
          )}
        </div>
        {c.design.libraryId && linked && (
          <p className="loft-tip">
            场景库当前最新为 V{linked.revision}；再保存会生成 V{nextRevision}，本摄影棚随后绑定 V{nextRevision}。
          </p>
        )}
      </section>

      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>场景库</h3>
          <button
            type="button"
            className="loft-link-btn"
            disabled={c.kitsLoading || !!c.busy}
            onClick={() => void c.refreshKits()}
          >
            {c.kitsLoading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
            刷新
          </button>
        </div>
        {!c.kits.length ? (
          <p className="loft-quiet-line">
            <Boxes size={15} />
            还没有保存的场景。保存后可在新摄影棚或其他摄影棚里按版本调用。
          </p>
        ) : (
          <ul className="loft-kit-list">
            {c.kits.map((kit) => (
              <li key={kit.id} className="loft-kit-row">
                <div className="loft-kit-row-main">
                  <span className="loft-kit-row-thumb">
                    <SourceImage hash={kit.scene.background} alt={kit.name + ' 空景'} fit="cover" />
                  </span>
                  <div className="loft-kit-row-text">
                    <b>{kit.name}</b>
                    <small>
                      最新 V{kit.revision} · {formatTime(kit.updated)}
                    </small>
                    <div className="loft-kit-versions" aria-label={kit.name + ' 的版本'}>
                      {Array.from({ length: Math.max(1, kit.revision) }, (_, index) => index + 1).map(
                        (revision) => (
                          <button
                            type="button"
                            key={revision}
                            aria-label={'载入 ' + kit.name + ' V' + revision}
                            aria-pressed={
                              c.design.libraryId === kit.id &&
                              c.design.libraryRevision === revision
                            }
                            disabled={!!c.busy}
                            onClick={() => void c.loadKit(kit.id, revision)}
                            title={'载入 V' + revision + ' 的布景快照（不改变商品）'}
                          >
                            V{revision}
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="loft-mini-btn"
                  disabled={!!c.busy}
                  onClick={() => void c.loadKit(kit.id, kit.revision)}
                >
                  载入最新
                  <ArrowRight size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="loft-tip">
          载入只替换共享布景；商品与已确认的版本快照保持不变。旧摄影棚继续打开它原来绑定的版本。
        </p>
      </section>
    </div>
  )
}

export function DeliverPanel({
  c,
  onGoReview,
}: {
  c: LoftController
  onGoReview: () => void
}) {
  const statuses = useMemo(
    () => c.views.map((view) => ({ view, status: c.slotStatusOf(view) })),
    [c.views, c.slotStatusOf],
  )
  const approved = statuses.filter((row) => row.status.approved).length
  const pending = statuses.length - approved
  const last = c.server?.last
  const server = c.server
  const sample = sampleSummary(c.design)
  const dynamicSampleLabel = sample.count
    ? '代表试样（' + sample.count + ' 款）'
    : '代表试样'
  const deltaCount = c.deltaSlots.length
  const removedCount = c.deltaRemoved.length
  const expanded = c.design.expanded
  // 已交付到上一包的单品，本地 name/sku 与 c.server.design 不一致即尚未保存；
  // 名称或货号可能影响交付文件名，保存前不打包。
  const deliveredChanges: { summary: string }[] = []
  if (last && server) {
    for (const before of server.design.products) {
      if (
        last.files[before.id + '-sq'] === undefined &&
        last.files[before.id + '-pt'] === undefined
      )
        continue
      const after = c.design.products.find((product) => product.id === before.id)
      if (!after) continue
      if (after.name === before.name && after.sku === before.sku) continue
      const parts: string[] = []
      if (after.name !== before.name)
        parts.push('商品名「' + before.name + '」→「' + after.name + '」')
      if (after.sku !== before.sku)
        parts.push('货号「' + before.sku + '」→「' + after.sku + '」')
      deliveredChanges.push({ summary: parts.join('、') })
    }
  }
  const nameSkuDirty = deliveredChanges.length > 0
  const changedSummary =
    deliveredChanges
      .slice(0, 2)
      .map((item) => item.summary)
      .join('；') + (deliveredChanges.length > 2 ? ' 等 ' + deliveredChanges.length + ' 款' : '')
  const noDelta = deltaCount === 0 && removedCount === 0

  useEffect(() => {
    if (server?.revision) void c.refreshPacks()
  }, [server?.revision, c.refreshPacks])

  const packs = useMemo(() => {
    const list = [...c.packs]
    if (last && !list.some((pack) => pack.id === last.id)) list.unshift(last)
    return list
  }, [c.packs, last])

  const fullDisabled = !!c.busy || !expanded || pending > 0 || !server || nameSkuDirty
  const deltaDisabled =
    !!c.busy ||
    !expanded ||
    pending > 0 ||
    !server ||
    !last ||
    nameSkuDirty ||
    noDelta
  const deltaLabel =
    pending > 0
      ? '待审后核对变化'
      : nameSkuDirty
        ? '先保存名称/货号后核对补发'
        : noDelta
          ? '暂无变化，无需补发'
          : deltaCount > 0 && removedCount > 0
            ? '补发变化（' + deltaCount + ' 张 · 移除 ' + removedCount + ' 项）'
            : deltaCount > 0
              ? '补发变化（' + deltaCount + ' 张）'
              : '补发移除（' + removedCount + ' 项）'
  const deltaTitle =
    pending > 0
      ? '还有 ' + pending + ' 张待审，全部通过后再核对补发变化'
      : nameSkuDirty
        ? '已交付商品的名称或货号尚未保存，请先保存并核对后再打包'
        : noDelta
          ? '暂无变化，无需补发'
          : '只包含变化或移除画面，其余沿用上一包'

  return (
    <div className="loft-panel loft-panel-deliver">
      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>交付前核对</h3>
          {server ? (
            <span className="loft-count-pill">
              V{server.revision} · {formatTime(server.updated)}
            </span>
          ) : (
            <span className="loft-count-pill">尚未保存</span>
          )}
        </div>
        <div className="loft-deliver-progress">
          <div className="loft-progress-bar" aria-label={'审批进度 ' + approved + ' / ' + statuses.length}>
            <i style={{ width: statuses.length ? (approved / statuses.length) * 100 + '%' : '0%' }} />
          </div>
          <div className="loft-deliver-counts">
            <span className="is-ok">
              <Check size={13} />
              已通过 {approved}
            </span>
            <span className={pending ? 'is-warn' : ''}>
              <CircleAlert size={13} />
              待审 {pending}
            </span>
            <span>
              <Package size={13} />
              共 {statuses.length} 张
            </span>
          </div>
        </div>
        {!expanded && (
          <div className="loft-inline-alert">
            <span>
              还未确认试样：先确认{dynamicSampleLabel}并展开全部 {c.design.products.length} 款{' '}
              {c.design.products.length * 2} 张，再审批和打包。
            </span>
            <button type="button" disabled={!!c.busy} onClick={onGoReview}>
              去确认试样
            </button>
          </div>
        )}
        {expanded && pending > 0 && (
          <div className="loft-inline-alert">
            <span>还有 {pending} 张没有通过审批，全部通过后才能生成或补发交付包。</span>
            <button type="button" disabled={!!c.busy} onClick={onGoReview}>
              去审批
            </button>
          </div>
        )}
        {last && nameSkuDirty && (
          <div className="loft-inline-alert">
            <span>
              已交付商品的名称或货号有未保存修改{changedSummary ? '（' + changedSummary + '）' : ''}
              ，可能改变交付文件名。先保存，核对需要复审的图片。
            </span>
            <button
              type="button"
              disabled={!!c.busy || !!c.conflict}
              onClick={() => void c.saveNow()}
            >
              保存并核对
            </button>
          </div>
        )}
        {!server && (
          <p className="loft-tip">
            <ShieldCheck size={15} />
            先点右上角「保存」，再在「看试样 / 看成片」里逐张通过审批。
          </p>
        )}
        <button
          type="button"
          className="loft-primary-btn loft-block-btn"
          disabled={fullDisabled}
          title={
            !expanded
              ? '请先确认试样并展开整批'
              : pending
                ? '还有 ' + pending + ' 张待审'
                : nameSkuDirty
                  ? '已交付商品的名称或货号尚未保存，请先保存并核对后再打包'
                  : '生成完整交付包 ZIP'
          }
          onClick={() => void c.createPack('full')}
        >
          <FileArchive size={16} />
          保存完整包（{statuses.length} 张 JPEG）
        </button>
        {last && (
          <button
            type="button"
            className="loft-secondary-btn loft-block-btn"
            disabled={deltaDisabled}
            title={deltaTitle}
            onClick={() => void c.createPack('delta')}
          >
            <Upload size={16} />
            {deltaLabel}
          </button>
        )}
        <p className="loft-panel-note">
          {last
            ? pending > 0
              ? '还有 ' + pending + ' 张画面待审，全部通过后再核对补发变化。'
              : nameSkuDirty
                ? '核对后再打包，之前的交付包会保留。'
                : deltaCount > 0 || removedCount > 0
                  ? (deltaCount > 0
                      ? '补发包只含变化的 ' + deltaCount + ' 张新图'
                      : '本次没有新增变化图') +
                    (removedCount > 0 ? '，并标注移除 ' + removedCount + ' 项' : '') +
                    '，其余 ' +
                    Math.max(0, statuses.length - deltaCount) +
                    ' 张沿用上一包；旧包保持不变，可随时重下。'
                  : '当前成片与上一包一致，没有需要补发的画面或移除项。'
            : '首次交付需保存完整包；之后改动哪张就只补发哪张，删减商品也会生成纯删除补发包。每个 ZIP 含原尺寸 JPEG（不带辅助线）、可用表格打开的清单和替换说明。'}
        </p>
      </section>

      <section className="loft-panel-block">
        <div className="loft-panel-head">
          <h3>交付包与重下</h3>
          <span className="loft-count-pill">{packs.length} 个包</span>
        </div>
        {last && (
          <div className="loft-last-pack">
            <div className="loft-last-pack-head">
              <FileArchive size={18} />
              <div>
                <b>
                  最近交付 · V{last.version} · {last.mode === 'full' ? '完整包' : '补发包'}
                </b>
                <small>{formatTime(last.time)}</small>
              </div>
            </div>
            <div className="loft-pack-facts">
              <span>本包 {last.mode === 'full' ? Object.keys(last.files).length : last.changed.length} 张</span>
              <span>沿用 {last.mode === 'full' ? 0 : Math.max(0, Object.keys(last.files).length - last.changed.length)} 张</span>
              {last.removed.length > 0 && <span className="is-warn">移除 {last.removed.length} 项</span>}
            </div>
            <button
              type="button"
              className="loft-small-btn is-primary loft-block-btn"
              disabled={!!c.busy}
              onClick={() => void c.downloadPack(last)}
            >
              <Download size={15} />
              下载 ZIP（含清单与替换说明）
            </button>
          </div>
        )}
        {!packs.length ? (
          <p className="loft-quiet-line">
            <FileArchive size={15} />
            还没有交付包。完成审批后点上方「保存完整包」。
          </p>
        ) : (
          <ul className="loft-pack-list">
            {packs.map((pack) => (
              <li key={pack.id} className="loft-pack-row">
                <span className={'loft-mode-badge' + (pack.mode === 'full' ? ' is-full' : '')}>
                  {pack.mode === 'full' ? '完整' : '补发'}
                </span>
                <div className="loft-pack-row-text">
                  <b>V{pack.version}</b>
                  <small>
                    {formatTime(pack.time)} · 本包 {pack.mode === 'full' ? Object.keys(pack.files).length : pack.changed.length} 张
                    {pack.removed.length ? ' · 移除 ' + pack.removed.length : ''}
                  </small>
                </div>
                <button
                  type="button"
                  className="loft-mini-btn"
                  disabled={!!c.busy}
                  onClick={() => void c.downloadPack(pack)}
                  aria-label={'重新下载 V' + pack.version + ' 交付包'}
                >
                  <Download size={13} />
                  重下
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="loft-tip">
          已生成的交付包长期保留：旧包可重新下载，补发包不会覆盖或改变之前保存的完整包。
        </p>
      </section>
    </div>
  )
}
