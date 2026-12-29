import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Equal,
  FileUp,
  History,
  Info,
  ListChecks,
  Layers3,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Tag,
  X,
} from 'lucide-react'
import { DeskDialog, DeskHeader } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import { Art, CheckPick, Pages, ReadError, Wait } from './CatalogMedia'
import { useCatalogRead } from './catalogState'
import { identity, price, stamp, sourceNames, type Shot } from './catalog'
import {
  pricingApi,
  emptySearch,
  rowKey,
  rowTitle,
  PRICING_PAGE,
  type PricePage,
  type PriceRow,
  type PriceFilter,
  type PriceSearch,
} from './pricing'
import { usePricePicks, type PricingList } from './pricingState'
import PricingEditor from './PricingEditor'
import { PickIssue, PricingReview, PricingZoom } from './PricingReview'
import './catalog.css'
import './pricing.css'

const filters: [PriceFilter, string][] = [
  ['all', '全部'],
  ['change', '待改价'],
  ['manual', '需核对'],
  ['matched', '已一致'],
  ['unset', '未设价'],
  ['archived', '仅目标价'],
]
const labels = {
  change: '待改价',
  manual: '需核对',
  matched: '已一致',
  unset: '未设价',
  archived: '仅目标价',
}
function Status({ row: { check: c } }: { row: PriceRow }) {
  const Icon = {
    change: Tag,
    manual: CircleAlert,
    matched: CircleCheck,
    unset: Minus,
    archived: Info,
  }[c.state]
  return (
    <span className="pr-state" data-state={c.state} title={c.reason || labels[c.state]}>
      <Icon size={13} />
      {labels[c.state]}
    </span>
  )
}

type PriceTitleProps = {
  row: PriceRow
  edit: () => void
  zoom: () => void
  back: () => void
  source: (s: Shot) => void
  disabled: boolean
  editDisabled: boolean
}
function Inspector({ row, edit, zoom, back, source, disabled, editDisabled }: PriceTitleProps) {
  const { shot: s, check: c } = row
  return (
    <aside className="pr-side" aria-label="核价详情">
      <div className="mc-line pr-side-title">
        <button className="md-icon pr-back" onClick={back} aria-label="返回核价列表">
          <ArrowLeft size={17} />
        </button>
        <div className="mc-clip">
          <h2 title={rowTitle(row)}>{rowTitle(row)}</h2>
          <small title={row.sku}>
            {row.sku || '无 SKU'}
            {s?.language && ' · ' + s.language}
            {s?.color && ' · ' + s.color}
          </small>
        </div>
        <span className="grow" />
        <Status row={row} />
      </div>
      {s ? (
        <button className="pr-picture" aria-label="放大查看原稿" onClick={zoom}>
          <Art shot={s} original key={identity(s.ref)} alt={rowTitle(row) + ' 通过稿'} />
          <span className="pr-expand">
            <Maximize2 size={16} />
          </span>
        </button>
      ) : (
        <div className="pr-picture pr-no-piece">
          <Tag size={32} />
          <span>暂无有效通过稿</span>
        </div>
      )}
      {s && (
        <div className="mc-line pr-origin">
          <div className="mc-clip">
            <b title={s.batch}>{s.batch}</b>
            <small title={sourceNames[s.source] + ' · ' + stamp(s.updated, true)}>
              {s.shot} · {s.width} × {s.height} px
            </small>
          </div>
          <span className="grow" />
          <button className="mc-link" disabled={disabled} onClick={() => source(s)}>
            原选稿
            <ArrowUpRight size={14} />
          </button>
        </div>
      )}
      <section className="pr-set">
        <div className="pr-current">
          <div>
            <small>本稿价格</small>
            <b title={c.current}>{price(c.current) || '—'}</b>
          </div>
          <div>
            <small>目标价</small>
            <b>{c.target || '未设置'}</b>
          </div>
          <div>
            <small>差额</small>
            <b>{c.difference || (c.state === 'matched' ? '0' : '—')}</b>
          </div>
        </div>
        {row.editable_target && (
          <button
            className={c.target ? 'md-secondary' : 'md-soft'}
            onClick={edit}
            disabled={editDisabled}
          >
            {c.target ? (
              <>
                <Pencil size={14} />
                修改目标价
              </>
            ) : (
              <>
                <Plus size={16} />
                设置目标价
              </>
            )}
          </button>
        )}
        <p className="pr-explain" data-state={c.state}>
          {c.state === 'manual' ? <CircleAlert size={15} /> : <Info size={15} />}
          {c.reason ||
            (c.target
              ? '只核对可编辑价格层，包装和照片中的价格请人工核对。'
              : '设置后，将核对所有批次中这个 SKU 的通过稿。')}
        </p>
      </section>
    </aside>
  )
}

function PriceLine({
  row,
  active,
  choose,
  edit,
  disabled,
  p,
}: {
  row: PriceRow
  active: boolean
  choose: () => void
  edit: () => void
  disabled: boolean
  p: PricingList
}) {
  const { shot: s, check: c } = row
  const on = !!s && p.selected(s)
  const info = rowTitle(row) + ' ' + row.sku + ' ' + (s?.batch || '')
  const differenceLabel = c.difference
    ? `差额 ${c.difference}`
    : c.state === 'matched'
      ? '差额 已一致'
      : '差额 —'
  return (
    <article className="pr-row" data-active={active} data-on={on} data-state={c.state}>
      {s && c.state === 'change' ? (
        <CheckPick
          label={'勾选 ' + info}
          on={on}
          disabled={disabled}
          change={() => p.select([s], !on)}
        />
      ) : (
        <span className="pr-pass" aria-hidden="true">
          {c.state === 'matched' ? <Check size={15} /> : <Minus size={12} />}
        </span>
      )}
      <button
        className="pr-entry"
        aria-pressed={active}
        aria-label={'查看 ' + info}
        onClick={choose}
      >
        {s ? (
          <Art shot={s} />
        ) : (
          <span className="pr-archive">
            <Tag size={17} />
          </span>
        )}
        <span className="mc-clip">
          <b title={rowTitle(row)}>{rowTitle(row)}</b>
          <small title={row.sku}>
            {row.sku || '无 SKU'}
            {s?.language && ' · ' + s.language}
          </small>
          <small className="pr-short">{s?.batch || '仅保留目标价'}</small>
        </span>
      </button>
      <button className="pr-batch mc-clip" tabIndex={-1} onClick={choose}>
        <span title={s?.batch}>{s?.batch || '—'}</span>
        <small title={s ? s.shot + ' · ' + stamp(s.updated, true) : undefined}>
          {s ? (s.shot.length > 7 ? s.shot : s.shot + ' · ' + stamp(s.updated)) : '无通过稿'}
        </small>
      </button>
      <button
        className="pr-price"
        aria-label={'本稿价格 ' + (c.current || '未标价')}
        tabIndex={-1}
        onClick={choose}
      >
        <span title={c.current}>{price(c.current) || '—'}</span>
      </button>
      <button
        className="pr-target"
        disabled={!row.editable_target || disabled}
        aria-label={(c.target ? '修改' : '设置') + '目标价 ' + row.sku + ' ' + (s?.batch || '')}
        onClick={edit}
      >
        {c.target ? (
          <>
            <span title={c.target}>{c.target}</span>
            <Pencil size={12} />
          </>
        ) : row.editable_target ? (
          <>
            <Plus size={13} />
            设价
          </>
        ) : (
          '—'
        )}
      </button>
      <button
        className="pr-difference"
        tabIndex={-1}
        onClick={choose}
        title={c.reason || c.difference}
        aria-label={`${differenceLabel} ${info}`.trim()}
      >
        <span>{c.difference || (c.state === 'matched' ? <Equal size={15} /> : '—')}</span>
      </button>
      <button
        className="pr-status"
        aria-label={labels[c.state] + ' ' + info}
        onClick={choose}
        tabIndex={-1}
      >
        <Status row={row} />
        <ChevronRight size={14} />
      </button>
    </article>
  )
}
function Grid({
  page,
  current,
  p,
  choose,
  edit,
  disabled,
}: {
  page: PricePage
  current?: PriceRow
  p: PricingList
  choose: (r: PriceRow) => void
  edit: (r: PriceRow) => void
  disabled: boolean
}) {
  const eligible = page.items.flatMap((r) => (r.shot && r.check.state === 'change' ? [r.shot] : []))
  const all = !!eligible.length && eligible.every(p.selected)
  return (
    <div className="pr-table">
      <div className="pr-row pr-th">
        <CheckPick
          label="全选本页待改价稿件"
          on={all}
          disabled={disabled || !eligible.length}
          change={() => p.select(eligible, !all)}
        />
        <span>商品 / SKU</span>
        <span className="pr-batch">来源批次</span>
        <span>本稿价格</span>
        <span>目标价</span>
        <span>差额</span>
        <span>核价结果</span>
      </div>
      {page.items.map((r) => (
        <PriceLine
          key={rowKey(r)}
          row={r}
          active={current === r}
          p={p}
          disabled={disabled}
          choose={() => choose(r)}
          edit={() => edit(r)}
        />
      ))}
    </div>
  )
}
type Edit = { row?: PriceRow; page: PricePage }
export default function PricingWorkspace({ s, win }: DeskProps) {
  const [search, set] = useState<PriceSearch>(() => ({
    ...emptySearch,
    query: win.priceQuery || '',
  }))
  const [focus, seek] = useState('')
  const [detail, expand] = useState(false)
  const [editing, edit] = useState<Edit>()
  const [zoom, show] = useState(false)
  const [review, inspect] = useState(false)
  const [note, tell] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const key = JSON.stringify(search)
  const {
    data: page,
    issue,
    retry,
  } = useCatalogRead(key, () => pricingApi.query(search), search.query ? 165 : 0)
  const link = {
    fromCatalog: true,
    fromPricing: true,
    catalogId: win.catalogId,
    priceQuery: search.query,
    deliveryId: win.deliveryId,
  }
  const p = usePricePicks((r) => s.showWork({ view: 'campaign', catalogJobId: r.id, ...link }))
  const current = page?.items.find((r) => rowKey(r) === focus) || page?.items[0]
  const shots = page?.items.flatMap((r) => (r.shot ? [{ shot: r.shot, check: r.check }] : [])) ?? []
  const stale = !!(page && p.data && p.data.price_revision !== page.revision)
  const busy = !!p.busy
  const disabled = p.disabled || stale
  const empty = !!(page && !page.counts.all && !search.query.trim() && !page.targets)
  const count = p.lines.length
  const latest = p.data?.latest
  const reopen = () => {
    if (!busy && latest) s.showWork({ view: 'campaign', catalogJobId: latest.id, ...link })
  }
  function catalog() {
    if (busy) return
    if (win.fromLaunch)
      s.showWork({view:'launch',launchPlan:win.launchPlan,launchUnit:win.launchUnit,launchPane:win.launchPane})
    else if (win.fromFinals)
      s.showWork({view:'finals',finalUnit:win.finalUnit,catalogId:win.catalogId})
    else if (win.deliveryId)
      s.showWork({ view: 'delivery', deliveryId: win.deliveryId, catalogId: win.catalogId })
    else s.showWork({ view: 'catalog', catalogId: win.catalogId })
  }
  function source(shot: Shot) {
    s.showWork({
      view: 'selection',
      selectionId: shot.ref.selection_id,
      focusId: shot.ref.candidate_id,
      ...link,
    })
  }
  function update(change: Partial<PriceSearch>) {
    set((prev) => ({ ...prev, offset: 0, ...change }))
    seek('')
    expand(false)
    show(false)
  }
  function refresh() {
    if (busy) return
    void p.reload()
    retry()
    show(false)
  }
  function saved(message: string, sku?: string) {
    edit(undefined)
    if (!sku) update(emptySearch)
    else if (search.filter !== 'all') update({ filter: 'all', query: sku })
    refresh()
    tell(message)
  }
  function begin(row?: PriceRow) {
    if (!page || disabled) return
    if (row) seek(rowKey(row))
    edit({ row, page })
  }
  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => tell(''), 3800)
    return () => window.clearTimeout(timer)
  }, [note])
  useEffect(() => {
    if (page && search.offset > 0 && search.offset >= page.total)
      update({ offset: Math.max(0, Math.ceil(page.total / PRICING_PAGE) - 1) * PRICING_PAGE })
  }, [page, search.offset])
  useEffect(() => {
    scroll.current?.scrollTo?.({ top: 0 })
  }, [key])
  useEffect(() => {
    if (page && focus)
      scroll.current?.querySelector('[data-active=true]')?.scrollIntoView?.({ block: 'nearest' })
  }, [page, focus])
  useEffect(() => {
    const url = new URL(location.href)
    url.searchParams.set('home', 'pricing')
    url.searchParams.delete('product')
    history.replaceState(history.state, '', url.href)
    const shortcut = (e: KeyboardEvent) => {
      const dialog = input.current?.closest('dialog')
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        dialog?.matches(':modal') &&
        !dialog.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => {
      window.removeEventListener('keydown', shortcut, true)
      const url = new URL(location.href)
      if (url.searchParams.get('home') === 'pricing') {
        url.searchParams.set('home', '')
        history.replaceState(history.state, '', url.href)
      }
    }
  }, [])

  return (
    <DeskDialog title="商品核价" close={catalog} className="mc-dialog mc-work pr-work">
      <DeskHeader title="商品核价" close={catalog} disabled={busy}>
        <div className="mc-line mc-search">
          <Search size={17} />
          <input
            ref={input}
            aria-label="搜索 SKU、商品或批次"
            placeholder="搜索 SKU、商品或批次"
            autoComplete="off"
            maxLength={300}
            value={search.query}
            onChange={(e) => update({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && search.query) {
                e.preventDefault()
                update({ query: '' })
              }
            }}
          />
          {search.query ? (
            <button
              aria-label="清除搜索"
              onClick={() => {
                update({ query: '' })
                input.current?.focus()
              }}
            >
              <X size={15} />
            </button>
          ) : (
            <kbd>⌘ K</kbd>
          )}
        </div>
        <button
          className="md-icon"
          aria-label="刷新价格和清单"
          title="刷新价格和清单"
          onClick={refresh}
          disabled={busy}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="md-secondary"
          onClick={() => begin()}
          disabled={!page || disabled || empty}
        >
          <FileUp size={16} />
          导入价格表
        </button>
        <button className="md-soft pr-launch" disabled={busy} aria-label="图文联动改稿"
          title="打开批量上新，核对这件商品在文案、详情页和图上的价格"
          onClick={()=>s.showWork({view:'launch',fromPricing:true,priceQuery:current?.sku,launchPlan:win.launchPlan,
            launchUnit:current?.shot?.unit,launchPane:current?.shot?'revise':undefined})}>
          <Layers3 size={16}/><span>图文联动改稿</span>
        </button>
      </DeskHeader>
      <main className="pr-main" data-expanded={!!current && detail}>
        <section className="pr-list" aria-label="核价列表">
          <div className="mc-line pr-filters">
            <nav className="mc-line" aria-label="核价筛选">
              {filters.map(([id, label]) =>
                id !== 'archived' || page?.counts.archived || search.filter === id ? (
                  <button
                    key={id}
                    aria-label={label + ' ' + (page?.counts[id] ?? '–')}
                    aria-pressed={search.filter === id}
                    onClick={() => update({ filter: id })}
                  >
                    {label}
                    <span>{page?.counts[id] ?? '–'}</span>
                  </button>
                ) : null,
              )}
            </nav>
            <span className="grow" />
            <small
              className="pr-saved"
              title={page?.updated ? '最近保存 ' + stamp(page.updated, true) : '还没有目标价'}
            >
              <ClipboardCheck size={14} />
              已设价 {page?.targets ?? '–'} 个 SKU
            </small>
          </div>
          <div className="pr-scroll" ref={scroll}>
            {issue ? (
              <ReadError retry={retry} issue={issue} />
            ) : !page ? (
              <Wait>正在核对价格</Wait>
            ) : empty ? (
              <div className="mc-quiet pr-empty">
                <span>
                  <ListChecks size={26} />
                </span>
                <h2>从一张通过稿开始核价</h2>
                <p>选稿通过后，按 SKU 设置目标价，就可以找出需要改价的稿件。</p>
                <button className="md-primary" onClick={() => s.showWork({ view: 'catalog' })}>
                  去商品中心选稿
                  <ArrowUpRight size={16} />
                </button>
              </div>
            ) : !page.items.length ? (
              <div className="mc-quiet pr-empty">
                <SearchX size={26} />
                <h3>
                  {search.query
                    ? '没有找到符合条件的稿件'
                    : '当前没有「' +
                      filters.find(([key]) => key === search.filter)?.[1] +
                      '」的稿件'}
                </h3>
                <button className="md-secondary" onClick={() => update(emptySearch)}>
                  显示全部
                </button>
              </div>
            ) : (
              <Grid
                p={p}
                current={current}
                page={page}
                choose={(r) => {
                  seek(rowKey(r))
                  expand(true)
                }}
                edit={begin}
                disabled={disabled}
              />
            )}
          </div>
          {page && (
            <Pages
              label="核价"
              total={page.total}
              size={PRICING_PAGE}
              offset={search.offset}
              go={(offset) => update({ offset })}
            />
          )}
        </section>
        {current && (
          <Inspector
            key={rowKey(current)}
            row={current}
            disabled={busy}
            editDisabled={disabled}
            back={() => expand(false)}
            edit={() => begin(current)}
            zoom={() => show(true)}
            source={source}
          />
        )}
      </main>
      {!review && <PickIssue p={p} refresh={refresh} outdated={stale} />}
      {note && !editing && (
        <div role="status" className="mc-line pr-toast">
          <CircleCheck size={16} />
          {note}
        </div>
      )}
      <footer className="mc-line pr-footer">
        {count ? (
          <button className="mc-line pr-count" onClick={() => inspect(true)}>
            <span className="pr-stack">
              {p.lines.slice(0, 3).map((l) => (
                <Art shot={l.item} key={identity(l.ref)} />
              ))}
            </span>
            已选 {count} 张<ChevronRight size={14} />
          </button>
        ) : (
          <span className="mc-line pr-count">
            <ListChecks size={18} />
            改价清单<span>0</span>
          </span>
        )}
        <small aria-live="polite" className={p.missing ? 'mc-amber' : ''}>
          {p.busy ||
            (p.missing
              ? p.missing + ' 张已失效，请核对清单'
              : count
                ? '清单已存本机，原稿保持不变'
                : '只可勾选有差价且能直接改价的通过稿')}
        </small>
        <span className="grow" />
        {!!count && (
          <button className="mc-link pr-clear" disabled={disabled} onClick={() => p.replace([])}>
            清空选择
          </button>
        )}
        {latest && (
          <button
            className="md-secondary pr-recent"
            title={latest.name + ' · ' + stamp(latest.updated, true)}
            aria-label="上次改价任务"
            disabled={busy}
            onClick={reopen}
          >
            <History size={16} />
            <span>{latest.status === 'succeeded' ? '上次副本' : '上次任务'}</span>
          </button>
        )}
        <button
          className="md-primary"
          onClick={() => inspect(true)}
          disabled={!count || busy || !!p.pending}
        >
          核对改价{count ? ' · ' + count : ''}
          <ChevronRight size={17} />
        </button>
      </footer>
      {editing && (
        <PricingEditor
          {...editing}
          search={search}
          refresh={refresh}
          close={() => edit(undefined)}
          saved={saved}
        />
      )}
      {review && (
        <PricingReview
          p={p}
          reopen={reopen}
          refresh={refresh}
          outdated={stale}
          close={() => inspect(false)}
        />
      )}
      {zoom && current?.shot && (
        <PricingZoom
          items={shots}
          initial={shots.findIndex((r) => r.shot === current.shot)}
          close={() => show(false)}
        />
      )}
    </DeskDialog>
  )
}
