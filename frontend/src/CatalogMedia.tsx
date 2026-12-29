import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ImageOff,
  Images,
  Pin,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { useBlobImage } from './TemplateMedia'
import {
  archived,
  photo,
  price,
  prices,
  stamp,
  title,
  sourceNames,
  type HistoryItem,
  type Product,
  type Shot,
} from './catalog'
import { useCatalogRead, type Picks } from './catalogState'

export function Art({
  shot,
  history,
  reference,
  full = false,
  original = false,
  alt = '',
  className = '',
}: {
  shot?: Shot | null
  history?: HistoryItem | null
  reference?: string | null
  full?: boolean
  original?: boolean
  alt?: string
  className?: string
}) {
  const node = useRef<HTMLSpanElement>(null)
  const [visible, reveal] = useState(full)
  const [broken, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (visible || !node.current) return
    if (!window.IntersectionObserver) {
      reveal(true)
      return
    }
    const watch = new IntersectionObserver(
      ([item]) => {
        if (item.isIntersecting) {
          reveal(true)
          watch.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    watch.observe(node.current)
    return () => watch.disconnect()
  }, [visible])
  const launch = !shot && history?.launch
  const proof = launch && launch.cover ? { id: launch.cover, index: launch.index } : null
  const preview = useCatalogRead(
    visible && proof ? [proof.id, proof.index, attempt].join(':') : '',
    async () => {
      if (!proof) return ''
      const { api } = await import('./launch/api')
      const result = await api.sample(proof.id, proof.index)
      return result.image ? 'data:image/jpeg;base64,' + result.image.jpeg : ''
    },
  )
  const url = shot
    ? photo(shot, full || original)
    : history && !launch
      ? archived(history)
      : reference
        ? '/api/v1/studio-batch/sources/' + reference
        : undefined
  const item = useBlobImage(
    visible ? url : undefined,
    (shot?.ref.sha256 || history?.updated || '') + ':' + attempt,
  )
  const src = launch ? preview.data : item?.url
  const hidden =
    (launch ? !proof || !!preview.issue || preview.data === '' : !url || !!item?.error) ||
    !!(src && src === broken)
  return (
    <span className={'mc-art ' + className} ref={node}>
      {hidden ? (
        <span className="mc-fallback" role="img" aria-label={alt + ' 载入失败'}>
          <ImageOff size={18} />
          {full && (
            <>
              暂时无法载入成片
              <button className="md-secondary" onClick={() => retry(attempt + 1)}>
                重新载入
              </button>
            </>
          )}
        </span>
      ) : src ? (
        <img draggable={false} src={src} alt={alt} onError={() => fail(src)} />
      ) : (
        <span className="mc-placeholder" aria-label="正在载入图片" />
      )}
    </span>
  )
}
export function CheckPick({
  on,
  label,
  disabled,
  change,
}: {
  on: boolean
  label: string
  disabled: boolean
  change: () => void
}) {
  return (
    <button
      className="mc-check"
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      title={on ? '移出已选 · ' + label : '加入已选 · ' + label}
      disabled={disabled}
      onClick={change}
    >
      <i>{on && <Check size={14} strokeWidth={3} />}</i>
    </button>
  )
}
export function ProductTile({
  item,
  focused,
  picks,
  open,
}: {
  item: Product
  focused: boolean
  picks: Picks
  open: () => void
}) {
  const shot = item.cover
  const has = !!shot && picks.selected(shot)
  const draft = !shot && !item.latest && item.has_profile
  const amount = item.prices.length > 1 ? '多种价格' : price(item.prices[0] || '')
  return (
    <article className="mc-tile" data-focused={focused} data-picked={has}>
      <button
        className="mc-product"
        aria-label={'查看 ' + item.name + ' ' + item.skus.join(' ')}
        aria-pressed={focused}
        onClick={open}
      >
        <div className="mc-image">
          {draft && !item.reference ? (
            <span className="mc-profile-empty">
              <Images size={28} strokeWidth={1.6} /> 待补商品图
            </span>
          ) : (
            <Art shot={shot} history={item.latest} reference={item.reference} />
          )}
          {draft && item.reference && <span className="mc-pinned">参考图</span>}
          {item.pinned && (
            <span className="mc-pinned">
              <Pin size={11} strokeWidth={2.2} />
              定稿主图
            </span>
          )}
        </div>
        <div className="mc-caption">
          <div>
            <b title={item.name}>{item.name}</b>
            {amount && <em className={item.prices.length > 1 ? 'mc-amber' : ''}>{amount}</em>}
          </div>
          <div>
            <small>
              {item.skus.join(' · ') || '无 SKU'}
              {item.approved ? ' · ' + item.approved + ' 张' : draft ? ' · 仅建档' : ' · 仅历史'}
            </small>
            {item.similar ? (
              <span className="mc-amber">同名待核</span>
            ) : item.aliases > 1 ? (
              <span>已归组</span>
            ) : item.delivered > 0 ? (
              <span>已交付 {item.delivered} 次</span>
            ) : draft ? (
              <span>待上新</span>
            ) : (
              <span>{item.batches} 个批次</span>
            )}
          </div>
        </div>
      </button>
      {shot && (
        <CheckPick
          on={has}
          disabled={picks.blocked}
          label={'封面通过稿 ' + item.name + ' ' + shot.sku}
          change={() => picks.change([shot], !has)}
        />
      )}
    </article>
  )
}

export function Wait({ children }: { children: ReactNode }) {
  return (
    <div className="mc-quiet" role="status">
      <LoaderCircle size={21} className="spin" />
      {children}
    </div>
  )
}
export function ReadError({ issue, retry }: { issue: string; retry: () => void }) {
  return (
    <div className="mc-quiet" role="alert">
      <CircleAlert size={24} />
      {issue}
      <button className="md-secondary" onClick={retry}>
        <RefreshCw size={15} />
        重新读取
      </button>
    </div>
  )
}

export function Pages({
  total,
  offset,
  size,
  go,
  label,
}: {
  total: number
  offset: number
  size: number
  go: (offset: number) => void
  label: string
}) {
  if (total <= size) return null
  return (
    <nav className="mc-pages" aria-label={label + '分页'}>
      <button
        className="md-icon"
        disabled={offset === 0}
        aria-label={label + '上一页'}
        title="上一页"
        onClick={() => go(Math.max(0, offset - size))}
      >
        <ChevronLeft size={16} />
      </button>
      <span>
        {1 + Math.floor(offset / size)} / {Math.ceil(total / size)}
      </span>
      <button
        className="md-icon"
        disabled={offset + size >= total}
        aria-label={label + '下一页'}
        title="下一页"
        onClick={() => go(offset + size)}
      >
        <ChevronRight size={16} />
      </button>
    </nav>
  )
}
export function Preview({
  items,
  initial,
  picks,
  close,
  source,
}: {
  items: Shot[]
  initial: number
  picks: Picks
  close: () => void
  source: (s: Shot) => void
}) {
  const [index, seek] = useState(initial)
  const shot = items[index]
  const on = picks.selected(shot)
  return (
    <DeskDialog title="查看通过稿" close={close} className="mc-dialog mc-zoom">
      <div
        className="mc-zoom-stage"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            seek((i) =>
              Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowLeft' ? -1 : 1))),
            )
          }
        }}
      >
        <div className="mc-line mc-zoom-title">
          <div className="mc-clip">
            <h3>{title(shot)}</h3>
            <small>
              {shot.sku || '无 SKU'} · {shot.width} × {shot.height} px ·{' '}
              {price(shot.price) || '未标价'}
            </small>
          </div>
          <span className="grow" />
          <small>
            {index + 1} / {items.length}
          </small>
          <button className="md-icon" title="关闭预览" aria-label="关闭预览" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="mc-full">
          <Art shot={shot} full alt={title(shot) + ' · ' + shot.shot} />
          <button
            aria-label="上一张"
            title="上一张"
            disabled={!index}
            onClick={() => seek(index - 1)}
          >
            <ChevronLeft />
          </button>
          <button
            aria-label="下一张"
            title="下一张"
            disabled={index === items.length - 1}
            onClick={() => seek(index + 1)}
          >
            <ChevronRight />
          </button>
        </div>
        <div className="mc-line mc-zoom-info">
          <div className="mc-clip">
            <b>{shot.batch}</b>
            <small>
              {sourceNames[shot.source]} · {stamp(shot.updated, true)} · {shot.shot}
            </small>
          </div>
          <span className="grow" />
          <button className="md-secondary" disabled={!!picks.busy} onClick={() => source(shot)}>
            原选稿
          </button>
          <button
            className={on ? 'md-secondary' : 'md-primary'}
            disabled={picks.blocked}
            onClick={() => picks.change([shot], !on)}
          >
            {on ? '移出已选' : '加入已选'}
          </button>
        </div>
        {picks.issue && (
          <div role="alert" className="mc-alert">
            {picks.issue}
          </div>
        )}
      </div>
    </DeskDialog>
  )
}
export function Magnify({ shot, open }: { shot: Shot; open: () => void }) {
  return (
    <button
      className="mc-thumb"
      aria-label={'放大查看 ' + shot.batch + ' ' + shot.shot}
      title="放大查看"
      onClick={open}
    >
      <Art shot={shot} />
      <Maximize2 size={14} />
    </button>
  )
}
export function BriefProduct({ p }: { p: Product }) {
  return (
    <div className="mc-line mc-mini">
      {!p.cover && !p.latest && !p.reference ? (
        <span className="mc-art mc-profile-empty">
          <Images size={17} />
        </span>
      ) : (
        <Art shot={p.cover} history={p.latest} reference={p.reference} />
      )}
      <div className="mc-clip">
        <b>{p.name}</b>
        <small title={p.skus.join(' · ')}>{p.skus.join(' · ') || '无 SKU'}</small>
        <small>
          {p.approved ? prices(p.prices) : p.delivered ? '仅历史交付' : '已建档'} · {p.approved}{' '}
          张通过
        </small>
      </div>
    </div>
  )
}
