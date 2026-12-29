import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  FileArchive,
  History,
  Images,
  LoaderCircle,
  PackageCheck,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { Studio } from './studio'
import { useBlobImage } from './TemplateMedia'
import { errMsg } from './studio'
import { nextId } from './desk'
import { templateApi, formatBytes, type SelectionSummary } from './templates'
import {
  active,
  deliveryApi,
  jobLabel,
  mtime,
  type Settings,
  type Start,
  type Summary,
} from './delivery'

const kind = { campaign: '批量改图', template_draft: '店铺样板', batch_job: '批量任务' }
type Tab = 'ready' | 'history'
type Library = { selections: SelectionSummary[]; jobs: Summary[]; more: boolean }

function sampleSizes(job: Summary) {
  return job.settings.targets.map((t) => t.width + '×' + t.height).join(' / ')
}

function LastPicture({ job, number }: { job: Summary; number: number }) {
  const image = useBlobImage(deliveryApi.picture(job.id, number), job.updated)
  return (
    <span className="dl-last-picture">
      {image?.url ? <img src={image.url} alt="" draggable={false} /> : <Images size={21} />}
    </span>
  )
}

function Recent({ job, open, reuse }: { job: Summary; open: (id: string) => void; reuse: () => void }) {
  const count = job.settings.targets.length
  const numbers = Array.from(
    { length: Math.min(3, Math.ceil(job.total / count)) },
    (_, i) => 1 + i * count,
  )
  return (
    <section className="dl-intro dl-latest" aria-label="最近交付">
      <div className="dl-last-primary">
        <span className="dl-flex">
          <PackageCheck size={16} />
          最近交付 · {mtime(job.updated)}
        </span>
        <h1 title={job.name}>{job.name}</h1>
        <p>
          {job.products} 件商品 · {job.total} 张 {job.settings.format.toUpperCase()} · {count} 种尺寸 ·
          图片 {formatBytes(job.image_bytes)}
        </p>
        <div className="dl-flex">
          <button className="md-primary" onClick={() => open(job.id)}>
            打开交付包 <ArrowRight size={16} />
          </button>
          <button className="md-secondary" onClick={reuse}>
            沿用这组规格
          </button>
        </div>
      </div>
      <div className="dl-last-set" aria-hidden="true">
        {numbers.map((number) => (
          <LastPicture key={number} job={job} number={number} />
        ))}
      </div>
    </section>
  )
}

export function DeliveryLibrary({
  s,
  tab: initial,
  start,
  open,
  selection,
  reuse: preset,
  lock,
}: {
  s: Studio
  tab?: Tab
  start: (v: Start) => void
  open: (id: string) => void
  selection: (id: string) => void
  reuse?: Settings
  lock: (value: boolean) => void
}) {
  const [tab, go] = useState<Tab>(initial || 'ready')
  const [reuse, apply] = useState(preset)
  const [library, set] = useState<Library>()
  const [busy, wait] = useState(true)
  const [issue, fail] = useState('')
  const [query, type] = useState('')
  const [demo, trying] = useState(false)
  const [refresh, retry] = useState(0)
  const run = useRef(false)
  const live = useRef(false)
  const [max, show] = useState(12)
  const [demoId, track] = useState('')
  useEffect(() => {
    live.current = true
    let disposed = false
    wait(true)
    fail('')
    Promise.all([templateApi.selections(), deliveryApi.list()])
      .then(([selections, history]) => {
        if (!disposed) set({ selections, jobs: history.items, more: history.more })
      })
      .catch((e) => {
        if (!disposed) fail(errMsg(e))
      })
      .finally(() => {
        if (!disposed) wait(false)
      })
    return () => {
      live.current = false
      disposed = true
    }
  }, [refresh])

  // Only refresh a visible history with unfinished jobs. Keep the user's scroll position and filter.
  useEffect(() => {
    if (busy || demo || tab !== 'history' || !library?.jobs.some((j) => active(j.status))) return
    let closed = false
    let timer: number
    let failures = 0
    async function refreshJobs() {
      if (closed) return
      if (!document.hidden) {
        try {
          const latest = await deliveryApi.list()
          if (closed) return
          const seen = new Set(latest.items.map((v) => v.id))
          set(
            (prev) =>
              prev && {
                ...prev,
                jobs: [...latest.items, ...prev.jobs.filter((v) => !seen.has(v.id))],
                more: prev.more,
              },
          )
          return
        } catch {
          if (closed) return
          if (++failures >= 3) {
            fail('进度暂时无法更新，可用刷新列表重新查询。')
            return
          }
        }
      }
      timer = window.setTimeout(() => void refreshJobs(), 4000)
    }
    timer = window.setTimeout(() => void refreshJobs(), 2000)
    return () => {
      closed = true
      window.clearTimeout(timer)
    }
  }, [library, busy, demo, tab])

  function change(next: Tab) {
    go(next)
    type('')
    show(12)
  }
  async function loadMore() {
    if (!library || busy || run.current) return
    run.current = true
    fail('')
    wait(true)
    try {
      const prior = new Set(library.jobs.map((j) => j.id))
      const next = await deliveryApi.list(prior.size)
      set({
        ...library,
        jobs: [...library.jobs, ...next.items.filter((j) => !prior.has(j.id))],
        more: next.more,
      })
      show(max + 40)
    } catch (e) {
      fail(errMsg(e))
    } finally {
      run.current = false
      wait(false)
    }
  }
  async function example() {
    if (run.current) return
    run.current = true
    trying(true)
    fail('')
    lock(true)
    const id = demoId || nextId()
    try {
      const { campaignApi } = await import('./campaign')
      let job
      if (demoId) job = await campaignApi.job(demoId)
      else {
        track(id)
        job = await campaignApi.create(id, { source: 'example', name: '香氛系列 · 上架选稿' })
      }
      for (let tick = 0; job.status === 'queued' || job.status === 'running'; tick++) {
        if (tick >= 40) throw Error('示例仍在准备，稍后继续查看。')
        await new Promise((done) => window.setTimeout(done, Math.min(250 + 80 * tick, 1200)))
        if (!live.current) return
        job = await campaignApi.job(id)
      }
      if (job.status !== 'succeeded') {
        track('')
        throw Error(job.error || '示例没有准备完成')
      }
      const batch = await campaignApi.get(job.campaign_id)
      if (live.current) selection(batch.selection_id)
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status === 404) track('')
      fail(errMsg(e))
    } finally {
      lock(false)
      trying(false)
      run.current = false
    }
  }
  const list = library?.selections ?? []
  const ready = list.filter((v) => v.counts.approved > 0)
  const sources = [...ready, ...list.filter((v) => !v.counts.approved)]
  const has = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const results = sources.filter((v) => has(v.name + ' ' + kind[v.source_kind]))
  const latest = library?.jobs.find((v) => v.status === 'succeeded')
  const jobs =
    library?.jobs.filter((v) =>
      has(
        [
          v.name,
          jobLabel[v.status],
          v.settings.format,
          sampleSizes(v),
          sampleSizes(v).replaceAll('×', 'x'),
          ...v.settings.targets.map((t) => t.name),
        ].join(' '),
      ),
    ) ?? []
  const count = tab === 'ready' ? results.length : jobs.length
  const exampleButton = (
    <button
      className={ready.length ? 'md-secondary' : 'md-primary'}
      onClick={example}
      disabled={demo || busy}
    >
      {demo ? <LoaderCircle className="spin" size={16} /> : <Images size={16} />}
      {demo ? '正在载入示例' : demoId ? '继续查看示例' : '用示例选稿'}
    </button>
  )

  return (
    <div className="dl-library">
      <div className="dl-library-inner">
        {tab === 'ready' && (
          <section className="dl-intro">
            <div>
              <h1>选一次稿，交付多种尺寸</h1>
              <p>按商品整理成片，打包时自动附上文件清单。</p>
              <div className="dl-flex">
                {ready.length > 0 && (
                  <button
                    className="md-primary"
                    disabled={demo || busy}
                    onClick={() => start({ selection: ready[0].id, settings: reuse })}
                  >
                    使用最近通过稿 <ArrowRight size={16} />
                  </button>
                )}
                {exampleButton}
                {!ready.length && (
                  <button
                    className="md-secondary"
                    disabled={demo}
                    onClick={() => s.showWork({ view: 'campaign' })}
                  >
                    打开批量改图
                  </button>
                )}
              </div>
            </div>
            <div className="dl-art" aria-hidden="true">
              <div>
                <span>3:4</span>
              </div>
              <div>
                <span>1:1</span>
              </div>
              <div>
                <span>16:9</span>
              </div>
            </div>
          </section>
        )}
        {tab === 'history' && latest && (
          <Recent
            job={latest}
            open={open}
            reuse={() => {
              apply(latest.settings)
              change('ready')
            }}
          />
        )}
        <div className="dl-library-bar">
          <nav aria-label="交付中心">
            <button onClick={() => change('ready')} aria-pressed={tab === 'ready'} disabled={demo}>
              <CheckCheck size={17} />
              选稿批次
            </button>
            <button onClick={() => change('history')} aria-pressed={tab === 'history'} disabled={demo}>
              <History size={17} />
              交付记录
            </button>
          </nav>
          <label className="dl-search">
            <Search size={15} />
            <input
              type="search"
              onChange={(e) => type(e.target.value)}
              aria-label="搜索批次"
              value={query}
              placeholder={tab === 'history' ? '查已载入的批次、尺寸、状态' : '搜索批次或来源'}
            />
          </label>
          <button
            className="md-icon"
            onClick={() => retry(refresh + 1)}
            aria-label="刷新列表"
            title="刷新列表"
            disabled={busy || demo}
          >
            <RefreshCw size={15} className={busy ? 'spin' : ''} />
          </button>
        </div>
        {issue && (
          <div className="dl-error" role="alert">
            <CircleAlert size={15} />
            {issue}
            {!demoId && <button onClick={() => retry(refresh + 1)}>重新读取</button>}
          </div>
        )}
        {tab === 'ready' && reuse && (
          <div className="dl-note" role="status">
            <SlidersHorizontal size={15} />
            将复用 {reuse.targets.length} 种尺寸和 {reuse.format.toUpperCase()} 设置，请选一个批次。
            <button onClick={() => apply(undefined)} aria-label="不再复用">
              <X size={16} />
            </button>
          </div>
        )}
        {busy && !library && (
          <p className="dl-center" role="status">
            <LoaderCircle className="spin" size={21} />
            正在读取本机记录
          </p>
        )}
        {library && !count && (
          <div className="dl-placeholder">
            {tab === 'history' ? <FileArchive size={30} /> : <CheckCheck size={30} />}
            <h3>
              {query ? '没有匹配项' : tab === 'ready' ? '暂时还没有选稿批次' : '暂时还没有交付记录'}
            </h3>
            {!query && (
              <p>
                {tab === 'ready'
                  ? '在选稿页标记「通过」，就能直接选择规格。'
                  : '检查过的批次和已生成的 ZIP 会保存在这里。'}
              </p>
            )}
            {query && (
              <button className="md-tertiary" onClick={() => type('')}>
                清除搜索
              </button>
            )}
          </div>
        )}
        {tab === 'ready' ? (
          <div className="dl-rows">
            {results.slice(0, max).map((row) => {
              const ok = row.counts.approved || 0
              return (
                <article className="dl-batch" key={row.id}>
                  <span className={'dl-symbol ' + (ok ? '' : 'muted')}>
                    {ok ? <PackageCheck size={21} /> : <Images size={21} />}
                  </span>
                  <div className="dl-title">
                    <h3 title={row.name}>{row.name}</h3>
                    <small>
                      {kind[row.source_kind]} · {mtime(row.updated)}
                    </small>
                  </div>
                  <span className="dl-stat">
                    <b>{ok}</b> / {row.total} 张通过
                  </span>
                  {!!ok && (
                    <button
                      className="dl-link dl-edit-source"
                      onClick={() => selection(row.id)}
                      disabled={demo}
                    >
                      查看选稿
                      <ExternalLink size={13} />
                    </button>
                  )}
                  <button
                    className={ok ? 'md-soft' : 'md-secondary'}
                    disabled={demo}
                    onClick={() =>
                      ok ? start({ selection: row.id, settings: reuse }) : selection(row.id)
                    }
                  >
                    {ok ? '选规格' : '去选稿'} <ChevronRight size={14} />
                  </button>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="dl-rows">
            {jobs.slice(0, max).map((job) => (
              <article className="dl-batch" key={job.id}>
                <span className={'dl-symbol ' + job.status}>
                  {active(job.status) ? (
                    <LoaderCircle size={21} className="spin" />
                  ) : job.status === 'blocked' ? (
                    <CircleAlert size={21} />
                  ) : (
                    <FileArchive size={21} />
                  )}
                </span>
                <div className="dl-title">
                  <h3 title={job.name}>{job.name}</h3>
                  <small title={sampleSizes(job)}>
                    {mtime(job.updated)} · {job.settings.targets.length} 种规格 ·{' '}
                    {job.settings.format.toUpperCase()} · {job.total} 张{' · '}
                    {sampleSizes(job)}
                    {!!job.settings.limit_kb && ' · 限 ' + job.settings.limit_kb + ' KB'}
                  </small>
                </div>
                <span className={'dl-job ' + job.status}>
                  {job.price_reviews && job.status === 'ready' ? '待核价 · ' + job.price_reviews : jobLabel[job.status]}
                </span>
                <button
                  className="dl-link"
                  onClick={() => {
                    apply(job.settings)
                    change('ready')
                  }}
                >
                  复用规格
                </button>
                <button className="md-soft" onClick={() => open(job.id)}>
                  {job.status === 'succeeded' ? '查看下载' : '查看详情'} <ChevronRight size={14} />
                </button>
              </article>
            ))}
          </div>
        )}
        {count > max || (tab === 'history' && library?.more) ? (
          <button
            className="md-tertiary dl-more"
            disabled={busy || demo}
            onClick={() => (count > max ? show(max + 12) : void loadMore())}
          >
            加载更多
          </button>
        ) : null}
      </div>
    </div>
  )
}
