import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Clock3,
  Eye,
  FileText,
  GalleryHorizontal,
  GalleryVerticalEnd,
  History,
  ImageOff,
  MessageCircle,
  PackageCheck,
  Pause,
  Play,
  RefreshCw,
  Search,
  ZoomIn,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { api } from '../launch/api'
import { ALL } from '../launch/model'
import { series, type Project, type Frame, type Line } from './api'
import {
  block,
  Check,
  dims,
  Empty,
  ErrorLine,
  Icon,
  Loading,
  Modal,
  phases,
  Picture,
  sections,
  states,
  unresolved,
  usePolling,
  type Space,
  type ReviewLoftScope,
} from './shared'
import {
  canStart,
  columns,
  frameId,
  important,
  notesFor,
  rowColumns,
  toggle,
  visible,
  type Filter,
} from './model'
import { Editor } from './Editor'

type View = { unit: string; id: string }
type Action = { what: 'start' | 'approve' | 'stop'; units: string[] }
type Queue = { line: Line; frame: Frame }
const labels: Record<Filter, string> = {
  all: '全部',
  new: '未制作',
  issues: '有提醒',
  comments: '有批注',
  ready: '待审稿',
  revised: '有改动',
  approved: '已通过',
}

export function Thumbnail({ f }: { f: Frame }) {
  if (!f.thumb)
    return (
      <div className="sr-copycard">
        <FileText size={19} />
        <span>{f.words}</span>
      </div>
    )
  return <Picture media={f.thumb} alt={f.label + ' ' + dims(f)} />
}
function Tile({
  line,
  f,
  view,
  compact = false,
}: {
  line: Line
  f: Frame
  view: (q: Queue) => void
  compact?: boolean
}) {
  const messages = notesFor(f, line).filter((n) => !n.resolved)
  const level = f.flags.some((w) => w.level === 'error')
    ? 'error'
    : important(f)
      ? 'attention'
      : 'manual'
  return (
    <button
      className="sr-tile"
      data-small={compact}
      data-warn={f.flags.length ? level : undefined}
      onClick={() => view({ line, frame: f })}
      aria-label={'审稿 ' + line.sku + ' ' + f.label + ' ' + dims(f)}
    >
      <div className="sr-shot">
        <Thumbnail f={f} />
        <i className="sr-enlarge">
          <ZoomIn size={19} />
        </i>
        {f.revised && !messages.length && <span className="sr-marker">已改</span>}
        {messages.length > 0 && (
          <span className="sr-marker">
            <MessageCircle size={13} />
            {messages.length}
          </span>
        )}
        {f.flags.length > 0 && (
          <span className="sr-marker flag" title={f.flags[0].message}>
            {level === 'manual' ? <Eye size={13} /> : <CircleAlert size={13} />}
            {f.flags.length}
          </span>
        )}
      </div>
      <span className="sr-tilelabel">
        <b>{f.label}</b>
        <small>{dims(f)}</small>
      </span>
      {!!f.flags.length && (
        <small className="sr-issue" title={f.flags[0].message}>
          {f.flags[0].message}
        </small>
      )}
    </button>
  )
}
function Approve({
  p,
  action,
  commit,
  space,
  close,
}: {
  p: Project
  action: Action
  commit: () => void
  space: Space
  close: () => void
}) {
  const { what, units } = action
  const picked = p.lines.filter((l) => units.includes(l.unit))
  const { busy, error } = space.ui
  const trial = !p.made
  const name =
    what === 'approve'
      ? '确认通过复审'
      : what === 'stop'
        ? '暂停本批制作'
        : trial
          ? '试做一款'
          : '继续本机制作'
  const warnings = picked.flatMap((l) =>
    l.frames
      .filter(
        (f) =>
          !l.approved_version ||
          f.revised ||
          notesFor(f, l).some((n) => n.version >= l.approved_version!),
      )
      .flatMap((f) => f.flags),
  )
  const [ack, agree] = useState(false)
  return (
    <Modal
      title={name}
      close={close}
      blocked={busy}
      footer={
        <>
          <button className="md-secondary" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="md-primary"
            disabled={busy || (what === 'approve' && !!warnings.length && !ack)}
            onClick={commit}
          >
            {what === 'stop' ? '确认暂停' : what === 'start' ? '确认制作' : '通过复审'}
            {what !== 'stop' && ' ' + picked.length + ' 款'}
          </button>
        </>
      }
    >
      <ErrorLine message={error} />
      {what === 'stop' ? (
        <p>已完成的版本继续保留，剩余商品可以稍后继续制作。</p>
      ) : (
        <>
          <p>
            {what === 'approve'
              ? '将选中版本写入「' +
                p.config.scheme.name +
                '」。保留历史版本和旧包，未补齐的内容仍需回检查表处理。'
              : '沿用当前样板制作未完成的商品，已做好的试稿不重做。全程本机处理，费用 ¥0。'}
          </p>
          <div className="sr-resume">
            {picked.map((l) => (
              <div key={l.unit}>
                <span>
                  <b>{l.sku}</b> {l.name}
                </span>
                <small>
                  {what === 'approve'
                    ? '第 ' +
                      l.version +
                      ' 版 · ' +
                      (l.affected.join('、') ||
                        (l.approved_version ? '与已通过版一致' : l.frames.length + ' 项'))
                    : l.changes
                        .filter((c) => c.status === 'make')
                        .map((c) => c.label)
                        .join('、') || '核对已有稿'}
                </small>
              </div>
            ))}
          </div>
          {what === 'approve' && warnings.length > 0 && (
            <Check label="确认已核对提醒" value={ack} onChange={agree}>
              我已逐张核对 {warnings.length} 条提醒与人工检查项
            </Check>
          )}
        </>
      )}
    </Modal>
  )
}
type Place = { filter: Filter; slot: string; q: string; bySlot: boolean; x: number; y: number }
function readPlace(key: string): Place {
  const start: Place = { filter: 'all', slot: '', q: '', bySlot: false, x: 0, y: 0 }
  try {
    const v = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (
      !v ||
      !Object.hasOwn(labels, v.filter) ||
      typeof v.slot !== 'string' ||
      typeof v.q !== 'string' ||
      typeof v.bySlot !== 'boolean' ||
      !Number.isFinite(v.x) ||
      !Number.isFinite(v.y)
    )
      return start
    return v
  } catch {
    return start
  }
}
function storePlace(key: string, position: Place) {
  try {
    sessionStorage.setItem(key, JSON.stringify(position))
  } catch {
    /* Review can continue without storage. */
  }
}
export function Review({
  space,
  uid,
  history,
  onScope,
  initialChecks,
}: {
  space: Space
  uid: string
  history: () => void
  onScope?: (scope: ReviewLoftScope | null) => void
  initialChecks?: string[]
}) {
  const { ui } = space
  const request = useRead(uid, () => series.get(uid))
  const [project, update] = useState<Project>()
  const accept = (next: Project) => update((old) => (old && old.revision > next.revision ? old : next))
  const p = project || request.data
  const polling = usePolling(p, series.get, accept)
  const locationKey = 'mira.series.layout.1.' + uid
  const [initial] = useState(() => readPlace(locationKey))
  const [filter, change] = useState<Filter>(initial.filter)
  const [slot, setSlot] = useState(initial.slot)
  const [q, query] = useState(initial.q)
  const [bySlot, layout] = useState(initial.bySlot)
  const sheet = useRef<HTMLDivElement>(null)
  const available = !!p
  useLayoutEffect(() => {
    if (!available) return
    const prev = readPlace(locationKey)
    const same = prev.q === q && prev.bySlot === bySlot && prev.filter === filter && prev.slot === slot
    const x = same ? prev.x : 0,
      y = same ? prev.y : 0
    if (sheet.current) {
      sheet.current.scrollTop = y
      sheet.current.scrollLeft = x
    }
    storePlace(locationKey, { filter, slot, q, bySlot, x, y })
  }, [available, locationKey, filter, slot, q, bySlot])
  const restoredChecks = useRef<string[]>(
    Array.isArray(initialChecks)
      ? initialChecks.filter((unit): unit is string => typeof unit === 'string')
      : [],
  )
  const restoredChecked = useRef(false)
  const [checks, select] = useState<string[]>(() => restoredChecks.current)
  const [action, ask] = useState<Action>()
  const [focus, open] = useState<View>()
  const [remembered, remember] = useState(false)
  const storage = 'mira.series.focus.' + uid
  useEffect(() => {
    if (!p || remembered) return
    remember(true)
    try {
      const a = JSON.parse(sessionStorage.getItem(storage) || 'null')
      if (a && p.lines.some((l) => l.unit === a.unit && l.frames.some((f) => frameId(f) === a.id)))
        open(a)
    } catch {
      /* No saved location. */
    }
  }, [p, remembered, storage])
  useEffect(() => {
    if (!remembered) return
    try {
      if (focus) sessionStorage.setItem(storage, JSON.stringify(focus))
      else sessionStorage.removeItem(storage)
    } catch {
      /* review without session storage */
    }
  }, [focus, remembered, storage])
  const scopeReady = !!p && p.plan === ui.plan.id
  const scopeRows = scopeReady && p ? visible(p, q, filter, slot) : []
  const scopeChosen = checks.length
    ? scopeRows.filter((line) => checks.includes(line.unit))
    : scopeRows
  const scopeChecks = checks.filter((unit) => scopeRows.some((line) => line.unit === unit))
  const scopeStaleUnits = scopeChosen.filter((line) => line.stale).map((line) => line.unit)
  const scopeError = !p
    ? request.issue
    : p && p.plan !== ui.plan.id
      ? '此批次属于另一店铺方案'
      : undefined
  const scopePayload = scopeReady
    ? JSON.stringify({
        rows: scopeChosen.map((line) => [line.unit, line.sku, line.stamp]),
        checks: scopeChecks,
        staleUnits: scopeStaleUnits,
      })
    : ''
  useEffect(() => {
    if (!p || p.plan !== ui.plan.id || restoredChecked.current) return
    const requested = restoredChecks.current
    if (!requested.length) return
    restoredChecked.current = true
    const valid = requested.filter((unit) => p.lines.some((line) => line.unit === unit))
    if (!valid.length)
      ui.tell('原勾选商品已变化，未自动扩大审稿范围，请重新选择')
    else if (valid.length < requested.length)
      ui.tell('部分原勾选商品已失效，已保留仍有效的 ' + valid.length + ' 款勾选')
  }, [p, ui])
  useLayoutEffect(() => {
    if (!onScope) return
    if (!scopeReady) {
      onScope({
        ready: false,
        error: scopeError,
        units: [],
        skus: [],
        stamps: [],
        checks: [],
        staleUnits: [],
      })
      return
    }
    const parsed = JSON.parse(scopePayload) as {
      rows: [string, string, string][]
      checks: string[]
      staleUnits: string[]
    }
    onScope({
      ready: true,
      units: parsed.rows.map(([unit]) => unit),
      skus: parsed.rows.map(([, sku]) => sku),
      stamps: parsed.rows.map(([, , stamp]) => stamp),
      checks: parsed.checks,
      staleUnits: parsed.staleUnits,
    })
  }, [onScope, scopeReady, scopeError, scopePayload])
  useEffect(() => () => onScope?.(null), [onScope])
  if (!p)
    return request.issue ? (
      <ErrorLine message={request.issue} retry={request.retry} />
    ) : (
      <Loading>正在找回批次</Loading>
    )
  if (p.plan !== ui.plan.id)
    return (
      <Empty title="此批次属于另一店铺方案" desc="请从对应方案的制作记录打开。">
        <button className="md-secondary" onClick={space.back}>
          回检查表
        </button>
      </Empty>
    )
  const busy = p.status === 'running'
  const locked = ui.busy || busy
  const rows = scopeRows
  const revisedOnly = filter === 'revised'
  const audit = (l: Line) => l.status === 'ready' && !block(l)
  const chosen = scopeChosen
  const ready = chosen.filter(audit)
  const todo = chosen.filter(canStart)
  const passed = chosen.filter((l) => l.status === 'approved' && !l.stale)
  const complete = !!p.made && p.made === p.total
  const refreshed = () => void ui.act(async () => accept(await series.get(uid)))
  const close = () => {
    ui.fail('')
    ask(undefined)
  }
  const review = (a: Action) => {
    ui.fail('')
    ask(a)
  }
  const commit = () =>
    void ui.act(async () => {
      if (!action) return
      const { what, units } = action
      const next = await (what === 'approve'
        ? series.approve(p, units)
        : what === 'stop'
          ? series.stop(p)
          : series.start(p, units))
      accept(next)
      select([])
      close()
      if (
        what === 'approve' &&
        (filter === 'revised' || filter === 'ready') &&
        !visible(next, q, filter, slot).length
      )
        change('all')
      if (what === 'approve') {
        space.sync()
        ui.tell('已通过 ' + units.length + ' 款，历史稿件已保留')
      }
    })
  const deliver = () =>
    void ui.act(async () => {
      const ids = passed.map((l) => l.unit)
      const board = await api.board(p.plan, ALL, ids)
      const selected = ids.map((id) => board.selected.find((r) => r.unit === id))
      if (selected.some((r, i) => !r || r.stamp !== passed[i].stamp)) {
        accept(await series.get(uid))
        throw Error('商品已变更，请先核对当前方案')
      }
      if (!selected.some((r) => r?.state === 'ready'))
        throw Error('通过的稿件仍有缺项或待核对内容，请从上新检查表处理')
      ui.go({ type: 'prepare', rows: board.selected })
    })
  const view = ({ line, frame }: Queue) => {
    ui.fail('')
    open({ unit: line.unit, id: frameId(frame) })
  }
  const target = p.lines.find((l) => l.unit === focus?.unit)
  const frame = target?.frames.find((f) => frameId(f) === focus?.id)
  const sequence = rows.flatMap((line) =>
    line.frames
      .filter((f) => (!slot || slot === f.key) && (!revisedOnly || f.revised))
      .map((frame) => ({ line, frame })),
  )
  const all = !!rows.length && rows.every((l) => checks.includes(l.unit))
  const cols = columns(p, slot).filter(
    ([id]) => !revisedOnly || rows.some((l) => rowColumns(l).get(id)?.revised),
  )
  const opts = sections(p.config)
  const toggleAll = (v: boolean) =>
    select(
      v
        ? Array.from(new Set([...checks, ...rows.map((l) => l.unit)]))
        : checks.filter((x) => !rows.some((l) => l.unit === x)),
    )
  function header(l: Line) {
    const notes = unresolved(l)
    const missing = l.changes.filter((c) => c.status === 'missing' || c.status === 'review')
    return (
      <div className="sr-product">
        <div className="sr-inline">
          <Check
            label={'选择 ' + l.sku}
            value={checks.includes(l.unit)}
            onChange={() => select(toggle(checks, l.unit))}
          />
          <div>
            <b title={l.name}>{l.name}</b>
            <small>{l.sku}</small>
          </div>
        </div>
        <span
          className="sr-pill"
          data-kind={l.stale || l.error ? 'conflict' : l.status === 'approved' ? 'new' : undefined}
        >
          {l.stale ? '资料已变更' : states[l.status]}
          {l.version > 0 ? ' · v' + l.version : ''}
        </span>
        {!!notes.length && (
          <button
            className="la-link"
            onClick={() => {
              const f = l.frames.find((x) => notesFor(x, l).some((n) => !n.resolved))
              if (f) view({ line: l, frame: f })
            }}
          >
            <MessageCircle size={13} />
            {notes.length} 条待处理
          </button>
        )}
        {l.error && <small className="sr-err">{l.error}</small>}
        {!!missing.length && (
          <small title={missing.map((c) => c.note).join('、')}>{missing.length} 项需核对资料</small>
        )}
        {l.affected.length > 0 && (
          <small title={l.affected.join('、')}>本次改动 {l.affected.length} 项</small>
        )}
        {(l.stale || missing.length > 0 || l.status === 'failed') && (
          <button
            className="la-link"
            disabled={locked}
            onClick={() => ui.go({ type: 'product', unit: l.unit })}
          >
            查看方案
            <ChevronRight size={13} />
          </button>
        )}
        {canStart(l) && !busy && (
          <button className="la-link" onClick={() => review({ what: 'start', units: [l.unit] })}>
            {!p!.made ? '先试这款' : l.status === 'failed' ? '重试这款' : '制作这款'}
          </button>
        )}
        {audit(l) && !busy && (
          <button className="la-link" onClick={() => review({ what: 'approve', units: [l.unit] })}>
            通过这款
            <ChevronRight size={13} />
          </button>
        )}
      </div>
    )
  }
  return (
    <>
      <main className="sr-review">
        <header className="sr-split">
          <div className="sr-inline">
            <Icon label="查看其他批次" click={history}>
              <History size={18} />
            </Icon>
            <div className="sr-review-name">
              <h2>{p.name}</h2>
              <small>
                {p.status === 'open'
                  ? complete
                    ? '待复审'
                    : p.made
                      ? '待继续'
                      : '待试做'
                  : phases[p.status]}{' '}
                · 已制作 {p.made} / {p.total} 款 · 通过 {p.approved} 款
              </small>
            </div>
            <span className="sr-meter">
              <i>
                <i style={{ width: (p.made / p.total) * 100 + '%' }} />
              </i>
            </span>
          </div>
          <div className="sr-inline">
            <Icon label="刷新成片" click={refreshed} disabled={ui.busy}>
              <RefreshCw size={16} />
            </Icon>
            <div className="sr-group">
              <button aria-pressed={!bySlot} onClick={() => layout(false)}>
                <GalleryHorizontal size={15} />
                按商品
              </button>
              <button aria-pressed={bySlot} onClick={() => layout(true)}>
                <GalleryVerticalEnd size={15} />
                按图位
              </button>
            </div>
          </div>
        </header>
        <div className="sr-rbar sr-split">
          <div className="sr-inline">
            <Check label="选中当前结果" value={all} disabled={!rows.length} onChange={toggleAll} />
            <div className="sr-chips">
              {(Object.keys(labels) as Filter[]).map((k) => (
                <button
                  key={k}
                  onClick={() => {
                    change(k)
                    select([])
                  }}
                  aria-pressed={k === filter}
                >
                  {labels[k]} <span>{visible(p, q, k, slot).length}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="sr-inline">
            <select
              aria-label="筛选图位"
              value={slot}
              onChange={(e) => {
                setSlot(e.target.value)
                select([])
              }}
            >
              <option value="">全部图文</option>
              {opts.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <label className="sr-search">
              <Search size={14} />
              <input
                type="search"
                placeholder="搜索本批"
                aria-label="搜索成片"
                value={q}
                onChange={(e) => {
                  query(e.target.value)
                  select([])
                }}
              />
            </label>
          </div>
        </div>
        <ErrorLine message={polling || p.error} />
        {p.status === 'interrupted' && (
          <div className="sr-hint">上次制作中断。完成的稿件已经保留，可勾选剩余商品继续。</div>
        )}
        {!rows.length ? (
          <Empty title="当前没有匹配结果" desc="试试其他货号或查看本批全部成片。">
            <button
              className="md-secondary"
              onClick={() => {
                change('all')
                query('')
                setSlot('')
              }}
            >
              查看全部
            </button>
          </Empty>
        ) : (
          <div
            className="sr-reviewbody sr-scroll"
            ref={sheet}
            onScroll={(e) => {
              const { scrollLeft: x, scrollTop: y } = e.currentTarget
              storePlace(locationKey, { filter, slot, q, bySlot, x, y })
            }}
          >
            {bySlot ? (
              <div className="sr-contact">
                <div
                  className="sr-contactcol"
                  data-pair={rows.length <= 2 && cols.length === 1}
                  data-trio={rows.length === 3 && cols.length === 1}
                >
                  {rows.map((l) => {
                    const grouped = rowColumns(l)
                    return (
                      <section
                        key={l.unit}
                        style={{ gridRow: 'span ' + (1 + Math.max(cols.length, 1)) }}
                      >
                        {header(l)}
                        {cols.length ? (
                          cols.map(([id, column]) => {
                            const f = grouped.get(id)
                            if (revisedOnly && !f?.revised)
                              return (
                                <div key={id} className="sr-gap">
                                  沿用通过稿
                                </div>
                              )
                            return f ? (
                              <Tile key={id} f={f} line={l} view={view} compact />
                            ) : (
                              <div key={id} className="sr-gap">
                                <ImageOff size={19} />
                                {column.label}
                                {l.version ? '未补齐' : '待制作'}
                              </div>
                            )
                          })
                        ) : (
                          <small>{l.version ? '此图位留空' : '待制作'}</small>
                        )}
                      </section>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div
                className="sr-proofsheet"
                style={{ '--columns': Math.max(cols.length, 1) } as CSSProperties}
              >
                {rows.map((l) => {
                  const grouped = rowColumns(l)
                  return (
                    <article key={l.unit}>
                      {header(l)}
                      {l.frames.length && cols.length ? (
                        cols.map(([id, c]) => {
                          const f = grouped.get(id)
                          if (revisedOnly && !f?.revised)
                            return (
                              <div key={id} className="sr-gap">
                                沿用通过稿
                              </div>
                            )
                          return f ? (
                            <Tile key={id} line={l} f={f} view={view} />
                          ) : (
                            <div key={id} className="sr-gap">
                              <ImageOff size={19} />
                              {c.label}未补齐
                            </div>
                          )
                        })
                      ) : (
                        <div className="sr-wait">
                          <Clock3 size={17} />
                          {l.version
                            ? '所选图位暂无成片'
                            : l.changes
                                .filter((c) => c.status === 'make')
                                .map((c) => c.label)
                                .join('、') || '核对已有图文'}
                          <small>{l.version ? '请回到方案补齐' : l.error || '等待制作'}</small>
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </main>
      <footer className="sr-footer">
        <div className="sr-inline">
          <span>{checks.length ? '已选 ' + chosen.length + ' 款' : '当前 ' + rows.length + ' 款'}</span>
          {!!checks.length && (
            <button className="la-link" onClick={() => select([])}>
              取消选择
            </button>
          )}
          {!!p.notes && (
            <button
              className="la-link"
              onClick={() => {
                change('comments')
                query('')
                setSlot('')
                select([])
              }}
            >
              <MessageCircle size={15} />
              {p.notes} 条待处理
            </button>
          )}
          {!busy && !!chosen.filter((l) => l.status === 'ready' && block(l)).length && (
            <small>先处理错误与批注再复审</small>
          )}
        </div>
        <div className="sr-inline">
          {!!passed.length && (
            <button
              className={complete && !ready.length ? 'md-primary' : 'md-secondary'}
              disabled={locked}
              onClick={deliver}
            >
              <PackageCheck size={16} />
              检查交付 · {passed.length} 款
            </button>
          )}
          {!!ready.length && (
            <button
              className={todo.length ? 'md-secondary' : 'md-primary'}
              disabled={locked}
              onClick={() => review({ what: 'approve', units: ready.map((l) => l.unit) })}
            >
              <CheckCheck size={16} />
              复审通过 · {ready.length} 款
            </button>
          )}
          {busy ? (
            <button
              className="md-secondary"
              disabled={ui.busy}
              onClick={() => review({ what: 'stop', units: [] })}
            >
              <Pause size={15} />
              暂停制作
            </button>
          ) : (
            !!todo.length && (
              <button
                className="md-primary"
                disabled={locked}
                onClick={() =>
                  review({ what: 'start', units: (p.made ? todo : todo.slice(0, 1)).map((l) => l.unit) })
                }
              >
                <Play size={14} />
                {p.made ? '继续制作 · ' + todo.length + ' 款' : '试做第一款'}
              </button>
            )
          )}
          {!busy && !ready.length && !passed.length && !todo.length && (
            <button className="md-secondary" onClick={space.back}>
              回检查表
              <ArrowRight size={15} />
            </button>
          )}
        </div>
      </footer>
      {action && <Approve action={action} p={p} space={space} commit={commit} close={close} />}
      {target && frame && (
        <Editor
          key={target.unit + frameId(frame)}
          line={target}
          f={frame}
          space={space}
          project={p}
          accept={accept}
          sequence={sequence}
          view={view}
          close={() => {
            ui.fail('')
            open(undefined)
          }}
        />
      )}
    </>
  )
}
