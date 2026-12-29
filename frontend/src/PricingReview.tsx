import { useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CopyPlus,
  LoaderCircle,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { Art } from './CatalogMedia'
import { identity, price, stamp, title, type Shot } from './catalog'
import type { PricingList } from './pricingState'
import type { PriceCheck } from './priceCheck'

export function PricingZoom({
  items,
  initial,
  close,
}: {
  items: { shot: Shot; check: PriceCheck }[]
  initial: number
  close: () => void
}) {
  const [index, set] = useState(initial)
  const { shot, check } = items[index]
  const prev = () => set((v) => Math.max(0, v - 1))
  const next = () => set((v) => Math.min(items.length - 1, v + 1))
  return (
    <DeskDialog title="放大核对价格" className="mc-dialog pr-zoom" close={close}>
      <div
        className="pr-loupe"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') {
            next()
            e.preventDefault()
          }
          if (e.key === 'ArrowLeft') {
            prev()
            e.preventDefault()
          }
        }}
      >
        <header className="mc-line pr-modal-head">
          <div className="mc-clip">
            <b>
              {title(shot)} · {shot.sku || '无 SKU'}
            </b>
            <small>
              {shot.batch} · {shot.shot} · {shot.width} × {shot.height} px
            </small>
          </div>
          <span className="grow" />
          <small>
            {index + 1} / {items.length}
          </small>
          <button className="md-icon" aria-label="关闭大图" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="pr-zoom-body">
          <button
            className="md-icon"
            aria-label="上一张通过稿"
            disabled={index === 0}
            onClick={prev}
          >
            <ChevronLeft size={18} />
          </button>
          <Art full shot={shot} key={identity(shot.ref)} alt={title(shot) + ' 原稿'} />
          <button
            className="md-icon"
            aria-label="下一张通过稿"
            disabled={index === items.length - 1}
            onClick={next}
          >
            <ChevronRight size={18} />
          </button>
        </div>
        <footer className="mc-line pr-zoom-info">
          <b>本稿 {price(check.current) || '未标价'}</b>
          <ArrowRight size={16} />
          <b>目标 {check.target || '未设置'}</b>
          <small>{check.reason || check.difference || '已一致'}</small>
        </footer>
      </div>
    </DeskDialog>
  )
}
export function PickIssue({
  p,
  refresh,
  outdated = false,
}: {
  p: PricingList
  refresh: () => void
  outdated?: boolean
}) {
  if (p.pending && !p.busy)
    return (
      <div role="alert" className="mc-alert mc-line pr-risk">
        <span>上次提交结果待确认。将先查找原任务，再按原编号继续。</span>
        <button onClick={() => void p.submit()}>找回改价副本</button>
      </div>
    )
  if (!p.issue && !outdated) return null
  return (
    <div role="alert" className="mc-alert mc-line pr-risk">
      <span>{p.issue || '另一窗口刚刚更新了目标价，请重新读取后再选择。'}</span>
      {p.failed && (
        <button disabled={!!p.busy} onClick={p.retry}>
          重试保存
        </button>
      )}
      {p.blocked || p.failed || outdated ? (
        <button disabled={!!p.busy} onClick={refresh}>
          <RefreshCw size={14} />
          重新读取
        </button>
      ) : (
        <button aria-label="关闭提示" onClick={p.clear}>
          <X size={16} />
        </button>
      )}
    </div>
  )
}

export function PricingReview({
  p,
  reopen,
  refresh,
  close,
  outdated,
}: {
  p: PricingList
  refresh: () => void
  reopen: () => void
  close: () => void
  outdated: boolean
}) {
  const [zoom, show] = useState<number>()
  const last = p.data?.latest
  const previous = last && last.proof === p.data?.proof ? last : undefined
  const running = previous?.status === 'queued' || previous?.status === 'running'
  const count = new Set(p.lines.map((l) => l.item.sku)).size
  const exit = () => {
    if (!p.busy) close()
  }
  return (
    <DeskDialog title="核对改价清单" className="mc-dialog pr-modal pr-review" close={exit}>
      <header className="mc-line pr-modal-head">
        <h2>核对改价清单</h2>
        <span className="grow" />
        <button className="md-icon" disabled={!!p.busy} aria-label="关闭清单" onClick={exit}>
          <X size={18} />
        </button>
      </header>
      <div className="pr-review-top">
        <div className="pr-intro">
          <h3>
            {count} 个 SKU · {p.lines.length} 张通过稿
          </h3>
          <p>
            只替换可编辑的价格层。请核对包装、贴纸和图片里的其他价格。原稿和旧包都会保留，副本需重新选稿。
          </p>
        </div>
        {previous && !p.missing && (
          <div className="mc-line pr-resume">
            <span>
              {running
                ? '这份清单正在生成副本'
                : previous.status === 'succeeded'
                  ? '这份清单已经生成过副本。原稿仍会显示在待改价列表。'
                  : '上次改价没有完成，原稿已保留。'}
            </span>
            <button disabled={!!p.busy} onClick={reopen}>
              {previous.status === 'succeeded' ? '打开已有副本' : '查看任务'}
            </button>
          </div>
        )}
        {!!p.missing && (
          <div className="mc-line pr-stale">
            <CircleAlert size={16} />
            <span>{p.missing} 张已失效，请移除后重新勾选。</span>
            <button
              disabled={p.disabled}
              onClick={() => p.replace(p.lines.filter((i) => i.valid).map((i) => i.ref))}
            >
              移除失效项
            </button>
          </div>
        )}
      </div>
      <div className="pr-basket">
        {p.lines.length ? (
          <div className="pr-reviewed pr-th">
            <span>原稿 / 批次</span>
            <span>本稿价格</span>
            <span>目标价</span>
            <span>差额</span>
            <span />
          </div>
        ) : (
          <div className="mc-quiet">清单还没有通过稿</div>
        )}
        {p.lines.map(({ item: s, check: c, valid }, i) => (
          <div className="pr-reviewed" key={identity(s.ref)} data-invalid={!valid}>
            <button
              className="pr-review-item"
              title="查看原稿"
              disabled={!valid}
              onClick={() => show(i)}
            >
              <Art shot={s} />
              <div className="mc-clip">
                <b>
                  {s.sku} · {title(s)}
                </b>
                <small>
                  {s.batch} · {s.shot}
                </small>
                <small>{valid ? stamp(s.updated) : '已失效 · 目标价、原稿或文件已变化'}</small>
              </div>
            </button>
            <span>{price(c.current)}</span>
            <strong>{c.target}</strong>
            <span>{c.difference}</span>
            <button
              className="md-icon"
              disabled={p.disabled}
              aria-label={'移出清单 ' + s.sku + ' ' + s.batch}
              onClick={() => p.select([s], false)}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>
      <PickIssue p={p} refresh={refresh} outdated={outdated} />
      <footer className="mc-line pr-modal-foot">
        <button
          className="mc-link"
          disabled={p.disabled || !p.lines.length}
          onClick={() => p.replace([])}
        >
          清空选择
        </button>
        <span className="grow" />
        <button className="md-secondary" onClick={exit} disabled={!!p.busy}>
          返回
        </button>
        <button
          className="md-primary"
          disabled={p.disabled || !!p.missing || !p.lines.length || outdated || running}
          onClick={() => void p.submit()}
        >
          {p.busy ? (
            <>
              <LoaderCircle size={16} className="spin" />
              {p.busy}
            </>
          ) : (
            <>
              <CopyPlus size={17} />
              {previous?.status === 'succeeded' ? '再生成一份' : '生成改价副本'}
            </>
          )}
        </button>
      </footer>
      {zoom !== undefined && p.lines[zoom] && (
        <PricingZoom
          items={p.lines.map((l) => ({ shot: l.item, check: l.check }))}
          initial={zoom}
          close={() => show(undefined)}
        />
      )}
    </DeskDialog>
  )
}
