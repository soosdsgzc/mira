import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, LoaderCircle } from 'lucide-react'
import type { DeskProps } from './DeskWindows'
import { DeskDialog } from './DeskUI'
import { StudioError } from './api'
import { inProgress, nextId } from './desk'
import { errMsg } from './studio'
import { campaignApi, type Campaign, type Change, type Job, type Origin, type Tool } from './campaign'
import { localKey, nextScope } from './campaignDraft'
import { CampaignLibrary } from './CampaignLibrary'
import { CampaignEditor } from './CampaignEditor'
import './campaign.css'

type Session = { item: Campaign; scope?: string[]; focus?: string; tool?: Tool; note?: string }
type Work = { id: string; progress?: Job; change?: Change; focus?: string; tool?: Tool }

export default function CampaignWorkspace({ s, win, close }: DeskProps) {
  const [link, setLink] = useState(win)
  const [session, setSession] = useState<Session>()
  const [working, start] = useState<Work | undefined>(() => win.catalogJobId ? { id: win.catalogJobId } : undefined)
  const [issue, fail] = useState('')
  const [reconnect, retry] = useState(false)
  const [opening, wait] = useState(!!win.campaignId)
  const [files, takeFiles] = useState<File[]>([])
  const busy = !!working || opening
  const lock = useRef(false)
  const live = useRef(false)
  const ticket = useRef(0)

  async function open(uid: string, focus?: string) {
    const request = ++ticket.current
    wait(true)
    fail('')
    try {
      const [item, tasks] = await Promise.all([campaignApi.get(uid), campaignApi.jobs()])
      if (!live.current || request !== ticket.current) return
      setSession({ item, focus })
      const active = tasks.find((j) => j.campaign_id === uid && inProgress(j.status))
      if (active) start({ id: active.id, progress: active })
    } catch (e) {
      if (request === ticket.current) fail(errMsg(e))
    } finally {
      if (request === ticket.current) wait(false)
    }
  }
  useEffect(() => {
    live.current = true
    if (win.campaignId) void open(win.campaignId, win.focusId)
    return () => {
      live.current = false
      ticket.current++
    }
  }, [win.campaignId, win.focusId])

  async function submit(
    params: { origin: Origin } | { item: Campaign; change: Change; focus: string; tool: Tool },
  ) {
    if (lock.current || busy) return
    lock.current = true
    const id = nextId()
    const request: Work =
      'origin' in params ? { id } : { id, change: params.change, focus: params.focus, tool: params.tool }
    fail('')
    retry(false)
    wait(true)
    try {
      const progress =
        'origin' in params
          ? await campaignApi.create(id, params.origin)
          : await campaignApi.apply(id, params.item, params.change)
      if (live.current) start({ ...request, progress })
    } catch (e) {
      if (e instanceof StudioError && !['OFFLINE', 'URL'].includes(e.code)) fail(errMsg(e))
      else if (live.current) start(request) // a lost response is only ever queried, never submitted again
    } finally {
      lock.current = false
      wait(false)
    }
  }

  const jobId = working?.id
  useEffect(() => {
    if (!working || reconnect) return
    const work = working
    let active = true,
      timer = 0,
      misses = 0
    async function poll() {
      try {
        const progress = await campaignApi.job(work.id)
        if (!active) return
        if (inProgress(progress.status)) {
          start({ ...work, progress })
          timer = window.setTimeout(poll, 450)
          return
        }
        if (progress.status !== 'succeeded') {
          fail(progress.error || '本批未完成，之前的版本仍可使用')
          start(undefined)
          return
        }
        const item = await campaignApi.get(progress.campaign_id)
        if (!active) return
        if (session?.item.id === item.id && progress.revision === item.revision && work.change) {
          try {
            localStorage.removeItem(localKey(session.item))
          } catch {
            /* ignored when local storage is disabled */
          }
        }
        const next =
          session?.item.id === item.id && progress.revision === item.revision && work.change
            ? nextScope(session.item, item, work.change, work.focus)
            : { focus: work.focus }
        const note = work.change
          ? '已保存 V' + item.revision + ' · ' + progress.title + '，可在历史记录中恢复'
          : undefined
        setSession({ item, ...next, note, tool: work.tool })
        start(undefined)
        fail('')
      } catch (e) {
        if (!active) return
        if (++misses < 3) {
          timer = window.setTimeout(poll, 1100)
          return
        }
        retry(true)
        fail('暂时无法核实进度。' + errMsg(e))
      }
    }
    timer = window.setTimeout(poll, 100)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [jobId, reconnect])

  function library() {
    ticket.current++
    setLink({ view: 'campaign', seed: win.seed })
    setSession(undefined)
    start(undefined)
    retry(false)
    wait(false)
    fail('')
  }
  function back() {
    if (lock.current) return
    if (working || session || opening) library()
    else close()
  }
  function resume(job: Job) {
    fail('')
    retry(false)
    start({ id: job.id, progress: job })
  }
  const job = working?.progress
  return (
    <DeskDialog
      title="批量改图"
      close={back}
      className="cp-dialog"
      add={!session && !busy ? takeFiles : undefined}
    >
      {session ? (
        <CampaignEditor
          key={session.item.id + ':' + session.item.revision}
          {...session}
          busy={busy}
          close={close}
          library={library}
          fromCatalog={!!link.fromCatalog}
          fromPricing={!!link.fromPricing}
          fromFinals={!!link.fromFinals}
          refresh={() => void open(session.item.id)}
          issue={issue}
          clear={() => fail('')}
          save={(change, focus, tool) => void submit({ change, item: session.item, focus, tool })}
          selection={(focusId) =>
            s.showWork({ view: 'selection', selectionId: session.item.selection_id, focusId,
              ...(link.fromCatalog || link.fromPricing || link.fromFinals
                ? { fromCatalog: true, catalogId: link.catalogId }
                : {}),
              ...(link.fromPricing
                ? {
                    fromPricing: true,
                    priceQuery: link.priceQuery,
                    deliveryId: link.deliveryId,
                  }
                : {}),
              ...(link.fromFinals ? { fromFinals: true, finalUnit: link.finalUnit } : {}) })
          }
        />
      ) : (
        <CampaignLibrary
          key={win.campaignId ? 'direct' : 'home'}
          win={link}
          open={open}
          close={close}
          busy={busy}
          files={files}
          takeFiles={takeFiles}
          create={(origin) => void submit({ origin })}
          resume={resume}
          issue={issue}
          clear={() => fail('')}
        />
      )}
      {busy && (
        <div role="status" className="cp-progress">
          <div>
            <LoaderCircle size={22} className="spin" />
            <h3>{reconnect ? '等待重新连接' : job?.title || '正在读取本机作品'}</h3>
            {reconnect ? (
              <p>{issue}</p>
            ) : job?.total ? (
              <>
                <progress max={job.total} value={job.done} />
                <p>
                  {job.done} / {job.total} 张
                </p>
              </>
            ) : (
              <p>{working ? '完成后会在最近改图中保存。' : '请稍候…'}</p>
            )}
            {reconnect && (
              <button
                className="md-primary"
                onClick={() => {
                  fail('')
                  retry(false)
                }}
              >
                重新查询
              </button>
            )}
            {working && (
              <button className="md-tertiary" onClick={library}>
                <ArrowLeft size={14} />
                返回列表，后台继续
              </button>
            )}
          </div>
        </div>
      )}
    </DeskDialog>
  )
}
