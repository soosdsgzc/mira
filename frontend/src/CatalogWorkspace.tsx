import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownWideNarrow,
  CircleAlert,
  Gift,
  Camera,
  FileSpreadsheet,
  ArrowUpRight,
  BadgeJapaneseYen,
  ChevronDown,
  ListFilter,
  Layers3,
  GalleryHorizontalEnd,
  RefreshCw,
  Search as SearchIcon,
  SearchX,
  SquareCheckBig,
  X,
} from 'lucide-react'
import { DeskDialog, DeskHeader } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import type { DeskWindow } from './desk'
import { catalogApi, homeSearch, PAGE_SIZE, type Filter, type Page, type Search } from './catalog'
import { useCatalogCart, useCatalogRead, type Picks } from './catalogState'
import { Pages, ProductTile, ReadError, Wait } from './CatalogMedia'
import { PickBar, Status } from './CatalogPicks'
import { Inspector } from './CatalogInspector'
import { Compare, useProductView } from './CatalogCompare'
import './catalog.css'

const primary: [Filter, string][] = [
  ['all', '全部商品'],
  ['delivered', '已交付'],
  ['prices', '价格不同'],
  ['names', '同名待核'],
]
const extra: [Filter, string][] = [
  ['approved', '有通过稿'],
  ['drafts', '仅建档'],
  ['grouped', '已归组'],
  ['archived', '仅历史'],
]
function Controls({
  page,
  search,
  update,
}: {
  page?: Page
  search: Search
  update: (s: Partial<Search>) => void
}) {
  const more = extra.find(([key]) => key === search.filter)
  return (
    <div className="mc-line mc-controls">
      <nav aria-label="商品筛选" className="mc-line">
        {primary.map(([key, label]) => (
          <button
            key={key}
            aria-pressed={search.filter === key}
            onClick={() => update({ filter: key })}
          >
            {label}
            <span>{page?.counts[key] ?? '–'}</span>
          </button>
        ))}
        <label className="mc-line mc-option" data-on={!!more}>
          {more ? (
            <>
              {more[1]}
              <span>{page?.counts[more[0]] ?? '–'}</span>
            </>
          ) : (
            <>
              <ListFilter size={15} />
              更多
            </>
          )}
          <ChevronDown size={12} />
          <select
            aria-label="更多筛选"
            value={more ? search.filter : ''}
            onChange={(e) => update({ filter: (e.target.value || 'all') as Filter })}
          >
            <option value="">全部商品</option>
            {extra.map(([id, label]) => (
              <option key={id} value={id}>
                {label}　{page?.counts[id] ?? '–'}
              </option>
            ))}
          </select>
        </label>
      </nav>
      <span className="grow" />
      <label className="mc-line mc-option mc-order">
        <ArrowDownWideNarrow size={15} />
        <span>{{ recent: '最近更新', name: '商品名称', count: '通过稿最多' }[search.sort]}</span>
        <ChevronDown size={12} />
        <select
          aria-label="商品排序"
          value={search.sort}
          onChange={(e) => update({ sort: e.target.value as Search['sort'] })}
        >
          <option value="recent">最近更新</option>
          <option value="name">商品名称</option>
          <option value="count">通过稿最多</option>
        </select>
      </label>
    </div>
  )
}

function Welcome({ picks: p, open }: { picks: Picks; open: () => void }) {
  return (
    <div className="mc-welcome">
      <div className="mc-welcome-art" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <h1>从一张通过稿开始</h1>
      <p>
        选稿通过后，同一 SKU 的成片和交付记录会自动归在一起。
        <br />
        还没有成片时，可从「批量上新」新建商品档案。
      </p>
      <div className="mc-line">
        <button className="md-secondary" disabled={!!p.busy} onClick={open}>
          查看选稿批次
        </button>
        <button className="md-primary" disabled={p.blocked} onClick={() => void p.demo()}>
          {p.exampleID ? '继续示例选稿' : '用示例选稿'}
          <ArrowUpRight size={16} />
        </button>
      </div>
      <small>示例只在本机创建，需手动确认通过</small>
    </div>
  )
}

function initial(win: DeskWindow): Search {
  const id = win.catalogId || new URL(location.href).searchParams.get('product') || ''
  if (win.catalogProof) return { ...homeSearch, focus: win.catalogProof }
  if (win.selectionId && win.focusId)
    return { ...homeSearch, focus: { selection_id: win.selectionId, candidate_id: win.focusId } }
  return /^[a-f0-9]{32}$/.test(id) ? { ...homeSearch, focus: id } : homeSearch
}
export default function CatalogWorkspace({ s, win, close }: DeskProps) {
  const [search, set] = useState(() => initial(win))
  const [selected, choose] = useState<string>()
  const [comparison, compare] = useState<boolean>()
  const [actionIssue, warnAction] = useState('')
  const [narrow, expand] = useState(!!search.focus)
  const [nonce, bump] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const key = JSON.stringify(search) + ':' + nonce
  const {
    data: page,
    issue,
    retry,
  } = useCatalogRead(key, () => catalogApi.search(search), search.query ? 160 : 0)
  const gone = !!(page && search.focus && !page.focus)
  const current =
    selected === '' || (!selected && gone)
      ? undefined
      : page?.items.find((x) => x.id === (selected || page.focus)) || page?.items[0]
  function open(next: DeskWindow) {
    s.showWork({ ...next, catalogId: next.catalogId || current?.id })
  }
  const p = useCatalogCart(open)
  const selectedScope = p.lines.length > 0
  const loftLabel = selectedScope
    ? `用已选 ${p.lines.length} 张搭棚`
    : '用当前商品搭棚'
  const eventLabel = selectedScope
    ? `用已选 ${p.lines.length} 张做活动`
    : '用当前商品做活动'
  const visibleUnits = new Set(
    (page?.items ?? []).flatMap((item) => [
      item.id,
      ...(item.cover?.unit ? [item.cover.unit] : []),
    ]),
  )
  const visibleSkus = new Set((page?.items ?? []).flatMap((item) => item.skus))
  const outsideCount =
    page && p.lines.length
      ? p.lines.filter(
          (line) =>
            !visibleSkus.has(line.item.sku) && !visibleUnits.has(line.item.unit),
        ).length
      : 0
  const target =
    page?.focus && current?.id === page.focus && typeof search.focus === 'object'
      ? search.focus
      : undefined
  const view = useProductView(current?.id, key, target ? page?.focus_index : undefined, target)
  const comparing = !!(current?.approved && (comparison ?? page?.total === 1))
  function switchView(value: boolean) {
    compare(value)
    expand(false)
    list.current?.scrollTo?.({ top: 0 })
  }
  const busy = !!p.busy
  const empty = page && !page.counts.all && !search.query.trim() && search.filter === 'all'
  const back = () => {
    if (!busy) close()
  }
  function update(patch: Partial<Search>) {
    warnAction('')
    set((prev) => ({ ...prev, offset: 0, focus: undefined, ...patch }))
    choose(undefined)
    compare(undefined)
    expand(false)
  }
  function show(id: string) {
    if (id !== current?.id) compare(undefined)
    choose(id)
    expand(true)
  }
  function refresh() {
    if (busy) return
    warnAction('')
    if (current) set((prev) => ({ ...prev, focus: current.id, offset: page?.offset || 0 }))
    void p.load()
    bump((n) => n + 1)
  }
  function changed(id: string) {
    update({ ...homeSearch, focus: id })
    expand(true)
    bump((n) => n + 1)
  }
  const library = () => open({ view: 'delivery', fromCatalog: true })
  function openLoft() {
    warnAction('')
    if (p.lines.length) {
      if (p.missing) {
        warnAction(
          `已选中有 ${p.missing} 张失效通过稿，请先在底部已选清单移除失效项；不会改用当前商品。`,
        )
        return
      }
      const items = p.lines.map((line) => ({
        unit: line.item.unit || null,
        sku: line.item.sku,
        name: line.item.name || line.item.sku || '未命名商品',
        ref: line.ref,
      }))
      if (items.length > 20) {
        warnAction('实景摄影棚最多 20 款，请先减少已选商品（当前 ' + items.length + ' 款）')
        return
      }
      open({
        view: 'loft',
        fromCatalog: true,
        catalogId: current?.id,
        loftIntake: { kind: 'catalog', items },
      })
      return
    }
    if (!current) return
    open({
      view: 'loft',
      fromCatalog: true,
      catalogId: current.id,
      loftIntake: {
        kind: 'catalog',
        items: [
          {
            unit: current.cover?.unit || (current.aliases === 1 ? current.id : null),
            sku: current.cover?.sku || current.skus[0] || '',
            name: current.name,
          },
        ],
      },
    })
  }
  function openEvent() {
    warnAction('')
    if (p.lines.length) {
      if (p.missing) {
        warnAction(
          `已选中有 ${p.missing} 张失效通过稿，请先在底部已选清单移除失效项；不会改用当前商品。`,
        )
        return
      }
      const ids = [
        ...new Set(p.lines.flatMap((line) => (line.item?.unit ? [line.item.unit] : []))),
      ]
      if (!ids.length) {
        warnAction('已选通过稿没有可定位的商品记录，请先在已选清单中处理后再试。')
        return
      }
      open({ view: 'event', fromCatalog: true, eventUnits: ids })
      return
    }
    if (!current) return
    const unit = current.has_profile ? current.id : current.cover?.unit
    open({ view: 'event', fromCatalog: true, eventUnits: unit ? [unit] : [] })
  }
  useEffect(() => {
    const url = new URL(location.href)
    url.searchParams.set('home', 'catalog')
    if (current) url.searchParams.set('product', current.id)
    else if (page) url.searchParams.delete('product')
    history.replaceState(history.state, '', url.href)
    return () => {
      const now = new URL(location.href)
      if (now.searchParams.get('home') === 'catalog') {
        now.searchParams.set('home', '')
        now.searchParams.delete('product')
        history.replaceState(history.state, '', now.href)
      }
    }
  }, [current?.id, page])
  useEffect(() => {
    const hotkey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        input.current?.closest('dialog')?.matches(':modal') &&
        !input.current?.closest('dialog')?.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', hotkey, true)
    return () => window.removeEventListener('keydown', hotkey, true)
  }, [])
  useEffect(() => {
    list.current?.scrollTo?.({ top: 0 })
  }, [key, view.position.shots])
  useEffect(() => {
    if (page?.focus)
      list.current
        ?.querySelector('.mc-tile[data-focused="true"]')
        ?.scrollIntoView?.({ block: 'nearest' })
  }, [page])
  useEffect(() => {
    if (page && page.offset > 0 && page.offset >= page.total)
      update({ offset: Math.max(0, Math.ceil(page.total / PAGE_SIZE) - 1) * PAGE_SIZE })
  }, [page])
  return (
    <DeskDialog title="商品中心" className="mc-dialog mc-work" close={back}>
      <DeskHeader title="商品中心" close={back} disabled={busy}>
        <div className="mc-line mc-search">
          <SearchIcon size={17} />
          <input
            ref={input}
            aria-label="搜索 SKU 或商品名"
            autoComplete="off"
            placeholder="搜索 SKU 或商品名"
            maxLength={300}
            value={search.query}
            onChange={(e) => update({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && search.query && !e.nativeEvent.isComposing) {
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
          aria-label="刷新商品和清单"
          title="刷新商品和清单"
          disabled={busy || !!p.failedEdit}
          onClick={refresh}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="md-soft mc-pricing"
          aria-label="商品核价"
          title="按 SKU 核对目标价"
          disabled={busy}
          onClick={() => open({ view: 'pricing' })}
        >
          <BadgeJapaneseYen size={17} />
          <span>商品核价</span>
        </button>
        <button
          className="md-secondary mc-final"
          aria-label="商品定稿"
          title="按 SKU 设主图、排副图"
          disabled={busy}
          onClick={() => open({ view: 'finals', finalUnit: current?.cover?.sku ? current.cover.unit : undefined })}
        >
          <GalleryHorizontalEnd size={16} />
          <span>商品定稿</span>
        </button>
        <button
          className="md-secondary mc-loft"
          aria-label={loftLabel}
          title={
            selectedScope
              ? `用已选的 ${p.lines.length} 张通过稿进入实景摄影棚（已选优先，不会改用当前商品；含失效项时请先移除）；原记录不变`
              : '把当前商品带入实景摄影棚；仅建档有正面照也可带入，原记录不变'
          }
          disabled={busy || (!p.lines.length && !current)}
          onClick={openLoft}
        >
          <Camera size={16} />
          <span>{loftLabel}</span>
        </button>
        <button
          className="md-soft mc-final mc-event"
          aria-label={eventLabel}
          title={
            selectedScope
              ? '用已选通过稿创建活动（已选优先，不会改用当前商品；含失效项时请先移除）'
              : '用当前商品创建活动'
          }
          disabled={busy || (!p.lines.length && !current)}
          onClick={openEvent}
        >
          <Gift size={16} />
          <span>{eventLabel}</span>
        </button>
        <button className="md-secondary mc-series-import" aria-label="导入商品表" title="导入商品表和照片文件夹" disabled={busy} onClick={() => open({view:'launch',fromCatalog:true,launchPane:'intake'})}><FileSpreadsheet size={16}/><span>导入商品</span></button>
        <button
          className="md-primary mc-final mc-launch"
          aria-label="批量上新"
          title="按店铺检查缺项、补图和交付"
          disabled={busy}
          onClick={() => open({view:'launch',fromCatalog:true,
              launchUnit: current?.aliases === 1 && current?.skus.length === 1
                ? current.has_profile ? current.id : current.cover?.unit
                : undefined})}
        >
          <Layers3 size={16} />
          <span>批量上新</span>
        </button>
        <button className="md-secondary mc-library" aria-label="选稿批次" title="选稿批次" disabled={busy} onClick={library}>
          <SquareCheckBig size={16} />
          <span>选稿批次</span>
        </button>
      </DeskHeader>
      {actionIssue && (
        <div className="mc-alert" role="alert">
          <CircleAlert size={16} />
          <span>{actionIssue}</span>
          <button type="button" onClick={() => warnAction('')}>
            知道了
          </button>
        </div>
      )}
      <main className="mc-main" data-detail={!!current} data-expanded={!!current && narrow}>
        {empty ? (
          <Welcome picks={p} open={library} />
        ) : (
          <>
            <div className="mc-library-area">
              <Controls page={page} search={search} update={update} />
              {gone && !selected && (
                <div role="status" className="mc-alert">
                  <span>原商品已变更，请重新选择。</span>
                  <button onClick={() => update({})}>知道了</button>
                </div>
              )}
              <div className="mc-list" ref={list}>
                {issue ? (
                  <ReadError issue={issue} retry={retry} />
                ) : !page ? (
                  <Wait>正在整理商品</Wait>
                ) : !page.items.length ? (
                  <div className="mc-quiet">
                    <SearchX size={26} />
                    <h3>没有符合条件的商品</h3>
                    <p>试试其他货号，或清除筛选条件。</p>
                    <button className="md-secondary" onClick={() => update(homeSearch)}>
                      显示全部商品
                    </button>
                  </div>
                ) : comparing && current ? (
                  <Compare
                    key={current.id}
                    detail={view}
                    picks={p}
                    open={open}
                    show={() => show(current.id)}
                    collapse={() => switchView(false)}
                  />
                ) : (
                  <div className="mc-grid">
                    {page.items.map((item) => (
                      <ProductTile
                        item={item}
                        key={item.id}
                        picks={p}
                        focused={item.id === current?.id}
                        open={() => show(item.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
              {page && (
                <Pages
                  total={page.total}
                  offset={page.offset}
                  size={PAGE_SIZE}
                  label="商品"
                  go={(offset) => update({ offset })}
                />
              )}
            </div>
            {current && (
              <Inspector
                item={current}
                detail={view}
                comparing={comparing}
                compare={() => switchView(!comparing)}
                key={current.id}
                picks={p}
                back={() => {
                  choose('')
                  compare(false)
                  expand(false)
                }}
                open={open}
                changed={changed}
              />
            )}
          </>
        )}
      </main>
      <Status picks={p} refresh={refresh} />
      {(!empty || !!p.lines.length) && (
        <PickBar
          picks={p}
          refresh={refresh}
          outside={outsideCount}
          toLoft={openLoft}
        />
      )}
    </DeskDialog>
  )
}
