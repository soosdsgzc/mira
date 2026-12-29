import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GalleryHorizontalEnd,
  ListChecks,
  LoaderCircle,
  PackageOpen,
  RefreshCw,
  Search,
  SearchX,
  X,
} from 'lucide-react'
import { DeskDialog, DeskHeader } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import { Art, Pages, ReadError, Wait } from './CatalogMedia'
import { stamp, type Shot } from './catalog'
import { useCatalogRead } from './catalogState'
import { finalApi, homeFinal, pageSize, statusText, type FinalSummary, type Query } from './finals'
import { useFinalEditor } from './finalState'
import { Board, Gallery, StateLabel } from './FinalBoard'
import './catalog.css'
import './finals.css'

type Confirm = { title: string; note: string; label: string; proceed: () => void }
function original(win: DeskProps['win']) {
  const uid = win.finalUnit || new URL(location.href).searchParams.get('unit') || ''
  return /^[a-f0-9]{32}$/.test(uid) ? uid : ''
}
function Product({
  item: s,
  active,
  disabled,
  order,
  select,
  choose,
}: {
  item: FinalSummary
  active: boolean
  disabled: boolean
  order: number
  select: () => void
  choose: () => void
}) {
  return (
    <article className="mf-product" data-active={active}>
      <button
        className="mf-item"
        disabled={disabled}
        onClick={choose}
        aria-label={'查看 ' + s.sku + ' ' + s.name}
        aria-pressed={active}
      >
        <Art shot={s.cover} />
        <span className="mf-info">
          <span className="mf-name" title={s.name}>
            {s.name}
          </span>
          <small title={s.sku}>{s.sku}</small>
          <span className="mf-row">
            <StateLabel state={s.state} />
            <small>{s.count ? s.count + ' 张' : s.approved + ' 张通过'}</small>
          </span>
        </span>
      </button>
      {(s.state === 'ready' || order > 0) && (
        <button
          className="mf-tick"
          role="checkbox"
          disabled={disabled}
          aria-label={'选入交付 ' + s.sku}
          aria-checked={!!order}
          title={order ? '交付顺序 ' + order + ' · 点击取消' : '选入跨商品交付'}
          onClick={select}
        >
          {order > 0 && <span>{order}</span>}
        </button>
      )}
    </article>
  )
}
function ConfirmEdit({ prompt, close }: { prompt: Confirm; close: () => void }) {
  return (
    <DeskDialog title={prompt.title} close={close} className="mc-dialog mf-confirm" small>
      <h2>{prompt.title}</h2>
      <p>{prompt.note}</p>
      <div className="mf-row">
        <button className="md-secondary" onClick={close}>
          取消
        </button>
        <button
          className="md-primary"
          onClick={() => {
            close()
            prompt.proceed()
          }}
        >
          {prompt.label}
        </button>
      </div>
    </DeskDialog>
  )
}
const filters = ['all', 'open', 'ready', 'review'] as const
export default function FinalWorkspace({ s, win }: DeskProps) {
  const [query, set] = useState<Query>(() => ({ ...homeFinal, focus: original(win) || undefined }))
  const [active, choose] = useState(() => original(win))
  const [keep, select] = useState<FinalSummary[]>([])
  const [prompt, ask] = useState<Confirm>()
  const [basket, show] = useState(false)
  const [expanded, expand] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const {
    data: page,
    issue,
    retry,
  } = useCatalogRead(JSON.stringify(query), () => finalApi.search(query), query.query ? 160 : 0)
  const e = useFinalEditor(active, saved, (selectionId, finalUnit) =>
    s.showWork({
      view: 'delivery',
      selectionId,
      sourceRevision: 1,
      fromFinals: true,
      finalUnit,
      catalogId: win.catalogId,
    }),
  )
  const item = e.item
  const busy = !!e.busy
  const batch = !!keep.length
  const target = batch ? keep : item?.state === 'ready' ? [item] : []
  const total = target.reduce((n, p) => n + p.count, 0)
  const changed = keep.some((p) => {
    const latest = item?.id === p.id ? item : page?.items.find((s) => p.id === s.id)
    return !!latest && (latest.state !== 'ready' || latest.revision !== p.revision)
  })
  const exceeded = total > (page?.limit || 360)
  const go =
    !!target.length && !changed && !exceeded && !e.dirty && !busy && !e.pending && !e.conflict
  function selectRow(row: FinalSummary) {
    if (busy) return
    select((prev) =>
      prev.some((p) => p.id === row.id) ? prev.filter((p) => p.id !== row.id) : [...prev, row],
    )
  }
  function saved(row: FinalSummary) {
    select((prev) =>
      row.state === 'ready'
        ? prev.map((p) => (p.id === row.id ? row : p))
        : prev.filter((p) => p.id !== row.id),
    )
    if (!row.approved && !row.count) choose('')
    set((q) => ({
      ...q,
      focus: row.id,
      filter: q.filter === 'all' || q.filter === row.state ? q.filter : 'all',
    }))
    retry()
  }
  function guard(proceed: () => void) {
    if (busy) return
    if (!e.dirty) return proceed()
    ask({
      title: '放弃未保存的调整？',
      note: '本次调整尚未保存。离开后将恢复上一次保存的顺序。',
      label: '放弃调整',
      proceed,
    })
  }
  const back = () =>
    guard(() => s.showWork({ view: 'catalog', catalogId: active || win.catalogId }))
  function refresh(clear = false) {
    guard(() => {
      if (clear) select([])
      e.refresh()
      set((q) => ({ ...q, focus: active || undefined }))
      retry()
    })
  }
  function filter(patch: Partial<Query>) {
    if (busy) return
    set((q) => ({ ...q, focus: undefined, offset: 0, ...patch }))
    if (!e.dirty) {
      e.reset()
      choose('')
    }
  }
  function activate(id: string) {
    if (id === active) {
      expand(false)
      return
    }
    guard(() => {
      e.reset()
      choose(id)
      expand(false)
    })
  }
  function release() {
    ask({
      title: '解除这套定稿？',
      note: '移除 ' + item?.sku + ' 的主图标记和副图顺序。通过稿、原图与已完成的交付包都会保留。',
      label: '解除定稿',
      proceed: () => void e.save(true),
    })
  }
  function source(shot: Shot) {
    guard(() =>
      s.showWork({
        view: 'selection',
        selectionId: shot.ref.selection_id,
        focusId: shot.ref.candidate_id,
        fromCatalog: true,
        fromFinals: true,
        finalUnit: active,
        catalogId: win.catalogId,
      }),
    )
  }
  function priceBook() {
    guard(() =>
      s.showWork({
        view: 'pricing',
        priceQuery: item?.sku,
        fromFinals: true,
        finalUnit: active,
        catalogId: win.catalogId,
      }),
    )
  }
  useEffect(() => {
    if (page && !active && page.items.length) choose(page.focus || page.items[0].id)
    list.current?.scrollTo?.({ top: 0 })
    if (page?.focus)
      list.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [page, active === ''])
  useEffect(() => {
    const url = new URL(location.href)
    url.searchParams.set('home', 'finals')
    if (active) url.searchParams.set('unit', active)
    else url.searchParams.delete('unit')
    history.replaceState(history.state, '', url.href)
    return () => {
      const now = new URL(location.href)
      if (now.searchParams.get('home') === 'finals') {
        now.searchParams.set('home', '')
        now.searchParams.delete('unit')
        history.replaceState(history.state, '', now.href)
      }
    }
  }, [active])
  useEffect(() => {
    function shortcut(ev: KeyboardEvent) {
      if (!(ev.metaKey || ev.ctrlKey) || ev.isComposing || ev.altKey) return
      if (
        !input.current?.closest('dialog')?.matches(':modal') ||
        input.current.closest('dialog')?.querySelector('dialog[open]')
      )
        return
      const key = ev.key.toLowerCase()
      if (key === 'k') {
        ev.preventDefault()
        expand(true)
        requestAnimationFrame(() => {
          input.current?.focus()
          input.current?.select()
        })
      }
      if (key === 's') {
        ev.preventDefault()
        if (e.canSave) void e.save()
      }
      if (key === 'z' && !(ev.target instanceof HTMLInputElement)) {
        ev.preventDefault()
        e.step(ev.shiftKey)
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [e])
  const empty = page && !page.counts.all && !query.query.trim()
  const editorLabel = e.invalid
    ? e.invalid + ' 张待处理'
    : e.dirty
      ? '顺序未保存'
      : item?.state === 'review'
        ? '待复核'
        : e.notice || (item?.count ? '已保存 · ' + stamp(item.updated) : '请选择主图')
  return (
    <DeskDialog title="商品定稿" close={back} className="mc-dialog mf-work">
      <DeskHeader title="商品定稿" close={back} disabled={busy}>
        <button
          className="md-soft mf-toggle"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ListChecks size={16} />
          {expanded ? '编辑区' : '选商品'}
        </button>
        <button
          className="md-icon"
          aria-label="刷新定稿"
          title="重新读取定稿与价格"
          onClick={() => refresh()}
          disabled={busy}
        >
          <RefreshCw size={16} />
        </button>
        <button className="md-secondary mf-back" onClick={back} disabled={busy}>
          商品中心
          <ChevronRight size={14} />
        </button>
      </DeskHeader>
      <div className="mf-body" data-list={expanded || !active}>
        <aside className="mf-sidebar" aria-label="按 SKU 选商品">
          <div className="mf-row mf-sidebar-title">
            <h3>
              商品 <span>{page?.counts.all ?? '–'}</span>
            </h3>
            {batch ? (
              <button className="mc-link" disabled={busy} onClick={() => select([])}>
                清空勾选
              </button>
            ) : (
              <small>勾选可批量交付</small>
            )}
          </div>
          <div className="mf-row mc-search">
            <Search size={16} />
            <input
              ref={input}
              placeholder="搜索 SKU、商品名"
              aria-label="搜索 SKU、商品名"
              maxLength={300}
              value={query.query}
              readOnly={busy}
              onChange={(ev) => filter({ query: ev.target.value })}
              onKeyDown={(ev) => {
                if (ev.key === 'Escape' && query.query && !ev.nativeEvent.isComposing) {
                  ev.preventDefault()
                  filter({ query: '' })
                }
              }}
            />
            {query.query ? (
              <button aria-label="清除搜索" onClick={() => filter({ query: '' })}>
                <X size={14} />
              </button>
            ) : (
              <kbd>⌘ K</kbd>
            )}
          </div>
          <nav className="mf-filters" aria-label="定稿筛选">
            {filters.map((k) => (
              <button
                key={k}
                aria-pressed={query.filter === k}
                disabled={busy}
                onClick={() => filter({ filter: k })}
              >
                {k === 'all' ? '全部' : statusText[k]}
                {k === 'review' && !!page?.counts.review && <i>{page.counts.review}</i>}
              </button>
            ))}
          </nav>
          <div className="mf-list" ref={list}>
            {issue ? (
              <ReadError issue={issue} retry={retry} />
            ) : !page ? (
              <Wait>正在读取商品</Wait>
            ) : !page.items.length ? (
              <div className="mc-quiet">
                <SearchX size={24} />
                {empty ? '没有带 SKU 的通过稿' : '没有符合条件的商品'}
                {!empty && (
                  <button className="md-soft" onClick={() => filter(homeFinal)}>
                    查看全部
                  </button>
                )}
              </div>
            ) : (
              page.items.map((p) => (
                <Product
                  key={p.id}
                  item={item?.id === p.id ? item : p}
                  active={active === p.id}
                  disabled={busy}
                  order={keep.findIndex((s) => s.id === p.id) + 1}
                  select={() => selectRow(p)}
                  choose={() => activate(p.id)}
                />
              ))
            )}
          </div>
          {page && (
            <Pages
              total={page.total}
              size={pageSize}
              offset={page.offset}
              go={(offset) => filter({ offset })}
              label="商品"
            />
          )}
        </aside>
        {item ? (
          <div className="mf-board">
            <Board key={item.id} edit={e} source={source} priceBook={priceBook} />
            <Gallery edit={e} />
          </div>
        ) : (
          <div className="mf-board mf-idle">
            {e.loadError ? (
              <ReadError issue={e.loadError} retry={() => refresh()} />
            ) : active || (!page && !issue) ? (
              <Wait>正在整理图稿</Wait>
            ) : (
              <div className="mc-quiet">
                <GalleryHorizontalEnd size={32} />
                <h3>{empty ? '先通过一张有 SKU 的图' : '请选择一件商品'}</h3>
                <span>
                  {empty
                    ? '定稿按完整 SKU 保存。没有 SKU 的图片仍可从商品中心交付。'
                    : '选定主图后，可以添加副图、调整顺序，再按顺序交付。'}
                </span>
                <button className="md-secondary" onClick={back}>
                  返回商品中心
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {(e.issue || e.conflict || changed || e.pending || exceeded) && (
        <div className="mf-row mf-alert" role="alert">
          <CircleAlert size={16} />
          <span>
            {e.issue ||
              (e.pending
                ? '上次交付请求尚未确认，可以继续读取。'
                : exceeded
                  ? '超过单次 ' + page?.limit + ' 张上限，请分批交付。'
                  : changed
                    ? '勾选的商品已有变动，请取消勾选后重新核对。'
                    : '资料已变动，请刷新后再操作。')}
          </span>
          {e.pending ? (
            <>
              <button disabled={busy || e.dirty} onClick={() => void e.deliver([], true)}>
                继续交付
              </button>
              <button disabled={busy} onClick={e.abandon}>
                放弃请求
              </button>
            </>
          ) : e.conflict || changed || exceeded ? (
            <button disabled={busy} onClick={() => refresh(batch)}>
              {batch ? '清空勾选并刷新' : '刷新核对'}
            </button>
          ) : (
            <button aria-label="关闭提示" onClick={e.dismiss}>
              <X size={15} />
            </button>
          )}
        </div>
      )}
      <footer className="mf-footer mf-row">
        <div className="mf-row mf-save-note" role="status">
          {busy ? (
            <>
              <LoaderCircle className="spin" size={16} />
              {e.busy}
            </>
          ) : item ? (
            <>
              {e.invalid || (!e.dirty && item.state === 'review') ? (
                <CircleAlert size={16} />
              ) : e.dirty ? (
                <i />
              ) : item.count ? (
                <CircleCheck size={16} />
              ) : (
                <GalleryHorizontalEnd size={16} />
              )}
              <span>{editorLabel}</span>
            </>
          ) : (
            <span>仅在本机保存</span>
          )}
        </div>
        {!!item?.count && (
          <button className="mf-release" disabled={busy} onClick={release}>
            解除定稿
          </button>
        )}
        <span className="grow" />
        {batch && (
          <button className="mc-link mf-basket" onClick={() => show(true)} disabled={busy}>
            <CheckCheck size={16} />
            已选 {keep.length} 件 · {total} 张
          </button>
        )}
        {item && (
          <button
            className={e.canSave ? 'md-primary' : 'md-secondary'}
            disabled={!e.canSave}
            aria-label={item.state === 'review' ? '复核并保存' : '保存定稿'}
            title={(item.state === 'review' ? '复核并保存' : '保存定稿') + ' ⌘ S'}
            onClick={() => void e.save()}
          >
            <Check size={16} />
            {item.state === 'review' ? '复核并保存' : '保存定稿'}
          </button>
        )}
        <button
          className={go ? 'md-primary' : 'md-secondary'}
          disabled={!go}
          aria-label={batch ? '交付所选' : '按定稿交付'}
          onClick={() => void e.deliver(target)}
          title={
            e.dirty
              ? '请先保存调整'
              : batch
                ? '按勾选顺序交付整套定稿'
                : '按主图、副图顺序选择交付规格'
          }
        >
          <PackageOpen size={16} />
          {batch ? '交付所选' : '按定稿交付'}
          <ArrowRight size={15} />
        </button>
      </footer>
      {prompt && <ConfirmEdit prompt={prompt} close={() => ask(undefined)} />}
      {basket && (
        <DeskDialog
          title="所选商品"
          close={() => show(false)}
          small
          className="mc-dialog mf-confirm mf-picked"
        >
          <h2>所选商品 · {keep.length} 件</h2>
          <p>按勾选顺序交付，每件商品的主图排在副图之前。</p>
          <ol>
            {keep.map((p, n) => (
              <li key={p.id} className="mf-row">
                <small>{n + 1}</small>
                <Art shot={p.cover} />
                <div className="mc-clip">
                  <b>{p.name}</b>
                  <small>
                    {p.sku} · {p.count} 张
                  </small>
                </div>
                <button
                  className="md-icon"
                  aria-label={'取消勾选 ' + p.sku}
                  onClick={() => {
                    selectRow(p)
                    if (keep.length === 1) show(false)
                  }}
                >
                  <X size={15} />
                </button>
              </li>
            ))}
          </ol>
          <div className="mf-row">
            <button className="md-primary" onClick={() => show(false)}>
              返回定稿
            </button>
          </div>
        </DeskDialog>
      )}
    </DeskDialog>
  )
}
