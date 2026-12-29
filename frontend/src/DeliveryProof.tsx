import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowLeft,
  BookCheck,
  Boxes,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Download,
  FileSpreadsheet,
  Files,
  Folder,
  History,
  Image as ImageIcon,
  LoaderCircle,
  PackageCheck,
  RotateCcw,
  Search,
  SearchX,
  ShieldCheck,
  Square,
} from 'lucide-react'
import { StudioError } from './api'
import { roleName } from './finalOrder'
import { errMsg } from './studio'
import { priceNeedsReview, type PriceCheck } from './priceCheck'
import { formatBytes } from './templates'
import {
  active,
  deliveryApi,
  jobLabel,
  mtime,
  resolution,
  stale,
  uncertain,
  warningName,
  type Delivery,
  type Item,
  type ProductFile,
  type Settings,
  type Start,
} from './delivery'
import { FitIcon, Notice, PanelTabs, Pending, Picture, type Pane } from './DeliveryMedia'

type Props = {
  uid: string
  initial?: Delivery
  previous?: Start
  finish: (done: boolean) => void
  lock: (busy: boolean) => void
  open: (from: Start) => void
  selection: (id: string, focus?: string) => void
  catalog: (focus?: { delivery_id: string; product: number }) => void
  pricing?: (sku: string) => void
  finals?: () => void
  history: () => void
  reuse: (s: Settings) => void
}
function params(d: Delivery, focus?: string): Start {
  return {
    selection: d.selection_id,
    revision: d.revision,
    ids: d.candidate_ids,
    settings: d.settings,
    focus,
  }
}
function issues(d: Delivery, item: Item) {
  const terms = (d.compliance?.hits || [])
    .filter((h) => h.candidate_id === item.candidate_id)
    .map((h) => String(h.term || ''))
  return [item.error, terms.length ? '文案需修改 · ' + [...new Set(terms)].join('、') : '']
    .filter(Boolean)
    .join(' · ')
}

function PriceNote({
  check,
  archived,
  open,
}: {
  check: PriceCheck
  archived: boolean
  open?: () => void
}) {
  const risk = priceNeedsReview(check)
  return (
    <div className="dl-price-note" data-risk={risk && !archived}>
      <div>
        {risk && !archived ? <CircleAlert size={15} /> : <CircleCheck size={15} />}
        <b>
          {archived ? '打包时目标价' : '目标价'} {check.target}
        </b>
        <span>
          {check.state === 'matched'
            ? '已一致'
            : archived
              ? '已人工确认'
              : check.difference || '需核对'}
        </span>
      </div>
      {risk && (
        <p>
          {check.reason || '本稿 ' + check.current + '，与目标价不同'}。
          {!archived && '打包会保留本稿。'}
        </p>
      )}
      {risk && !archived && open && (
        <button className="dl-link" onClick={open}>
          去商品核价
          <ChevronRight size={13} />
        </button>
      )}
    </div>
  )
}

export function DeliveryProof(props: Props) {
  const { uid, initial, open, previous, selection, history, lock, finish } = props
  const [data, set] = useState(initial)
  const [issue, fail] = useState('')
  const [offline, mark] = useState(false)
  const [stopped, stop] = useState(false)
  const [attempt, retry] = useState(0)
  const [busy, wait] = useState(false)
  const [conflict, change] = useState(false)
  const [missing, lost] = useState(false)
  const [priceChanged, flagPrice] = useState(false)
  const gate = useRef(false)
  const live = useRef(false)
  const generation = useRef(0)
  const adopt = useCallback(
    (job: Delivery) => {
      set(job)
      finish(job.status === 'succeeded')
      mark(false)
      fail('')
      stop(false)
      lost(false)
    },
    [finish],
  )
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      generation.current++
    }
  }, [])
  const run = !data || active(data.status) || offline
  useEffect(() => {
    if (!run || busy || stopped) return
    let tries = 0
    let timer: number
    const ticket = ++generation.current
    async function poll() {
      if (ticket !== generation.current) return
      try {
        const job = await deliveryApi.get(uid)
        if (ticket !== generation.current) return
        adopt(job)
        tries = 0
        if (!active(job.status)) return
      } catch (e) {
        if (ticket !== generation.current) return
        if (e instanceof StudioError && e.code === 'DELIVERY_NOT_FOUND') {
          lost(true)
          fail('没有查到这次交付，可能还没提交成功。可重新查询，或返回调整。')
          stop(true)
          return
        }
        mark(true)
        fail('暂时未能获取进度，任务可能仍在本机处理。')
        if (++tries > 4 || !uncertain(e)) {
          stop(true)
          return
        }
      }
      timer = window.setTimeout(
        () => void poll(),
        document.hidden ? 6000 : Math.min(5000, 500 * 2 ** tries),
      )
    }
    void poll()
    return () => {
      generation.current++
      window.clearTimeout(timer)
    }
  }, [uid, attempt, run, busy, stopped, adopt])
  function refresh() {
    mark(true)
    stop(false)
    retry((i) => i + 1)
    fail('')
  }
  async function send(action: 'cancel' | 'confirm', accept = false, prices = false) {
    if (!data || gate.current || offline || data.prices_changed || data.finals_changed) return
    gate.current = true
    generation.current++
    wait(true)
    lock(true)
    fail('')
    try {
      const response = await (action === 'confirm'
        ? data.price_reviews
          ? deliveryApi.confirm(data, accept, prices)
          : deliveryApi.confirm(data, accept)
        : deliveryApi.cancel(uid))
      if (live.current) adopt(response)
    } catch (e) {
      if (live.current) {
        if (uncertain(e)) {
          mark(true)
          fail('没有收到处理结果，正在查询原记录。')
        } else {
          fail(errMsg(e))
          flagPrice(e instanceof StudioError && e.code === 'PRICES_CHANGED')
          change(stale(e))
        }
      }
    } finally {
      gate.current = false
      if (live.current) {
        wait(false)
        lock(false)
      }
    }
  }
  const lineupExpired = !!(data?.from_finals && (data.finals_changed || conflict || data.prices_changed || priceChanged))
  const expired = Boolean(lineupExpired || data?.prices_changed || priceChanged)
  const message =
    lineupExpired ? (
      <Notice>
        <span className="dl-price-expired">
          {data?.prices_changed || priceChanged ? '目标价已更新，请重新核对定稿。' : '定稿或原稿已变动，本次检查结果已失效。'}
          <button onClick={props.finals ?? (()=>props.catalog())}>回商品定稿复核<ChevronRight size={14}/></button>
        </span>
      </Notice>
    ) : expired && data ? (
      <Notice>
        <span className="dl-price-expired">
          目标价已更新，原检查结果已失效。
          <button onClick={() => open(params(data))}>
            重新检查价格
            <ChevronRight size={14} />
          </button>
        </span>
      </Notice>
    ) : (
      issue && (
        <Notice retry={offline || missing ? refresh : undefined}>
          {issue}
          {conflict &&
            data &&
            (data.from_catalog ? (
              <button onClick={() => props.catalog()}>返回商品中心</button>
            ) : (
              <button onClick={() => selection(data.selection_id)}>回到选稿同步</button>
            ))}
        </Notice>
      )
    )
  if (!data)
    return stopped ? (
      <div className="dl-center">
        {message}
        <button className="md-secondary" onClick={() => (previous ? open(previous) : history())}>
          {previous ? '返回设置' : '返回交付记录'}
        </button>
      </div>
    ) : (
      <>
        {message}
        <Pending text="正在获取交付进度" />
      </>
    )
  if (active(data.status))
    return (
      <div className="dl-center">
        <div className="dl-progress" role="status">
          <div className="dl-progress-ico">
            <PackageCheck size={31} />
          </div>
          <h3>
            {jobLabel[data.status]} · {data.done} / {data.total} 张
          </h3>
          <progress value={data.done} max={data.total} />
          <p>
            {data.status === 'packing'
              ? '正在按商品打包并复核清单。'
              : '正在核对文案、图片尺寸和文件大小。'}
            可离开此页，稍后从交付记录查看。
          </p>
          {message}
          <div className="dl-flex">
            <button
              className="md-secondary"
              disabled={offline || busy}
              onClick={() => void send('cancel')}
            >
              <Square size={13} />
              {data.status === 'packing' ? '停止打包' : '停止检查'}
            </button>
            <button className="md-soft" disabled={busy} onClick={history}>
              <History size={15} />
              回交付记录
            </button>
          </div>
        </div>
      </div>
    )
  if (!['ready', 'blocked', 'succeeded'].includes(data.status))
    return (
      <div className="dl-center">
        <CircleAlert size={29} />
        <h3>{jobLabel[data.status]}</h3>
        <p>{data.error || '已保留原选稿，可重新调整尺寸。'}</p>
        <div className="dl-flex">
          <button
            className="md-secondary"
            onClick={() => data.from_finals && props.finals ? props.finals() : (data.from_catalog ? props.catalog() : selection(data.selection_id))}
          >
            {data.from_finals ? '回商品定稿' : data.from_catalog ? '回商品中心' : '回选稿'}
          </button>
          <button className="md-primary" onClick={() => open(params(data))}>
            重新调整
          </button>
        </div>
      </div>
    )
  return (
    <Review
      key={data.id + ':' + data.status + ':' + data.proof + ':' + expired}
      {...props}
      data={data}
      notify={message}
      expired={expired}
      disabled={expired || busy || conflict || offline || missing}
      confirm={(prices) => void send('confirm', data.warnings > 0, prices)}
    />
  )
}

function Review({
  data: d,
  previous,
  open,
  lock,
  selection,
  catalog,
  finals,
  pricing,
  reuse,
  disabled,
  expired,
  notify,
  confirm,
}: Props & {
  data: Delivery
  expired: boolean
  disabled: boolean
  notify: React.ReactNode
  confirm: (prices: boolean) => void
}) {
  const done = d.status === 'succeeded'
  const blocked = d.status === 'blocked'
  const [pane, show] = useState<Pane>(done ? 'options' : 'preview')
  const [focus, select] = useState(() => {
    const first =
      d.items.find((v) => issues(d, v)) ?? d.items.find((v) => priceNeedsReview(v.price_check))
    return first?.number ?? d.items.find((v) => v.candidate_id === previous?.focus)?.number ?? 1
  })
  const [filter, choose] = useState<'all' | 'risk' | 'block' | 'price'>(blocked ? 'block' : 'all')
  const [query, search] = useState('')
  const [checked, tick] = useState(false)
  const [accepted, agreed] = useState(false)
  const [prices, acceptPrices] = useState(false)
  const priceCount = expired ? 0 : (d.price_reviews ?? 0)
  const [pending, setDownload] = useState('')
  const [receipt, saved] = useState('')
  const [error, fail] = useState('')
  const mutex = useRef(false)
  const ref = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLElement>(null)
  const flags = d.items.filter(
    (i) =>
      filter === 'all' ||
      (filter === 'price'
        ? priceNeedsReview(i.price_check)
        : filter === 'risk'
          ? i.warnings.length
          : !!issues(d, i)),
  )
  const filtered = flags.filter((i) =>
    [i.sku, i.title, i.filename, i.shot, i.folder]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const rows = filtered
  const field = Math.max(
    0,
    rows.findIndex((i) => i.number === focus),
  )
  const current = rows[field]
  const spec = current ? d.settings.targets[current.target] : d.settings.targets[0]
  const issue = current ? issues(d, current) : ''
  const siblings = current ? d.items.filter((i) => i.candidate_id === current.candidate_id) : []
  const file = d.files[0]
  const [archiveQuery, searchFiles] = useState('')
  const [archivePage, setArchivePage] = useState(0)
  const productPages = useMemo(() => {
    const byProduct = new Map<number, Item>()
    const matches = new Set<number>()
    const term = archiveQuery.trim().toLowerCase()
    for (const item of d.items) {
      if (!byProduct.has(item.product)) byProduct.set(item.product, item)
      if (
        !term ||
        [item.title, item.sku, item.folder, item.color, item.language]
          .join(' ')
          .toLowerCase()
          .includes(term)
      )
        matches.add(item.product)
    }
    return d.files
      .slice(1)
      .filter((f) => matches.has(f.product))
      .map((f) => ({ f, first: byProduct.get(f.product)! }))
  }, [archiveQuery, d.files, d.items])
  const perPage = 30
  const hasRisk = !!d.warnings
  function showPrices() {
    choose('price')
    search('')
    setPage(0)
    const first = d.items.find((i) => priceNeedsReview(i.price_check))
    if (first) select(first.number)
    show('list')
  }
  const panel = done ? '下载' : blocked ? '问题' : '核对'
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [current?.number, pane])
  const [page, setPage] = useState(0)
  const pageLen = 60
  const currentPage = Math.floor(field / pageLen)
  const listPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageLen) - 1))
  useEffect(() => {
    setPage(currentPage)
  }, [currentPage])
  function locate(item: Item) {
    select(item.number)
    setPage(Math.max(0, Math.floor(filtered.findIndex((v) => v.number === item.number) / pageLen)))
    show('preview')
  }
  async function getFile(f: ProductFile) {
    if (mutex.current) return
    mutex.current = true
    setDownload(f.id)
    lock(true)
    saved('')
    fail('')
    try {
      saved(await deliveryApi.save(f))
    } catch (e) {
      fail(errMsg(e))
    } finally {
      setDownload('')
      lock(false)
      mutex.current = false
    }
  }
  function downloadButton(f: ProductFile) {
    return (
      <button
        disabled={!!pending}
        className="md-icon"
        title={'下载 ' + f.download_name}
        aria-label={'下载商品包 ' + f.product}
        onClick={() => void getFile(f)}
      >
        {pending === f.id ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
      </button>
    )
  }
  function targetView(number: number) {
    choose('all')
    search('')
    select(number)
    setPage(Math.floor((number - 1) / pageLen))
    show('preview')
  }
  const adjust = () => {
    const focus = current?.candidate_id ?? d.items[0]?.candidate_id
    open(params(d, focus))
  }
  const clearConditions = () => {
    search('')
    choose('all')
    setPage(0)
  }
  const onlyFiltered = !!query || filter !== 'all'
  const summary = (
    <div className="dl-proof-total">
      <h3>
        {d.products} 件商品 · {d.total} 张成片
      </h3>
      <small>
        {d.settings.targets.length} 种规格 · {d.settings.format.toUpperCase()} ·{' '}
        {formatBytes(d.image_bytes)}
      </small>
    </div>
  )
  return (
    <>
      <PanelTabs pane={pane} show={show} first={'清单 ' + d.total} last={panel} />
      <div className="dl-work">
        <aside
          className={'dl-list dl-manifest' + (pane === 'list' ? ' is-visible' : '')}
          aria-label="交付文件清单"
        >
          <div className="dl-list-count">
            <h3>
              <Files size={16} />
              文件清单
            </h3>
            <span>{filtered.length} 张</span>
          </div>
          {d.total > 6 && (
            <label className="dl-search">
              <Search size={14} />
              <input
                type="search"
                aria-label="查找交付文件"
                value={query}
                placeholder="商品、SKU 或文件名"
                onChange={(e) => {
                  search(e.target.value)
                  setPage(0)
                }}
              />
            </label>
          )}
          {(hasRisk || blocked || priceCount > 0) && (
            <div className="dl-filters">
              <button
                aria-pressed={filter === 'all'}
                onClick={() => {
                  choose('all')
                  setPage(0)
                }}
              >
                全部
              </button>
              {blocked && (
                <button
                  aria-pressed={filter === 'block'}
                  onClick={() => {
                    choose('block')
                    setPage(0)
                  }}
                >
                  需调整 {d.blocked}
                </button>
              )}
              {priceCount > 0 && (
                <button
                  aria-pressed={filter === 'price'}
                  title="只看需要核价的原稿及其输出规格"
                  onClick={showPrices}
                >
                  核价 {priceCount}
                </button>
              )}
              {hasRisk && (
                <button
                  aria-pressed={filter === 'risk'}
                  onClick={() => {
                    choose('risk')
                    setPage(0)
                  }}
                >
                  提醒 {d.warnings}
                </button>
              )}
            </div>
          )}
          <div className="dl-source-rows" ref={ref}>
            {!filtered.length && (
              <div className="dl-no-match">
                <p>未找到匹配文件</p>
                <button
                  className="dl-link"
                  onClick={clearConditions}
                >
                  显示所有文件
                </button>
              </div>
            )}
            {filtered.slice(listPage * pageLen, (listPage + 1) * pageLen).map((i, j) => {
              const alert = issues(d, i)
              const last = filtered[listPage * pageLen + j - 1]
              return (
                <div key={i.number}>
                  {(!j || last.product !== i.product) && (
                    <div className="dl-folder" title={i.folder}>
                      <Folder size={13} />
                      <span>{i.sku || i.title || i.folder}</span>
                    </div>
                  )}
                  <button
                    className="dl-file"
                    aria-pressed={i.number === current.number}
                    onClick={() => locate(i)}
                    title={i.filename}
                  >
                    <FitIcon target={d.settings.targets[i.target]} />
                    <span>
                      <b>{i.final_position && <em className="dl-role">{roleName(i.final_position-1)} · </em>}{i.title || '成片 ' + i.original_index}</b>
                      <small>
                        {i.width} × {i.height} · {formatBytes(i.size)}
                      </small>
                    </span>
                    {alert ? (
                      <CircleAlert className="dl-bad" aria-label="需调整" size={15} />
                    ) : !expired && priceNeedsReview(i.price_check) ? (
                      <CircleAlert
                        className="dl-amber"
                        aria-label={done ? '价格已人工确认' : '需核价'}
                        size={15}
                      />
                    ) : i.warnings.length ? (
                      <CircleAlert className="dl-amber" aria-label="有提醒" size={15} />
                    ) : (
                      <CircleCheck className="dl-ok" aria-label="已通过" size={15} />
                    )}
                  </button>
                </div>
              )
            })}
          </div>
          {filtered.length > pageLen && (
            <div className="dl-pages">
              <button
                className="dl-link"
                disabled={!listPage}
                onClick={() => setPage(listPage - 1)}
              >
                上一页
              </button>
              <small>
                {listPage + 1} / {Math.ceil(filtered.length / pageLen)}
              </small>
              <button
                className="dl-link"
                disabled={(listPage + 1) * pageLen >= filtered.length}
                onClick={() => setPage(listPage + 1)}
              >
                下一页
              </button>
            </div>
          )}
          <button disabled={!!pending} className="dl-list-back" onClick={adjust}>
            <ArrowLeft size={14} />
            {done ? '使用本批重做' : '返回调整规格'}
          </button>
        </aside>
        {current ? (
          <>
            <Picture
              title={current.title || current.sku || spec.name}
              description={
                [current.sku, current.final_position ? roleName(current.final_position-1) : current.shot, current.price].filter(Boolean).join(' · ') ||
                current.filename
              }
              url={deliveryApi.picture(d.id, current.number)}
              rev={d.proof}
              size={spec}
              bytes={current.size}
              previous={() => locate(rows[field - 1])}
              next={() => locate(rows[field + 1])}
              index={field}
              count={rows.length}
              mobile={pane === 'preview'}
              below={
                <>
                  <div className="dl-size-tabs">
                    {siblings.map((i) => (
                      <button
                        key={i.number}
                        title={d.settings.targets[i.target].name + ' · ' + resolution(i)}
                        aria-pressed={i.number === current.number}
                        onClick={() => targetView(i.number)}
                      >
                        <FitIcon target={d.settings.targets[i.target]} />
                        <span>{d.settings.targets[i.target].name}</span>
                      </button>
                    ))}
                  </div>
                  <div className="dl-help dl-path" title={current.folder + '/' + current.filename}>
                    <Folder size={13} />
                    <span>
                      {current.folder} / {current.filename}
                    </span>
                  </div>
                </>
              }
            />
            <aside
              className={'dl-inspector dl-checklist' + (pane === 'options' ? ' is-visible' : '')}
              aria-label={done ? '交付下载' : '核对交付'}
              ref={right}
            >
          <section>
            <div
              className={'dl-verdict ' + ((expired || priceCount) && !done ? 'blocked' : d.status)}
            >
              {done ? (
                <PackageCheck size={22} />
              ) : expired || blocked || priceCount ? (
                <CircleAlert size={22} />
              ) : (
                <CheckCheck size={22} />
              )}
              <div>
                <h3>
                  {expired
                    ? d.from_finals ? '定稿需要复核' : '价格需要重查'
                    : done
                      ? '交付包已就绪'
                      : blocked
                        ? d.blocked + ' 张需要调整'
                        : priceCount
                          ? priceCount + ' 张原稿需核价'
                          : '文件检查通过'}
                </h3>
                <small>
                  {expired
                    ? d.from_finals ? '复核前无法按旧顺序打包' : '保留已选稿件和输出规格'
                    : done
                      ? mtime(d.updated) + ' · 本机保存'
                      : blocked
                        ? '调整后重新检查即可'
                        : priceCount
                          ? '请单独核对价格后再打包'
                          : '还需你核对成片并确认'}
                </small>
              </div>
            </div>
            {summary}
            {done && !!current.price_check?.target && (
              <PriceNote check={current.price_check} archived />
            )}
          </section>
          {done ? (
            <>
              <section>
                <div className="dl-section-top">
                  <h3>
                    <Archive size={16} />
                    交付文件
                  </h3>
                  {d.products > 5 && (
                    <button
                      className="dl-link"
                      onClick={() => {
                        searchFiles('')
                        setArchivePage(
                          Math.floor(
                            d.files.slice(1).findIndex((f) => f.product === current.product) /
                              perPage,
                          ),
                        )
                        requestAnimationFrame(() =>
                          right.current
                            ?.querySelector('.dl-files .selected')
                            ?.scrollIntoView?.({ block: 'nearest' }),
                        )
                      }}
                    >
                      定位当前商品
                    </button>
                  )}
                </div>
                <p className="dl-colophon">每件商品独立文件夹，包内附交付清单.csv。</p>
                {d.products > 5 && (
                  <label className="dl-search dl-package-query">
                    <Search size={14} />
                    <input
                      type="search"
                      placeholder="商品名、SKU、语言或色款"
                      aria-label="搜索商品包"
                      value={archiveQuery}
                      onChange={(e) => {
                        searchFiles(e.target.value)
                        setArchivePage(0)
                      }}
                    />
                  </label>
                )}
                <div className="dl-files">
                  {d.products > 1 && !productPages.length && (
                    <p className="dl-no-match" role="status">
                      没有匹配的商品包
                    </p>
                  )}
                  {productPages
                    .slice(archivePage * perPage, (archivePage + 1) * perPage)
                    .map(({ f, first }) => {
                      return (
                        <div key={f.id} className={f.product === current.product ? 'selected' : ''}>
                          <button
                            className="dl-file-name"
                            onClick={() => targetView(first.number)}
                            title={first.folder}
                          >
                            <Folder size={17} />
                            <span>
                              <b>{first.sku || first.title || first.folder}</b>
                              <small>
                                {f.count} 张 · {formatBytes(f.size)}
                              </small>
                            </span>
                          </button>
                          {downloadButton(f)}
                        </div>
                      )
                    })}
                  {productPages.length > perPage && (
                    <nav aria-label="商品包翻页" className="dl-pager">
                      <button
                        className="dl-link"
                        disabled={!archivePage}
                        onClick={() => setArchivePage(archivePage - 1)}
                      >
                        上一组
                      </button>
                      <small>
                        {archivePage + 1} / {Math.ceil(productPages.length / perPage)}
                      </small>
                      <button
                        className="dl-link"
                        disabled={(archivePage + 1) * perPage >= productPages.length}
                        onClick={() => setArchivePage(archivePage + 1)}
                      >
                        下一组
                      </button>
                    </nav>
                  )}
                  {d.products === 1 && (
                    <div className="selected">
                      <div className="dl-file-name">
                        <Folder size={17} />
                        <span>
                          <b>{d.items[0].folder}</b>
                          <small>单商品包 · {formatBytes(file.size)}</small>
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </section>
              <section>
                <button disabled={!!pending} className="dl-link" onClick={() => reuse(d.settings)}>
                  <RotateCcw size={15} />
                  给其他批次用这组规格
                  <ChevronRight size={14} />
                </button>
                <button
                  disabled={!!pending}
                  className="dl-link"
                  onClick={() => catalog({ delivery_id: d.id, product: current.product })}
                >
                  <Boxes size={15} />
                  在商品中心查看
                  <ChevronRight size={14} />
                </button>
                <p className="dl-tip">以后改价或重新选稿，不会改变这个包。</p>
              </section>
            </>
          ) : (
            <>
              <section>
                <div className="dl-section-top">
                  <h3>
                    <ImageIcon size={16} />
                    当前成片
                  </h3>
                  <small>原稿 #{current.original_index}</small>
                </div>
                <dl className="dl-details">
                  <dt>原稿尺寸</dt>
                  <dd>
                    {current.source_width} × {current.source_height}
                  </dd>
                  <dt>输出尺寸</dt>
                  <dd>{resolution(current)} px</dd>
                  <dt>文件大小</dt>
                  <dd>
                    {formatBytes(current.size)}
                    {d.settings.limit_kb > 0 && ' / ' + d.settings.limit_kb + ' KB'}
                  </dd>
                  {current.quality !== null && (
                    <>
                      <dt>编码质量</dt>
                      <dd>{current.quality}</dd>
                    </>
                  )}
                  {!!current.color && (
                    <>
                      <dt>色款</dt>
                      <dd>{current.color}</dd>
                    </>
                  )}
                  {!!current.language && (
                    <>
                      <dt>语言</dt>
                      <dd>{current.language}</dd>
                    </>
                  )}
                  {!!current.price && (
                    <>
                      <dt>价格</dt>
                      <dd>{current.price}</dd>
                    </>
                  )}
                </dl>
                {!expired && !!current.price_check?.target && (
                  <PriceNote
                    check={current.price_check}
                    archived={false}
                    open={pricing && !disabled ? () => pricing(current.sku) : undefined}
                  />
                )}
                {issue && <Notice>{issue}</Notice>}
                {!!current.warnings.length && (
                  <p className="dl-warn">
                    <CircleAlert size={15} />
                    {current.warnings.map((w) => warningName[w]).join(' · ')}
                  </p>
                )}
              </section>
              <section>
                <div className="dl-section-top">
                  <h3>
                    <BookCheck size={16} />
                    整批核对
                  </h3>
                </div>
                <ul className="dl-audit">
                  <li>
                    <CircleCheck size={14} />
                    文件名、尺寸与格式已核对
                  </li>
                  <li>
                    {d.compliance?.passed ? (
                      <CircleCheck size={14} />
                    ) : (
                      <CircleAlert className="dl-bad" size={14} />
                    )}
                    {d.compliance?.passed
                      ? '已检查 ' + d.compliance.checked_text_count + ' 项可编辑文案'
                      : '可编辑文案命中限制词'}
                  </li>
                  <li>
                    <FileSpreadsheet size={14} />
                    清单按商品列出 {d.total} 个文件
                  </li>
                </ul>
                <p className="dl-tip">
                  {current.price_check
                    ? '只核对可编辑价格层，请另查图片、包装和贴纸中的价格。'
                    : '请自行核对图片中的文字、价格和实物色差。此处只检查可编辑文案。'}
                </p>
                {d.error && <Notice>{d.error}</Notice>}
                {(blocked || hasRisk || priceCount > 0) && (
                  <div className="dl-reminders">
                    {blocked && (
                      <button
                        className="dl-link"
                        onClick={() => {
                          choose('block')
                          search('')
                          show('list')
                          setPage(0)
                        }}
                      >
                        查看需调整的 {d.blocked} 张<ChevronRight size={14} />
                      </button>
                    )}
                    {priceCount > 0 && (
                      <button className="dl-link" onClick={showPrices}>
                        查看需核价的 {priceCount} 张原稿
                        <ChevronRight size={14} />
                      </button>
                    )}
                    {hasRisk && (
                      <button
                        className="dl-link"
                        onClick={() => {
                          choose('risk')
                          search('')
                          show('list')
                          setPage(0)
                        }}
                      >
                        查看有提醒的 {d.warnings} 张<ChevronRight size={14} />
                      </button>
                    )}
                  </div>
                )}
              </section>
              {!blocked && !expired && (
                <section className="dl-permission">
                  {priceCount > 0 && (
                    <label className="dl-check dl-price-permission">
                      <input
                        type="checkbox"
                        checked={prices}
                        onChange={(e) => acceptPrices(e.target.checked)}
                      />
                      已核对 {priceCount} 张原稿的价格，按原稿打包
                    </label>
                  )}
                  {hasRisk && (
                    <label className="dl-check">
                      <input
                        type="checkbox"
                        checked={accepted}
                        onChange={(e) => agreed(e.target.checked)}
                      />
                      已核对 {d.warnings} 张图片的提醒
                    </label>
                  )}
                  <label className="dl-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => tick(e.target.checked)}
                    />
                    确认打包本次清单中的 {d.total} 张成片
                  </label>
                  {onlyFiltered && <small>筛选只影响查看。打包范围仍为全部 {d.total} 张。</small>}
                </section>
              )}
            </>
          )}
            </aside>
          </>
        ) : (
          <section
            className={
              'dl-canvas dl-no-match-stage' + (pane !== 'list' ? ' is-visible' : '')
            }
            aria-label="没有匹配文件"
          >
            <SearchX size={30} />
            <h3>未找到匹配文件</h3>
            <p>
              当前搜索或筛选没有匹配项，不会显示其他文件。打包范围仍为全部 {d.total} 张，清除条件后可继续核对。
            </p>
            <button
              className="md-secondary"
              onClick={clearConditions}
            >
              清除搜索和筛选
            </button>
          </section>
        )}
      </div>
      {notify}
      {error && <Notice>{error}</Notice>}
      {receipt && (
        <div className="dl-note" role="status">
          <CheckCheck size={15} />
          {receipt}
        </div>
      )}
      <footer className="dl-footer">
        {done ? <PackageCheck size={20} /> : <ShieldCheck size={20} />}
        <div>
          <strong title={d.name}>{d.name}</strong>
          <small>
            {done
              ? formatBytes(file.size) + ' · ' + d.total + ' 张 + 清单'
              : blocked
                ? '处理标记项后才能打包'
                : '仅生成本机 ZIP，不会发布到店铺'}
          </small>
        </div>
        <div className="grow" />
        {done ? (
          <button disabled={!!pending} className="md-primary" onClick={() => void getFile(file)}>
            {pending === file.id ? (
              <LoaderCircle className="spin" size={16} />
            ) : (
              <Download size={16} />
            )}
            {d.products > 1 ? '下载总包' : '下载商品包'}
          </button>
        ) : expired && d.from_finals && finals ? (
          <button className="md-primary" onClick={finals}>返回商品定稿<ChevronRight size={16}/></button>
        ) : blocked ? (
          <button
            className="md-primary"
            disabled={disabled || !current}
            onClick={() =>
              d.compliance?.passed
                ? adjust()
                : d.from_finals && finals ? finals() : d.from_catalog
                  ? catalog()
                  : selection(d.selection_id, current?.candidate_id)
            }
          >
            {d.compliance?.passed ? '调整规格' : d.from_finals ? '回商品定稿' : d.from_catalog ? '回商品中心' : '返回选稿'}
            <ChevronRight size={16} />
          </button>
        ) : (
          <>
            <button
              className="md-soft dl-jump"
              hidden={expired || pane === 'options' || !current}
              onClick={() => {
                show('options')
                requestAnimationFrame(() =>
                  right.current?.scrollTo?.({ top: right.current.scrollHeight }),
                )
              }}
            >
              核对并确认
              <ChevronRight size={15} />
            </button>
            <button
              className={
                'md-primary dl-confirm' + (expired || pane === 'options' ? ' is-visible' : '')
              }
              disabled={
                !current ||
                disabled ||
                !checked ||
                (hasRisk && !accepted) ||
                (!!priceCount && !prices)
              }
              onClick={() => confirm(prices)}
            >
              <PackageCheck size={16} />
              确认打包 {d.total} 张
            </button>
          </>
        )}
      </footer>
    </>
  )
}
