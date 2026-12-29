import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Boxes, ChevronRight, History, Plus, RefreshCw, Rows3 } from 'lucide-react'
import { DeskDialog, DeskHeader, useAction } from '../DeskUI'
import type { DeskProps } from '../DeskWindows'
import { withCatalogOrigin } from '../desk'
import { useCatalogRead as useRead } from '../catalogState'
import { api, id, type Plan, type Row, type Search } from './api'
import { ALL, type Panel, type Ui } from './model'
import { Discard, Feedback, Loading } from './Common'
import { Matrix, Rail } from './Matrix'
import { Profile, PlanEditor } from './Setup'
import { Inspector } from './Inspector'
import { Revise } from './Revise'
import { Planner, Run } from './Planner'
import { Archives, Pack, Prepare } from './Pack'
import './launch.css'

const SeriesStudio = lazy(()=>import('../series/Workspace'))
const storage = 'mira.launch.plan.1'
function remembered() {
  try {
    return sessionStorage.getItem(storage) || ''
  } catch {
    return ''
  }
}
const selectionKey = storage + '.selected'
function previousSelection(plan: string, unit: string) {
  if (!plan || unit) return []
  try {
    const value = JSON.parse(sessionStorage.getItem(selectionKey) || 'null')
    if (value?.plan === plan && Array.isArray(value.ids)) return id.array().max(30).parse(value.ids)
  } catch {
    /* A new selection is always available. */
  }
  return []
}
export function entry(win: DeskProps['win']) {
  const url = new URL(location.href)
  const key = (k: string) => {
    const text = url.searchParams.get(k)
    return id.safeParse(text).success ? text || '' : ''
  }
  const plan = win.launchPlan || key('launchPlan') || remembered()
  const unit = win.launchUnit || key('unit')
  const pack = win.launchPack || key('pack'),
    run = key('run')
  let panel: Panel | undefined
  const series = url.searchParams.get('series')
  const seriesProject =
    (win.seriesProject && id.safeParse(win.seriesProject).success ? win.seriesProject : '') ||
    key('series')
  const seriesChecks =
    win.seriesProject &&
    seriesProject === win.seriesProject &&
    Array.isArray(win.seriesChecks)
      ? win.seriesChecks.filter((unit): unit is string => typeof unit === 'string')
      : undefined
  if (win.launchPane==='intake' || series==='import') panel={type:'series',mode:'import'}
  else if (win.launchPane==='series'||series==='studio'||series==='history'||seriesProject)
    panel={
      type:'series',
      mode:series==='history'?'history':'studio',
      project:seriesProject,
      ...(seriesChecks?.length ? { checks: seriesChecks } : {}),
    }
  else if (pack) panel = { type: 'pack', id: pack }
  else if (run) panel = { type: 'run', id: run }
  else if (win.launchPane === 'history') panel = { type: 'history', tab: 'packs' }
  else if (unit && (win.launchPane === 'product' || key('unit'))) panel = { type: 'product', unit }
  return { plan, unit, panel }
}
function PanelView({ ui, panel: p }: { ui: Ui; panel: Panel }) {
  switch (p.type) {
    case 'series':
      return <Suspense fallback={<Loading>正在载入系列出图</Loading>}><SeriesStudio ui={ui} initial={p}/></Suspense>
    case 'plan':
      return <PlanEditor ui={ui} duplicate={!!p.duplicate} />
    case 'card':
      return <Profile ui={ui} unit={p.unit} sample={p.sample} />
    case 'product':
      return <Inspector ui={ui} unit={p.unit} tab={p.tab} />
    case 'order':
      return <Planner ui={ui} rows={p.rows} command={p.text} slot={p.slot} />
    case 'run':
      return <Run ui={ui} id={p.id} />
    case 'revise':
      return <Revise ui={ui} rows={p.rows} field={p.field} />
    case 'history':
      return <Archives ui={ui} initial={p.tab} />
    case 'prepare':
      return <Prepare ui={ui} rows={p.rows} />
    case 'pack':
      return <Pack ui={ui} id={p.id} />
  }
}
export default function Workspace({ s, win, close }: DeskProps) {
  const a = useAction()
  const [initial] = useState(() => entry(win))
  const [chosen, setPlan] = useState(initial.plan)
  const [serial, bump] = useState(0)
  const [q, search] = useState<Search>({ ...ALL, focus: initial.unit || undefined })
  const [panel, setPanel] = useState<Panel | undefined>(initial.panel)
  const [dirty, setDirty] = useState(false)
  const [queued, defer] = useState<{ next: () => void }>()
  const [rows, select] = useState<Row[]>([])
  const [remember, restore] = useState(() => previousSelection(initial.plan, initial.unit))
  const [collapsed, fold] = useState(false)
  const find = useRef<HTMLInputElement>(null)
  const [plans, savePlans] = useState<Plan[]>([])
  const list = useRead('plans:' + serial, api.plans)
  useEffect(() => {
    if (list.data) savePlans(list.data)
  }, [list.data])
  const plan = plans.find((p) => p.id === chosen) || plans[0]
  const active = plan?.id
  const state = useRead(
    active ? JSON.stringify([active, q, serial]) : '',
    () =>
      api.board(
        active,
        q,
        remember.length && active === initial.plan ? remember : rows.map((r) => r.unit),
      ),
    q.query ? 150 : 0,
  )
  const board = state.data
  const initialPane = useRef(win.launchPane)
  useEffect(() => {
    if (!board || initialPane.current !== 'revise') return
    initialPane.current = undefined
    const r = board.rows.find((x) => x.unit === initial.unit)
    if (r) setPanel({ type: 'revise', rows: [r], field: 'price' })
  }, [board, initial])
  useEffect(() => {
    if (!board) return
    const seen = new Map([...board.rows, ...board.selected].map((r) => [r.unit, r]))
    select((old) =>
      remember.length && active === initial.plan
        ? board.selected
        : old.map((r) => seen.get(r.unit) || r),
    )
    if (remember.length) restore([])
  }, [board])
  useEffect(() => {
    if (!active || remember.length) return
    try {
      sessionStorage.setItem(
        selectionKey,
        JSON.stringify({ plan: active, ids: rows.map((r) => r.unit) }),
      )
    } catch {
      /* Selections still work in memory when storage is disabled. */
    }
  }, [active, rows, remember])
  function go(next?: Panel) {
    a.fail('')
    setPanel(next)
    setDirty(false)
  }
  function guard(next: () => void) {
    if (a.busy) return
    if (dirty) {
      defer({ next })
      return
    }
    next()
  }
  function back() {
    guard(() => {
      if (panel) go()
      else close()
    })
  }
  function refresh(row?: Row) {
    if (row) {
      select((old) => old.map((o) => (o.unit === row.unit ? row : o)))
      search((prev) => ({ ...prev, focus: row.unit }))
    }
    bump((x) => x + 1)
  }
  function jump(p: Plan) {
    savePlans((prev) =>
      prev.some((v) => v.id === p.id) ? prev.map((v) => (v.id === p.id ? p : v)) : [...prev, p],
    )
    setPlan(p.id)
    restore([])
    select([])
    search(ALL)
    go()
    refresh()
  }
  useEffect(() => {
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    if (!active) return
    try {
      sessionStorage.setItem(storage, active)
    } catch {
      /* direct URL remains available */
    }
    const u = new URL(location.href)
    u.searchParams.set('home', 'launch')
    u.searchParams.set('launchPlan', active)
    if (panel?.type === 'product') u.searchParams.set('unit', panel.unit)
    if (panel?.type === 'run') u.searchParams.set('run', panel.id)
    if (panel?.type === 'pack') u.searchParams.set('pack', panel.id)
    history.replaceState(history.state, '', u.href)
    return () => {
      const here = new URL(location.href)
      if (here.searchParams.get('home') !== 'launch') return
      here.searchParams.set('home', '')
      for (const k of ['launchPlan', 'unit', 'run', 'pack','series']) here.searchParams.delete(k)
      history.replaceState(history.state, '', here.href)
    }
  }, [panel, active])
  useLayoutEffect(() => {
    if (panel) return
    const element = find.current?.closest('dialog')
    function hotkey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        find.current?.focus()
        find.current?.select()
      }
    }
    element?.addEventListener('keydown', hotkey)
    return () => element?.removeEventListener('keydown', hotkey)
  }, [panel, active])
  const ui: Ui | undefined = plan
    ? {
        ...a,
        plan: board?.plan || plan,
        go,
        guard,
        back,
        setDirty,
        refresh,
        jump,
        open: (w) => guard(() => s.showWork(withCatalogOrigin(w, win))),
      }
    : undefined
  const viewError = state.issue || list.issue
  return (
    <DeskDialog title="批量上新" className="la" close={back}>
      <DeskHeader title="批量上新" close={back} disabled={a.busy}>
        <button
          aria-label="刷新上新检查表"
          className="md-icon la-reload"
          onClick={() => refresh()}
          title="刷新上新检查表"
        >
          <RefreshCw size={15} />
        </button>
        <button
          className="md-secondary la-link-catalog"
          onClick={() => s.showWork({ view: 'catalog', catalogId: win.catalogId })}
          aria-label="商品中心"
        >
          <Boxes size={15} />
          <span>商品中心</span>
          <ChevronRight size={13} />
        </button>
        <button
          className="md-secondary la-hist"
          disabled={!plan}
          aria-label="上新记录"
          onClick={() => go({ type: 'history', tab: 'packs' })}
        >
          <History size={16} />
          <span>上新记录</span>
        </button>
        <button
          className="md-primary la-add"
          disabled={!plan}
          aria-label="新建商品档案"
          onClick={() => go({ type: 'card' })}
        >
          <Plus size={17} />
          <span>新建商品</span>
        </button>
      </DeskHeader>
      {ui ? (
        <div className="la-body" data-mini={collapsed}>
          <Rail
            ui={ui}
            plans={plans}
            compact={collapsed}
            fold={() => fold((v) => !v)}
            serial={serial}
          />
          <Matrix
            ui={ui}
            board={board}
            plans={plans}
            issue={viewError}
            input={find}
            query={q}
            search={search}
            rows={rows}
            select={select}
          />
          {panel && (
            <PanelView
              key={
                panel.type +
                (panel.type === 'plan'
                  ? String(panel.duplicate)
                  : 'id' in panel
                    ? panel.id
                    : 'unit' in panel
                      ? panel.unit
                      : '')
              }
              ui={ui}
              panel={panel}
            />
          )}
        </div>
      ) : (
        <Loading issue={viewError} retry={list.retry}>
          <Rows3 size={18} />
          正在打开店铺方案
        </Loading>
      )}
      {!panel && <Feedback ui={a} />}
      {queued && (
        <Discard
          stay={() => defer(undefined)}
          leave={() => {
            defer(undefined)
            setDirty(false)
            queued.next()
          }}
        />
      )}
    </DeskDialog>
  )
}
