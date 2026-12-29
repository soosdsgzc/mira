import { useEffect, useRef, useState } from 'react'
import {
  Aperture,
  Camera,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Clock3,
  FileInput,
  GalleryHorizontal,
  LoaderCircle,
  X,
} from 'lucide-react'
import { DeskDialog } from '../DeskUI'
import { BrandName } from '../StudioMark'
import { api, type Row } from '../launch/api'
import { ALL, type Ui, type Panel } from '../launch/model'
import { useCatalogRead as useRead } from '../catalogState'
import { series, type Summary } from './api'
import {
  Loading,
  Empty,
  ErrorLine,
  Icon,
  Modal,
  phases,
  short,
  type Space,
  type ReviewLoftScope,
} from './shared'
import { Intake } from './Intake'
import { Studio } from './Studio'
import { Review } from './Review'
import './series.css'

type Mode = 'import' | 'studio' | 'history' | 'review'

function loftSkuList(skus: string[]) {
  const unique = Array.from(new Set(skus.map((sku) => sku.trim()).filter(Boolean)))
  if (!unique.length) return ''
  const shown = unique.slice(0, 3).join('、')
  if (unique.length > 3) return shown + ' 等共 ' + unique.length + ' 款'
  if (unique.length > 1) return shown + '（共 ' + unique.length + ' 款）'
  return shown
}

function loftChangedMessage(skus: string[]) {
  const names = loftSkuList(skus)
  return (
    '当前审稿商品已变化或部分商品缺失，未打开实景摄影棚；' +
    (names ? names + ' 资料已变更。' : '所选商品资料已变更。') +
    '请到对应商品查看方案，或只勾选资料未变的商品再搭棚；不会自动跳过、改选或扩大范围。'
  )
}

function loftMissingMessage(skus: string[]) {
  const names = loftSkuList(skus)
  return (
    '部分审稿商品已不在当前方案中，未打开实景摄影棚；' +
    (names ? names + ' 已不在当前方案中。' : '所选商品已不在当前方案中。') +
    '请刷新本批核对商品是否仍在当前方案，或只勾选仍有效的商品再搭棚；不会自动跳过、改选或扩大范围。'
  )
}
const tabs = [
  ['import', '导入商品', FileInput],
  ['studio', '参考试样', Aperture],
  ['review', '看成片', GalleryHorizontal],
] as const
export default function SeriesWorkspace({
  ui,
  initial,
}: {
  ui: Ui
  initial: Extract<Panel, { type: 'series' }>
}) {
  const [page, go] = useState<Mode>(initial.project ? 'review' : initial.mode || 'studio')
  const [project, load] = useState(initial.project)
  const [rows, select] = useState<Row[]>(initial.seed || [])
  const [turn, bump] = useState(0)
  const [dirty, cache] = useState(false)
  const [queued, queue] = useState<{ run: () => void }>()
  const [reviewScope, setReviewScope] = useState<ReviewLoftScope | null>(null)
  const [returnedChecks, setReturnedChecks] = useState<
    { project: string; units: string[] } | undefined
  >(() => {
    const units = Array.isArray(initial.checks)
      ? initial.checks.filter((unit): unit is string => typeof unit === 'string')
      : []
    return initial.project && units.length ? { project: initial.project, units } : undefined
  })
  useEffect(() => {
    if (returnedChecks) setReturnedChecks(undefined)
  }, [])
  const landing = useRef(true)
  const id = ui.plan.id
  const guard = (run: () => void) => {
    if (ui.busy) return
    if (dirty) {
      queue({ run })
      return
    }
    ui.fail('')
    run()
  }
  const back = () =>
    guard(() => {
      ui.refresh()
      ui.go()
    })
  const nav = (p: Mode) =>
    guard(() => {
      if (p === 'studio' && rows.length) {
        void ui.act(async () => {
          const fresh = await api.board(
            id,
            ALL,
            rows.map((r) => r.unit),
          )
          select(rows.flatMap((old) => fresh.selected.filter((v) => v.unit === old.unit)))
          if (fresh.selected.length < rows.length) ui.tell('部分商品已移出方案，已更新选中列表')
          go(p)
          bump((v) => v + 1)
        })
        return
      }
      go(p)
      bump((v) => v + 1)
    })
  function open(uid: string) {
    cache(false)
    load(uid)
    go('review')
    bump((x) => x + 1)
  }
  const sync = () => {
    ui.refresh()
    bump((x) => x + 1)
  }
  const space: Space = {
    ui,
    rows,
    select,
    open,
    beginImport: () => nav('import'),
    back,
    cache,
    sync,
    leave: guard,
  }
  useEffect(() => {
    const u = new URL(location.href)
    u.searchParams.set('home', 'launch')
    u.searchParams.set('launchPlan', id)
    u.searchParams.set('series', page === 'review' ? project || 'history' : page)
    history.replaceState(history.state, '', u.href)
    return () => {
      const url = new URL(location.href)
      url.searchParams.delete('series')
      history.replaceState(history.state, '', url.href)
    }
  }, [id, page, project])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  // Keep form errors where the user can see them even when a confirmation dialog is open.
  useEffect(() => {
    if (landing.current) {
      ui.fail('')
      landing.current = false
    }
  }, [ui])
  const imported = async (units: string[]) => {
    const data = await api.board(id, ALL, units)
    select(data.selected)
    cache(false)
    go('studio')
    sync()
  }
  const reviewing = page === 'review'
  const reviewReady = reviewing && reviewScope?.ready === true
  const reviewCount = reviewReady ? reviewScope.units.length : 0
  function openLoft(selected: Row[], seriesProject?: string, seriesChecks?: string[]) {
    const checks = Array.isArray(seriesChecks)
      ? Array.from(
          new Set(seriesChecks.filter((unit): unit is string => typeof unit === 'string')),
        )
      : []
    space.ui.open({
      view: 'loft',
      fromSeries: true,
      launchPlan: id,
      launchPane: 'series',
      ...(seriesProject ? { seriesProject } : {}),
      ...(checks.length ? { seriesChecks: checks } : {}),
      loftIntake: {
        kind: 'series',
        items: selected.map((row) => ({
          unit: row.unit || null,
          sku: row.sku,
          name: row.name || row.sku,
          source_photo: row.source_photo ?? null,
          media: row.cover?.media ?? null,
          ref: row.cover?.ref ?? null,
        })),
      },
    })
  }
  function openReviewLoft(scope: ReviewLoftScope, seriesProject?: string) {
    if (!scope.ready) {
      ui.fail(scope.error || '正在读取当前审稿范围，请稍候再试')
      return
    }
    const units = scope.units
    if (!units.length) {
      ui.fail('当前审稿范围没有可带入摄影棚的商品，请调整筛选或勾选后再试')
      return
    }
    if (units.length > 20) {
      ui.fail(
        '实景摄影棚最多 20 款，请先在当前审稿范围减少选择（当前 ' +
          units.length +
          ' 款），不会自动截断或创建无法保存的稿',
      )
      return
    }
    const staleUnits = scope.staleUnits.filter((unit) => units.includes(unit))
    if (staleUnits.length) {
      ui.fail(
        loftChangedMessage(
          staleUnits.map((unit) => scope.skus[units.indexOf(unit)] || unit),
        ),
      )
      return
    }
    void ui.act(async () => {
      const board = await api.board(id, ALL, units)
      const returned = board.selected
      if (returned.length !== units.length) {
        const present = new Set(returned.map((row) => row.unit))
        const missingUnits = units.filter((unit) => !present.has(unit))
        const outOfOrder = units.filter((unit, index) => returned[index]?.unit !== unit)
        const affectedUnits = missingUnits.length
          ? missingUnits
          : outOfOrder.length
            ? outOfOrder
            : units
        throw Error(
          loftMissingMessage(
            affectedUnits.map((unit) => scope.skus[units.indexOf(unit)] || unit),
          ),
        )
      }
      const affected: string[] = []
      for (let index = 0; index < units.length; index++) {
        const unit = units[index]
        const row = returned[index]
        if (!row || row.unit !== unit) {
          affected.push(scope.skus[index] || unit)
          continue
        }
        if (row.sku !== scope.skus[index] || row.stamp !== scope.stamps[index]) {
          affected.push(scope.skus[index] || row.sku || unit)
        }
      }
      if (affected.length) throw Error(loftChangedMessage(affected))
      openLoft(returned, seriesProject, scope.checks)
    })
  }
  function loftFromHeader() {
    guard(() => {
      if (reviewing) {
        const scope = reviewScope
        if (!scope?.ready) {
          ui.fail(scope?.error || '当前审稿范围尚未就绪，请稍候再试')
          return
        }
        openReviewLoft(scope, project || undefined)
        return
      }
      if (!rows.length) return
      if (rows.length > 20) {
        ui.fail(
          '实景摄影棚最多 20 款，请先在系列出图减少选择（当前 ' +
            rows.length +
            ' 款），不会自动截断或创建无法保存的稿',
        )
        return
      }
      openLoft(rows)
    })
  }
  const loftTitle = reviewing
    ? !reviewReady
      ? reviewScope?.error
        ? '审稿范围未就绪：' + reviewScope.error
        : '正在读取当前审稿范围，请稍候'
      : !reviewCount
        ? '当前筛选或勾选没有可带入摄影棚的商品'
        : reviewCount > 20
          ? '实景摄影棚最多 20 款，请先在当前审稿范围减少选择（当前 ' +
            reviewCount +
            ' 款）'
          : '把当前审稿范围的 ' +
            reviewCount +
            ' 款商品带入实景摄影棚（不改动原商品记录）'
    : !rows.length
      ? '先选择商品，再带入实景摄影棚'
      : rows.length > 20
        ? '实景摄影棚最多 20 款，请先在系列出图减少选择（当前 ' + rows.length + ' 款）'
        : '把已选的 ' + rows.length + ' 款商品带入实景摄影棚（不改动原商品记录）'
  const loftDisabled =
    ui.busy || (reviewing ? !reviewReady || !reviewCount : !rows.length)
  const attr = page === 'history' ? 'review' : page
  return (
    <DeskDialog title="系列出图与审稿" className="la ms" close={back}>
      <header className="sr-header">
        <div className="sr-start">
          <Icon label="返回上新检查表" click={back}>
            <ArrowLeft size={18} />
          </Icon>
          <span className="sr-brand">
            <BrandName />
          </span>
          <b>系列出图</b>
          <span className="sr-store">
            <ChevronRight size={13} />
            <span title={ui.plan.scheme.name}>{ui.plan.scheme.name}</span>
          </span>
        </div>
        <nav aria-label="系列出图流程">
          {tabs.map(([key, title, Symbol]) => (
            <button
              key={key}
              aria-current={attr === key ? 'page' : undefined}
              onClick={() => {
                if (attr !== key || page === 'history')
                  nav(key === 'review' && !project ? 'history' : key)
              }}
            >
              <Symbol size={16} />
              {title}
            </button>
          ))}
        </nav>
        <div className="sr-end">
          {ui.busy && <LoaderCircle size={16} aria-label="本机处理中" className="spin" />}
          <button
            type="button"
            className="sr-loft"
            aria-label="用已选商品搭摄影棚"
            title={loftTitle}
            disabled={loftDisabled}
            onClick={loftFromHeader}
          >
            <Camera size={16} />
            <span>
              搭摄影棚{reviewing && reviewReady ? ' · ' + reviewCount + ' 款' : ''}
            </span>
          </button>
          <button aria-label="制作记录" onClick={() => nav('history')} aria-pressed={page === 'history'}>
            <Clock3 size={16} />
            <span>制作记录</span>
          </button>
          <Icon label="关闭系列出图" click={back}>
            <X size={17} />
          </Icon>
        </div>
      </header>
      {page === 'import' && <Intake space={space} done={imported} />}
      {page === 'studio' && <Studio space={space} turn={turn} />}
      {page === 'history' && <Records space={space} start={() => nav('studio')} />}
      {page === 'review' && project && (
        <Review
          key={project}
          space={space}
          uid={project}
          history={() => nav('history')}
          onScope={setReviewScope}
          initialChecks={
            returnedChecks?.project === project ? returnedChecks.units : undefined
          }
        />
      )}
      {(ui.error || ui.notice) && (
        <aside className="sr-toast" data-error={!!ui.error} role={ui.error ? 'alert' : 'status'}>
          {!ui.error && <Check size={15} />}
          {ui.error || ui.notice}
          <Icon
            label="关闭消息"
            click={() => {
              ui.fail('')
              ui.tell('')
            }}
          >
            <X size={14} />
          </Icon>
        </aside>
      )}
      {queued && (
        <Modal
          title="离开当前编辑？"
          close={() => queue(undefined)}
          footer={
            <>
              <button
                className="md-secondary"
                onClick={() => {
                  cache(false)
                  ui.fail('')
                  queue(undefined)
                  queued.run()
                }}
              >
                放弃未保存调整
              </button>
              <button className="md-primary" onClick={() => queue(undefined)}>
                继续编辑
              </button>
            </>
          }
        >
          此处还有未保存的调整。已确认的档案、批次、样板和批注会保留。
        </Modal>
      )}
    </DeskDialog>
  )
}

function Records({ space, start }: { space: Space; start: () => void }) {
  const data = useRead(space.ui.plan.id, () => series.histories(space.ui.plan.id))
  if (data.issue) return <ErrorLine message={data.issue} retry={data.retry} />
  if (!data.data) return <Loading>正在找回制作记录</Loading>
  if (!data.data.length)
    return (
      <Empty title="这套方案还没有成片" desc="先选商品试一款。保存后的试稿和批注都能从这里找回。">
        <button className="md-primary" onClick={start}>
          开始试样
          <ArrowRight size={16} />
        </button>
      </Empty>
    )
  return (
    <main className="sr-records">
      <section>
        <div className="sr-split">
          <div>
            <h2>制作记录</h2>
            <small>
              {space.ui.plan.scheme.name} · 最近 {data.data.length} 批
            </small>
          </div>
          <button className="md-primary" onClick={start}>
            <Aperture size={16} />
            新一批试样
          </button>
        </div>
        {data.data.map((r: Summary) => (
          <button key={r.id} className="sr-record" onClick={() => space.open(r.id)}>
            <span className="sr-seal">
              <GalleryHorizontal size={21} />
            </span>
            <span>
              <strong>{r.name}</strong>
              <small>
                {short(r.updated)} · {r.total} 款
              </small>
            </span>
            <span className="sr-meter">
              <i>
                <i style={{ width: (r.made / r.total) * 100 + '%' }} />
              </i>
              已制作 {r.made} / {r.total}
            </span>
            <span>{r.approved} 款通过</span>
            <span className={r.notes ? 'alert' : ''}>
              {r.notes
                ? r.notes + ' 条待处理'
                : r.status === 'open' && r.made
                  ? '待审稿'
                  : phases[r.status]}
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
      </section>
    </main>
  )
}
