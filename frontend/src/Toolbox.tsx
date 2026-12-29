import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  History,
  ImagePlus,
  Layers,
  LoaderCircle,
  Plus,
  RotateCcw,
  ShieldCheck,
  UploadCloud,
  X,
} from 'lucide-react'
import { download } from './api'
import { batchApi, checkLogo } from './batch'
import { sampleFile, samples, type Doc } from './document'
import { errMsg } from './studio'
import { loadSample } from './trialRender'
import { BlobImage, ChooseButton, DeskDialog, DeskHeader, Feedback, useAction } from './DeskUI'
import {
  inGroups,
  inProgress,
  localTime,
  nextId,
  sizeText,
  stage,
  toolApi,
  withName,
  type Media,
  type Plan,
  type RecentTool,
  type Shot,
  type Tool,
  type ToolPreview,
  type ToolTask,
} from './desk'
import type { DeskProps } from './DeskWindows'
import ToolSettings, { defaultsFor, ratioForOutput, tools } from './ToolSettings'
import './toolbox.css'

type Item = { file: File; meta: Media }
const labels = {
  queued: '等待处理',
  running: '正在处理',
  succeeded: '已完成',
  partial: '部分完成',
  cancelled: '已停止',
  failed: '处理失败',
  interrupted: '处理中断',
}
const TERMINAL_RECHECKS = 2
type CheckMode = 'auto' | 'recover' | 'manual'
const prepare = async (file: File) => ({ file, meta: await stage(file) })
function issue(p: Plan) {
  if (!p.sources.length) return '请先添加图片'
  if (p.tool === 'mark' && !p.logo) return '请上传 Logo 或使用品牌套件'
  if (p.tool === 'collage' && p.sources.length < 2) return '再添加一张图片即可拼接'
  if (p.tool === 'size' && !p.sizes.length) return '请至少选择一个尺寸'
  if (p.sizes.some((v) => Math.min(v.width, v.height) < 16 || v.width * v.height > 24e6))
    return '请检查输出尺寸'
  if (p.limit_kb > 20000) return '大小上限不能超过 20000 KB'
  if (p.prefix.includes('..') || /[\\/\0]/.test(p.prefix)) return '文件名前缀不能包含路径'
  return ''
}
function usePreview(plan: Plan, index: number, paused: boolean) {
  const [result, set] = useState<{
    plan: Plan
    index: number
    data?: ToolPreview
    error?: string
  }>()
  const [retry, reload] = useState(0)
  const invalid = issue(plan)
  useEffect(() => {
    if (paused || invalid) return
    let live = true
    const t = window.setTimeout(() => {
      toolApi
        .preview(plan, index)
        .then((data) => {
          if (live) set({ plan, index, data })
        })
        .catch((e) => {
          if (live) set({ plan, index, error: errMsg(e) })
        })
    }, 135)
    return () => {
      clearTimeout(t)
      live = false
    }
  }, [plan, index, invalid, paused, retry])
  const fresh = plan === result?.plan && index === result.index
  return {
    preview: !invalid ? result?.data : undefined,
    ready: fresh && !invalid && !!result?.data,
    error: invalid || (fresh && result?.error) || '',
    retry: () => {
      set(undefined)
      reload((v) => v + 1)
    },
    retryable: !!(fresh && result?.error),
  }
}

function HistoryList({
  records,
  select,
  close,
}: {
  records: RecentTool[]
  select: (id: string) => void
  close: () => void
}) {
  return (
    <DeskDialog title="本机处理记录" close={close} small className="mt-history">
      <div className="md-line">
        <h2>处理记录</h2>
        <div className="grow" />
        <button className="md-icon" onClick={close} aria-label="关闭处理记录">
          <X size={16} />
        </button>
      </div>
      {!records.length ? (
        <p>还没有处理记录。确认处理后可在这里继续查看和下载。</p>
      ) : (
        <div className="mt-entries">
          {records.map((r) => (
            <button key={r.id} onClick={() => select(r.id)}>
              <span>
                <strong className="truncate">
                  {tools[r.tool][0]} · {r.name}
                </strong>
                <small>
                  {localTime(r.updated)}　{r.done} / {r.count} 张
                </small>
              </span>
              <em>{labels[r.status]}</em>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
    </DeskDialog>
  )
}

function Results({
  job,
  close,
  canvas,
  s,
  win,
  more,
}: Pick<DeskProps, 's' | 'canvas' | 'win'> & {
  job: ToolTask
  close: () => void
  more: (file: File, ratio: Doc['ratio']) => Promise<void>
}) {
  const { seed } = win
  const state = useAction(),
    { act, tell, busy } = state
  const [task, set] = useState(job),
    [index, select] = useState(job.data.files.find((f) => !!f.size)?.index ?? 0)
  const [offline, lost] = useState(false),
    [stopping, stop] = useState(false)
  const taskRef = useRef(task)
  taskRef.current = task
  const aliveRef = useRef(true)
  const epochRef = useRef(0)
  const timerRef = useRef(0)
  const inFlightRef = useRef(false)
  const rerunRef = useRef(false)
  const mutatingRef = useRef(false)
  const autoLeftRef = useRef(TERMINAL_RECHECKS)
  const checkRef = useRef<(mode: CheckMode) => void>(() => {})
  const {
    id,
    data: { files, plan, status, error },
  } = task
  const total = files.length
  const readyCount = files.filter((f) => !!f.size).length
  const allReady = total > 0 && readyCount === total
  const [image, show] = useState<{ index: number; blob?: Blob; error?: string }>()
  const [refresh, again] = useState(0)
  const pending = inProgress(status),
    active = pending || stopping,
    complete = status === 'succeeded' && allReady,
    shot = files[index]
  function clearTimer() {
    window.clearTimeout(timerRef.current)
    timerRef.current = 0
  }
  function schedule(delay: number) {
    clearTimer()
    if (!aliveRef.current) return
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0
      checkRef.current('auto')
    }, delay)
  }
  function scheduleFor(v: ToolTask, quick: boolean) {
    if (!aliveRef.current || v.data.status === 'succeeded') {
      clearTimer()
      return
    }
    if (inProgress(v.data.status)) schedule(quick ? 300 : 800)
    else if (autoLeftRef.current > 0) schedule(1800)
    else clearTimer()
  }
  function commitTask(v: ToolTask) {
    taskRef.current = v
    set(v)
    if (!inProgress(v.data.status)) stop(false)
  }
  async function runCheck(mode: CheckMode) {
    if (!aliveRef.current || mutatingRef.current) return
    const current = taskRef.current.data
    if (mode !== 'auto' && (inProgress(current.status) || current.status === 'succeeded')) return
    if (inFlightRef.current) {
      if (mode === 'auto') rerunRef.current = true
      return
    }
    if (
      mode === 'auto' &&
      !inProgress(current.status) &&
      current.status !== 'succeeded'
    ) {
      if (autoLeftRef.current <= 0) return
      autoLeftRef.current -= 1
    }
    clearTimer()
    const epoch = epochRef.current
    const idAt = taskRef.current.id
    inFlightRef.current = true
    try {
      const v = await toolApi.get(idAt)
      if (!aliveRef.current || epoch !== epochRef.current || taskRef.current.id !== idAt)
        return
      commitTask(v)
      lost(false)
      if (inProgress(v.data.status)) autoLeftRef.current = TERMINAL_RECHECKS
      scheduleFor(v, mode !== 'auto')
    } catch {
      if (!aliveRef.current || epoch !== epochRef.current || taskRef.current.id !== idAt)
        return
      lost(true)
      const now = taskRef.current.data
      if (inProgress(now.status)) schedule(800)
      else if (now.status !== 'succeeded' && autoLeftRef.current > 0) schedule(1800)
    } finally {
      inFlightRef.current = false
      if (aliveRef.current && rerunRef.current) {
        rerunRef.current = false
        const now = taskRef.current.data
        if (now.status !== 'succeeded' && !mutatingRef.current) schedule(0)
      }
    }
  }
  function invalidateChecks() {
    epochRef.current++
    clearTimer()
    rerunRef.current = false
  }
  checkRef.current = (mode) => {
    void runCheck(mode)
  }
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      epochRef.current++
      clearTimer()
      rerunRef.current = false
    }
  }, [])
  useEffect(() => {
    autoLeftRef.current = TERMINAL_RECHECKS
    const current = taskRef.current
    if (current.data.status !== 'succeeded') scheduleFor(current, true)
    return clearTimer
  }, [])
  useEffect(() => {
    const onFocus = () => checkRef.current('recover')
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !document.hidden)
        checkRef.current('recover')
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  useEffect(() => {
    select((prev) => {
      const current = files.find((f) => f.index === prev)
      if (current?.size) return prev
      const firstReady = files.find((f) => !!f.size)
      if (firstReady) return firstReady.index
      return files.some((f) => f.index === prev) ? prev : (files[0]?.index ?? 0)
    })
  }, [files])
  useEffect(() => {
    if (!shot?.size) return
    let live = true
    toolApi
      .result(id, index)
      .then((blob) => {
        if (live) show({ index, blob })
      })
      .catch((e) => {
        if (live) show({ index, error: errMsg(e) })
      })
    return () => {
      live = false
    }
  }, [id, index, shot?.size, refresh])
  const blob = image?.index === index ? image.blob : undefined
  function take(item?: Shot) {
    if (item) {
      if (!item.size) return
    } else {
      if (busy || active || !readyCount) return
      if (status === 'succeeded' && !allReady) return
    }
    void act(async () => {
      const data = item?.index === index && blob ? blob : await toolApi.result(id, item?.index)
      if (!data || data.size <= 0) throw Error(item ? '这张成图尚未生成' : '暂无可下载的成图')
      tell(
        await download(
          data,
          item ? item.name : '映造-' + tools[plan.tool][0] + '-' + id.slice(0, 8) + '.zip',
        ),
      )
    })
  }
  const zipLabel = active
    ? `处理中 ${readyCount}/${total}`
    : complete
      ? `下载 ZIP · ${total}`
      : readyCount > 0
        ? `下载部分 ZIP · ${readyCount}/${total}`
        : '下载 ZIP'
  const zipDisabled =
    busy || active || !readyCount || (status === 'succeeded' && !allReady)
  const note = active
    ? `当前${stopping ? '正在停止' : labels[status]}，已完成 ${readyCount}/${total} 张可逐张下载；全部完成后才可下载整包 ZIP。`
    : complete
      ? `全部 ${total} 张成图已保存在本机，可从处理记录重新下载。`
      : readyCount > 0
        ? `${labels[status]}：仅已完成 ${readyCount}/${total} 张可下载；未完成项可继续处理。`
        : status === 'cancelled'
          ? '已停止，还没有可下载的成图；可继续未完成项。'
          : status === 'failed'
            ? '处理失败，还没有可下载的成图；可继续未完成项。'
            : '处理尚未完成，还没有可下载的成图；可继续未完成项。'
  function open(batch: boolean) {
    if (!blob) return
    void act(async () => {
      if (blob.size > 20 * 1024 * 1024) throw Error('带入创作的图片限 20 MB，请先缩小或压缩')
      const next = {
        files: [withName(blob, shot.name)],
        prompt: seed?.prompt ?? '',
        ratio: ratioForOutput(shot, seed?.ratio),
      }
      if (batch && win.append) {
        await win.append(next.files[0])
        s.showWork(undefined)
      } else if (batch) s.openBatch('styles', next)
      else await canvas(next)
    })
  }
  return (
    <DeskDialog title="图片处理结果" close={() => !busy && close()} className="mt-output">
      <DeskHeader title={tools[plan.tool][0] + ' · 结果'} close={close} disabled={busy}>
        {pending ? (
          <button
            className="md-secondary"
            disabled={stopping || busy}
            onClick={() =>
              void act(async () => {
                await toolApi.stop(id)
                stop(true)
              })
            }
          >
            {stopping ? '正在停止…' : '停止处理'}
          </button>
        ) : (
          status !== 'succeeded' && (
            <>
              <button
                className="md-secondary"
                disabled={busy}
                onClick={() => checkRef.current('manual')}
              >
                刷新状态
              </button>
              <button
                className="md-secondary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    invalidateChecks()
                    mutatingRef.current = true
                    try {
                      const resumed = await toolApi.resume(task)
                      if (!aliveRef.current) return
                      epochRef.current++
                      commitTask(resumed)
                      stop(false)
                      lost(false)
                      autoLeftRef.current = TERMINAL_RECHECKS
                      scheduleFor(resumed, true)
                    } catch (e) {
                      const code =
                        e && typeof e === 'object' && 'code' in e
                          ? String((e as { code: unknown }).code)
                          : ''
                      if (['NOT_STOPPED', 'REVISION_CONFLICT', 'ID_CONFLICT'].includes(code)) {
                        try {
                          const current = await toolApi.get(id)
                          if (aliveRef.current) {
                            commitTask(current)
                            stop(false)
                            lost(false)
                            autoLeftRef.current = TERMINAL_RECHECKS
                            scheduleFor(current, true)
                          }
                        } catch {
                          /* keep the original error so the user can retry */
                        }
                      }
                      throw e
                    } finally {
                      mutatingRef.current = false
                    }
                  })
                }
              >
                继续未完成项
              </button>
            </>
          )
        )}
        <button className="md-primary" disabled={zipDisabled} onClick={() => take()}>
          <Download size={16} />
          {zipLabel}
        </button>
      </DeskHeader>
      <div className="mt-out-body">
        <div className="mt-out-main">
          <div className="mt-output-picture">
            {blob ? (
              <BlobImage blob={blob} alt={shot.name} className="mt-checkers" />
            ) : image?.index === index && image.error ? (
              <button className="md-secondary" onClick={() => again((v) => v + 1)}>
                {image.error} · 重试
              </button>
            ) : shot?.error ? (
              <p role="alert">{shot.error}</p>
            ) : pending || shot.size ? (
              <LoaderCircle className="spin" />
            ) : (
              <p>该图片尚未处理</p>
            )}
          </div>
          <div className="mt-caption">
            <strong className="truncate">{shot.name}</strong>
            <span>
              {shot.width} × {shot.height}　{shot.size ? sizeText(shot.size) : ''}
            </span>
          </div>
          <div className="md-line mt-continue">
            <button className="md-secondary" onClick={close} disabled={busy}>
              返回工具箱
            </button>
            <button
              className="md-secondary"
              disabled={!blob || busy}
              onClick={() => {
                if (blob)
                  void act(() => more(withName(blob, shot.name), ratioForOutput(shot, seed?.ratio)))
              }}
            >
              接着处理这张
            </button>
            <button className="md-secondary" onClick={() => open(true)} disabled={!blob || busy}>
              <Layers size={15} />
              {win.append ? '追加到批次' : '带入批量'}
            </button>
            <button className="md-secondary" disabled={!blob || busy} onClick={() => open(false)}>
              带入画布
              <ArrowUpRight size={16} />
            </button>
            <button className="md-primary" disabled={!shot.size || busy} onClick={() => take(shot)}>
              <ArrowDownToLine size={16} />
              下载当前图片
            </button>
          </div>
        </div>
        <section className="mt-result-list">
          <div className="md-line">
            <h2>{labels[status]}</h2>
            <div className="grow" />
            {readyCount} / {total} 张
          </div>
          <progress max={total} value={readyCount} aria-label="处理进度" />
          {offline && <p role="alert">正在重新连接，处理记录已保留。</p>}
          {error && <p role="alert">{error}</p>}
          <div className="mt-list-scroll">
            {files.map((f) => (
              <div className="mt-file-row" key={f.index} data-current={f.index === index}>
                <button
                  className="mt-file-pick"
                  onClick={() => select(f.index)}
                  aria-pressed={index === f.index}
                >
                  <span>{f.size ? <Check size={16} /> : f.index + 1}</span>
                  <div>
                    <strong className="truncate">{f.name}</strong>
                    <small>
                      {f.width} × {f.height}　{f.size ? sizeText(f.size) : f.error || '待处理'}
                    </small>
                  </div>
                </button>
                <button
                  className="md-icon"
                  aria-label={'下载 ' + f.name}
                  disabled={!f.size || busy}
                  onClick={() => take(f)}
                >
                  <Download size={15} />
                </button>
              </div>
            ))}
          </div>
          <p>{note}</p>
        </section>
      </div>
      <Feedback state={state} />
    </DeskDialog>
  )
}

export default function Toolbox({ win, s, close, canvas }: DeskProps) {
  const { seed } = win
  const state = useAction(),
    { act, tell, busy, fail } = state
  const [baseRatio, setBaseRatio] = useState(seed?.ratio)
  const [settings, configure] = useState(() => defaultsFor(win.initialTool ?? 'size', seed?.ratio))
  const [items, edit] = useState<Item[]>([]),
    [index, select] = useState(0),
    [variant, format] = useState(0)
  const [before, compare] = useState(false)
  const [history, show] = useState<RecentTool[]>(),
    [job, view] = useState<ToolTask>()
  const [brand, enable] = useState(false),
    [logoName, label] = useState('')
  const strip = useRef<HTMLDivElement>(null)
  const request = useRef<{ plan: Plan; id: string } | undefined>(undefined)
  const initial = useRef(seed)
  const selected = items[index]
  const { tool } = settings
  const plan = useMemo(
    () => ({
      ...settings,
      sources: items.map(({ meta, file }) => ({ key: meta.key, name: file.name })),
    }),
    [items, settings],
  )
  const active =
    tool === 'collage'
      ? 0
      : index * Math.max(plan.sizes.length, 1) +
        Math.min(variant, Math.max(0, plan.sizes.length - 1))
  const { ready, preview, error, retry, retryable } = usePreview(plan, active, !!job)
  const files = preview?.files,
    shot = preview?.files[preview.index]
  useEffect(() => {
    if (initial.current?.files.length) add(initial.current.files)
    let live = true
    batchApi
      .brandKit()
      .then((kit) => {
        if (live) enable(!!kit.logo_url)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index, items])
  function patch(diff: Partial<Plan>) {
    configure((old) => ({ ...old, ...diff }))
    compare(false)
    if (diff.sizes) format(Math.max(0, diff.sizes.length - 1))
  }
  function switchTo(key: Tool, ratio = baseRatio) {
    configure({
      ...defaultsFor(key, ratio),
      ...(key === 'collage' && items.length === 3 ? { columns: 3 } : {}),
    })
    format(0)
    compare(false)
    label('')
    fail('')
    tell('')
  }
  function pick(i: number) {
    select(i)
    compare(false)
  }
  async function append(files: File[]) {
    if (items.length + files.length > 30) throw Error('一次最多处理 30 张，请分组添加')
    const fresh = await inGroups(files, prepare)
    if (tool === 'collage' && items.length === 0 && files.length === 3) patch({ columns: 3 })
    edit([...items, ...fresh])
    pick(items.length)
  }
  function add(files: File[]) {
    if (history || job) return
    void act(() => append(files))
  }
  function example() {
    void act(async () =>
      append(await Promise.all([loadSample(), sampleFile(samples[1]), sampleFile(samples[3])])),
    )
  }
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= items.length || !items[from]) return
    const all = [...items]
    all.splice(to, 0, all.splice(from, 1)[0])
    edit(all)
    pick(to)
  }
  function remove() {
    edit(items.filter((_, i) => i !== index))
    pick(Math.max(0, Math.min(index, items.length - 2)))
  }
  function logo(file?: File) {
    void act(async () => {
      const f = file ?? withName(await batchApi.logoBlob(), '品牌套件.png')
      await checkLogo(f)
      patch({ logo: (await stage(f)).key })
      label(f.name)
    })
  }
  function execute() {
    if (!ready || !files?.length) return
    void act(async () => {
      if (request.current?.plan !== plan) request.current = { plan, id: nextId() }
      const result = await toolApi.start(plan, request.current.id)
      request.current = undefined
      view(result)
    })
  }
  return (
    <DeskDialog
      className="mt-workspace"
      title="图片工具箱"
      close={() => !busy && close()}
      add={add}
    >
      <DeskHeader title="图片工具箱" close={close} disabled={busy}>
        <span className="mt-local">
          <ShieldCheck size={15} />
          本机处理 · 免费
        </span>
        <button
          className="md-secondary"
          disabled={busy}
          onClick={() => void act(async () => show(await toolApi.tasks()))}
        >
          <History size={16} />
          处理记录
        </button>
      </DeskHeader>
      <div className="mt-grid" inert={busy}>
        <nav className="mt-tools" aria-label="本机工具">
          {Object.entries(tools).map(([key, [name, Icon]]) => (
            <button
              key={key}
              aria-pressed={tool === key}
              onClick={() => {
                if (key !== tool) switchTo(key as Tool)
              }}
            >
              <Icon size={18} />
              {name}
            </button>
          ))}
        </nav>
        <section className="mt-main">
          {selected ? (
            <div className="mt-studio">
              <header className="mt-preview-bar">
                <div className="mt-switch" role="group" aria-label="预览方式">
                  <button aria-pressed={!before} onClick={() => compare(false)}>
                    效果预览
                  </button>
                  <button aria-pressed={before} onClick={() => compare(true)}>
                    原图
                  </button>
                </div>
                <span className="grow" />
                {plan.sizes.length > 1 && !before && (
                  <select
                    aria-label="查看输出尺寸"
                    value={Math.min(variant, plan.sizes.length - 1)}
                    onChange={(e) => format(+e.target.value)}
                  >
                    {plan.sizes.map(({ width, height }, i) => (
                      <option key={i} value={i}>
                        {width} × {height}
                      </option>
                    ))}
                  </select>
                )}
                {items.length > 1 && (
                  <div className="md-line">
                    <button
                      aria-label="上一张图片"
                      disabled={!index}
                      className="md-icon"
                      onClick={() => pick(index - 1)}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    {index + 1} / {items.length}
                    <button
                      className="md-icon"
                      aria-label="下一张图片"
                      disabled={index + 1 === items.length}
                      onClick={() => pick(index + 1)}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                )}
              </header>
              <div className="mt-render" aria-busy={!ready && !error}>
                {before || !preview || error ? (
                  <BlobImage blob={selected.file} alt={selected.file.name} />
                ) : (
                  <img
                    className="mt-checkers"
                    alt="处理效果预览"
                    draggable={false}
                    src={'data:image/png;base64,' + preview.preview}
                  />
                )}
                {!before && !ready && (
                  <span className="mt-process" role="status">
                    {error || (
                      <>
                        <LoaderCircle className="spin" size={15} />
                        正在更新预览
                      </>
                    )}
                    {retryable && (
                      <button className="md-soft" onClick={retry}>
                        重试
                      </button>
                    )}
                  </span>
                )}
              </div>
              <div className="mt-caption">
                {before || !shot || error ? (
                  <>
                    <strong className="truncate">{selected.file.name}</strong>
                    <span>
                      {selected.meta.width} × {selected.meta.height}　·　
                      {sizeText(selected.file.size)}
                    </span>
                  </>
                ) : (
                  <>
                    <strong className="truncate">{shot.name}</strong>
                    <span>
                      {shot.width} × {shot.height} px　·　{shot.ext.toUpperCase()}
                    </span>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="mt-empty">
              <div className="mt-demo" aria-hidden="true">
                <i />
                <img src="/mira-trial.png" alt="" />
                <i />
              </div>
              <h2>把图片拖到这里</h2>
              <p>支持粘贴、拖入或一次选择 30 张图片</p>
              <div className="md-line">
                <ChooseButton multiple select={add} label="选择待处理图片" className="md-primary">
                  <UploadCloud size={17} />
                  选择图片
                </ChooseButton>
                <button className="md-secondary" onClick={example}>
                  使用示例
                  <ArrowUpRight size={15} />
                </button>
              </div>
              <small>PNG / JPG / WebP　·　每张不超过 20 MB</small>
            </div>
          )}
          {selected && (
            <footer className="mt-strip">
              <div className="md-line">
                <h3>素材 · {items.length}</h3>
                <span className="md-quiet">拖动缩略图排序</span>
                <div className="grow" />
                <button
                  className="md-icon"
                  title="向前移动"
                  aria-label="向前移动"
                  onClick={() => move(index, index - 1)}
                  disabled={index === 0}
                >
                  <ArrowLeft size={15} />
                </button>
                <button
                  className="md-icon"
                  title="向后移动"
                  aria-label="向后移动"
                  onClick={() => move(index, index + 1)}
                  disabled={index >= items.length - 1}
                >
                  <ArrowRight size={15} />
                </button>
                <button className="md-tertiary" onClick={remove}>
                  <X size={15} />
                  移除
                </button>
              </div>
              <div className="mt-film" ref={strip}>
                <ChooseButton
                  multiple
                  label="添加待处理图片"
                  className="mt-plus"
                  disabled={items.length >= 30}
                  select={add}
                >
                  <Plus size={21} />
                  添加
                </ChooseButton>
                {items.map((v, i) => (
                  <button
                    key={v.meta.key + i}
                    aria-label={'预览第 ' + (i + 1) + ' 张 ' + v.file.name}
                    aria-pressed={index === i}
                    onClick={() => pick(i)}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-mira-source', String(i))
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      const n = e.dataTransfer.getData('application/x-mira-source')
                      if (/^\d+$/.test(n)) {
                        e.preventDefault()
                        e.stopPropagation()
                        move(+n, i)
                      }
                    }}
                  >
                    <BlobImage blob={v.file} />
                    <small>{i + 1}</small>
                  </button>
                ))}
              </div>
            </footer>
          )}
        </section>
        <aside className="mt-pane">
          <header className="md-line">
            <h2>{tools[tool][0]}</h2>
            <span className="grow" />
            <button className="md-tertiary" onClick={() => switchTo(tool)}>
              <RotateCcw size={14} />
              重置
            </button>
          </header>
          <div className="mt-controls" key={tool}>
            <ToolSettings {...{ plan, patch, brand, logo, logoName }} />
            {tool === 'rename' && ready && (
              <section className="mt-nameproof">
                <h3>文件名预览</h3>
                {files?.map((f) => (
                  <button
                    className="truncate"
                    key={f.index}
                    aria-pressed={f.index === index}
                    onClick={() => pick(f.index)}
                  >
                    {f.name}
                  </button>
                ))}
              </section>
            )}
          </div>
          <footer className="mt-commit">
            <div className="md-line">
              <span>{items.length} 张原图</span>
              <span className="grow" />
              <span>{ready ? '输出 ' + files?.length + ' 张' : '原文件保留'}</span>
            </div>
            {items.length ? (
              <button className="md-primary" disabled={!ready} onClick={execute}>
                <Check size={17} />
                确认处理{ready ? ' ' + files?.length + ' 张' : ''}
              </button>
            ) : (
              <ChooseButton label="导入原始图片" multiple className="md-primary" select={add}>
                <ImagePlus size={17} />
                添加图片
              </ChooseButton>
            )}
          </footer>
        </aside>
      </div>
      {history && (
        <HistoryList
          records={history}
          close={() => show(undefined)}
          select={(id) => {
            show(undefined)
            void act(async () => view(await toolApi.get(id)))
          }}
        />
      )}
      {job && (
        <Results
          key={job.id + ':' + job.revision}
          job={job}
          close={() => view(undefined)}
          canvas={canvas}
          s={s}
          win={win}
          more={async (file, ratio) => {
            const next = await prepare(file)
            edit([next])
            pick(0)
            setBaseRatio(ratio)
            switchTo(tool === 'size' ? 'compress' : 'size', ratio)
            view(undefined)
            tell('已带入上一张成图，原批次仍可从处理记录打开')
          }}
        />
      )}
      <Feedback state={state} />
    </DeskDialog>
  )
}
