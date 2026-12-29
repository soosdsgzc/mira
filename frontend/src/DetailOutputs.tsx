import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Download,
  FileArchive,
  FileImage,
  Files,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Plus,
  RotateCcw,
  Upload,
} from 'lucide-react'
import { ChooseButton, Feedback, useAction } from './DeskUI'
import { copyApi, inProgress, localTime, nextId, sizeText, type CopyRecord } from './desk'
import { StudioError } from './api'
import { errMsg } from './studio'
import {
  details,
  fromInput,
  names,
  textFor,
  themes,
  type Estimate,
  type ExportRow,
  type Options,
  type PageBlock,
  type PageTitle,
  type Sheet,
} from './detail'
import { Panel, Switches } from './DetailControls'
import { loaded, type Session } from './detailWriter'

type Close = { close: () => void }
const types = { long: '整页长图', sections: '切片', both: '长图 + 切片' }
const status = {
  queued: '已排队',
  running: '正在导出',
  failed: '未成功',
  interrupted: '已中断',
  succeeded: '已完成',
}
const extension = (row: ExportRow) =>
  row.data.options.mode === 'long' ? row.data.options.format.toUpperCase() : 'ZIP'
export function fresh(page: Sheet, origin: Session['origin'] = 'incoming'): Session {
  return { page, revision: 0, id: nextId(), origin }
}
function Result({
  row,
  restore,
  query,
}: {
  row: ExportRow
  restore?: () => Promise<unknown>
  query?: () => void
}) {
  const state = useAction()
  const { estimate, options, done, error, size, name } = row.data
  const busy = inProgress(row.data.status)
  return (
    <div className="dp-record">
      <div className="dp-summary">
        {options.mode === 'long' ? <FileImage size={20} /> : <FileArchive size={20} />}
        <div>
          <strong>
            {name} <small>v{options.revision}</small>
          </strong>
          <small>
            {localTime(row.updated)} · {types[options.mode]} · {options.format.toUpperCase()}
          </small>
        </div>
        <span className={'dp-state ' + row.data.status}>
          {busy ? <LoaderCircle className="spin" size={14} /> : null}
          {status[row.data.status]}
        </span>
      </div>
      <p>
        {estimate.width} × {estimate.height} px　{estimate.files} 个文件
        {size > 0 ? ' · ' + sizeText(size) : ''}
      </p>
      {busy && <progress aria-label="导出进度" value={done} max={estimate.count} />}
      {error && (
        <p className="dp-warning" role="alert">
          {error}
        </p>
      )}
      <div className="dp-line">
        {restore && (
          <button
            className="md-tertiary"
            disabled={state.busy}
            onClick={() => void state.act(restore)}
          >
            <Files size={14} />
            按此版复制
          </button>
        )}
        {query && (
          <button className="md-tertiary" onClick={query}>
            刷新状态
          </button>
        )}
        <span className="grow" />
        {row.data.status === 'succeeded' && (
          <button
            className={restore ? 'md-secondary' : 'md-primary'}
            disabled={state.busy}
            onClick={() => void state.act(async () => state.tell(await details.download(row)))}
          >
            <Download size={15} />
            下载 {extension(row)}
          </button>
        )}
      </div>
      {(state.notice || state.error) && (
        <p role="status" className={state.error ? 'dp-warning' : ''}>
          {state.error || state.notice}
        </p>
      )}
    </div>
  )
}

export function OutputDialog({
  id,
  revision,
  page,
  close,
  onReturn,
}: Close & { id: string; revision: number; page: Sheet; onReturn?: () => void }) {
  const [mode, setMode] = useState<Options['mode']>('both')
  const [format, change] = useState<Options['format']>('png')
  const [fixed, toggle] = useState(false)
  const [height, cut] = useState('1200')
  const [response, show] = useState<{ opts: Options; estimate?: Estimate; error?: string }>()
  const [job, track] = useState<ExportRow>()
  const [unknown, watch] = useState('')
  const [refresh, reload] = useState(0)
  const state = useAction()
  const started = useRef(false)
  const opts = useMemo(
    () => ({ mode, format, revision, cut: mode !== 'long' && fixed ? Number(height) : 0 }),
    [mode, format, revision, fixed, height],
  )
  const stale =
    mode !== 'long' && fixed && (!Number.isInteger(opts.cut) || opts.cut < 320 || opts.cut > 4096)
  const matches = response?.opts === opts
  const estimate = matches ? response.estimate : undefined
  const error = stale ? '切片高度须为 320 至 4096 之间的整数' : matches ? response.error : ''
  useEffect(() => {
    if (job || unknown || stale) return
    let active = true
    const timer = setTimeout(() => {
      details
        .check(id, opts)
        .then((result) => {
          if (active) show({ opts, estimate: result })
        })
        .catch((e) => {
          if (active) show({ opts, error: errMsg(e) })
        })
    }, 120)
    return () => {
      clearTimeout(timer)
      active = false
    }
  }, [opts, id, stale, job, unknown, refresh])
  const key = job?.id ?? unknown
  const current = job?.data.status
  useEffect(() => {
    if (!key || (current && !inProgress(current))) return
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const result = await details.progress(key)
        if (stop) return
        track(result)
        watch('')
        state.fail('')
        if (inProgress(result.data.status)) timer = setTimeout(read, 650)
      } catch (e) {
        if (!stop) state.fail(errMsg(e) + '。请刷新状态，系统不会重复提交。')
      }
    }
    timer = setTimeout(read, 180)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [key, current, refresh])
  function publish() {
    if (!estimate || started.current) return
    started.current = true
    void state.act(async () => {
      const uid = nextId()
      try {
        track(await details.publish(id, opts, uid))
      } catch (e) {
        if (e instanceof StudioError && e.status && e.status < 500) {
          started.current = false
          throw e
        }
        watch(uid)
      }
    })
  }
  return (
    <Panel
      title={job || unknown ? '导出详情页' : '核对导出'}
      close={() => {
        if (!state.busy) close()
      }}
      className="dp-output"
    >
      {job || unknown ? (
        <>
          {job ? <Result row={job} /> : <p>正在按原任务编号查询…</p>}
          {inProgress(job?.data.status) && <p>可先继续编辑，稍后到「导出记录」下载。</p>}
          {state.error && (
            <>
              <p role="alert" className="dp-warning">
                {state.error}
              </p>
              <button className="md-secondary" onClick={() => reload((n) => n + 1)}>
                <RotateCcw size={15} />
                刷新状态
              </button>
            </>
          )}
          <button
            className="md-secondary"
            onClick={() => {
              close()
              onReturn?.()
            }}
          >
            返回编辑
          </button>
        </>
      ) : (
        <>
          <div className="dp-summary">
            <FileImage size={20} />
            <div>
              <strong>{page.name || '未命名'}</strong>
              <small>
                版本 {revision} · {page.blocks.length} 段中已隐藏{' '}
                {page.blocks.filter((b) => b.hidden).length} 段
              </small>
            </div>
          </div>
          <fieldset disabled={state.busy}>
            <div className="dp-field">
              导出内容
              <Switches name="导出内容" labels={types} current={mode} change={setMode} />
            </div>
            <div className="dp-field">
              图片格式
              <Switches
                name="图片格式"
                labels={{ png: 'PNG · 无损', jpg: 'JPG · 轻量' }}
                current={format}
                change={change}
              />
            </div>
            {mode !== 'long' && (
              <div className="dp-field">
                切片方式
                <Switches
                  name="切片方式"
                  labels={{ sections: '按模块', height: '按指定高度' }}
                  current={fixed ? 'height' : 'sections'}
                  change={(k) => toggle(k === 'height')}
                />
                {fixed && (
                  <label className="dp-line">
                    <input
                      aria-label="切片高度"
                      type="number"
                      min="320"
                      max="4096"
                      value={height}
                      onChange={(e) => cut(e.target.value)}
                    />
                    px
                  </label>
                )}
              </div>
            )}
          </fieldset>
          <div className="dp-estimate" aria-live="polite">
            {error ? (
              <>
                <p role="alert" className="dp-warning">
                  {error}
                </p>
                <button className="dp-link" onClick={() => reload((n) => n + 1)}>
                  重新核对
                </button>
              </>
            ) : estimate ? (
              <>
                <strong>
                  {estimate.width} × {estimate.height} px
                </strong>
                <p>
                  {estimate.count} 个可见模块 ·{' '}
                  {mode === 'long'
                    ? '1 张长图'
                    : (mode === 'both' ? '1 张长图和 ' : '') +
                      estimate.slices +
                      ' 张切片，打包为 ZIP'}
                </p>
                <p>本机排版，不调用模型。请核对规格、价格和图片上的原有文字。</p>
              </>
            ) : (
              <p>正在检查素材与版面…</p>
            )}
          </div>
          {state.error && (
            <p className="dp-warning" role="alert">
              {state.error}
            </p>
          )}
          <div className="dp-line">
            <button className="md-secondary" disabled={state.busy} onClick={close}>
              取消
            </button>
            <div className="grow" />
            <button className="md-primary" disabled={state.busy || !estimate} onClick={publish}>
              <Download size={16} />
              确认导出
            </button>
          </div>
        </>
      )}
    </Panel>
  )
}
export function RecordsDialog({
  close,
  open,
  initial,
  create,
}: Close & { open: (s: Session) => void; initial: 'drafts' | 'outputs'; create?: () => void }) {
  const [tab, choose] = useState(initial)
  const [pages, set] = useState<PageTitle[]>()
  const [history, track] = useState<ExportRow[]>()
  const [cycle, refresh] = useState(0)
  const [problem, warn] = useState('')
  const state = useAction()
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])
  function cancel() {
    live.current = false
    close()
  }
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        if (tab === 'drafts') {
          const entries = await details.list()
          if (!stop) set(entries)
        } else {
          const rows = await details.exports()
          if (stop) return
          track(rows)
          if (rows.some((row) => inProgress(row.data.status))) timer = setTimeout(check, 1000)
        }
        if (!stop) warn('')
      } catch (e) {
        if (!stop) warn(errMsg(e))
      }
    }
    void check()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [tab, cycle])
  return (
    <Panel title="本机记录" close={cancel} className="dp-records">
      <Switches
        name="记录类型"
        labels={{ drafts: '详情页草稿', outputs: '导出记录' }}
        current={tab}
        change={choose}
      />
      {problem && (
        <p role="alert" className="dp-warning">
          {problem}{' '}
          <button className="dp-link" onClick={() => refresh((n) => n + 1)}>
            刷新
          </button>
        </p>
      )}
      <div className="dp-list">
        {tab === 'drafts'
          ? pages?.map((d) => (
              <button
                key={d.id}
                className="dp-summary"
                disabled={state.busy}
                onClick={() =>
                  void state.act(async () => {
                    const next = loaded(await details.read(d.id))
                    if (live.current) open(next)
                  })
                }
              >
                <span
                  className="dp-swatch"
                  style={{ background: themes[d.theme][1], color: themes[d.theme][2] }}
                >
                  <FolderOpen size={18} />
                </span>
                <div>
                  <strong>{d.name || '未命名详情页'}</strong>
                  <small>
                    {localTime(d.updated)} · {d.count} 段 · {d.width} × {d.height} px
                  </small>
                </div>
                <ChevronRight size={17} />
              </button>
            ))
          : history?.map((row) => (
              <Result
                key={row.id}
                row={row}
                restore={async () => {
                  const page = await details.copy(row.id)
                  if (live.current) open(fresh(page))
                }}
              />
            ))}
        {(tab === 'drafts' ? pages : history)?.length === 0 && (
          <p>还没有{tab === 'drafts' ? '详情页草稿，编辑后会自动保存。' : '导出记录。'}</p>
        )}
        {!(tab === 'drafts' ? pages : history) && !problem && <p>正在读取…</p>}
      </div>
      {create && (
        <button className="md-primary" disabled={state.busy} onClick={create}>
          <Plus size={16} />
          新建详情页
        </button>
      )}
      <Feedback state={state} />
    </Panel>
  )
}
export function CopiesDialog({
  block,
  close,
  accept,
}: Close & { block?: PageBlock; accept: (data: CopyRecord['data']) => Promise<void> | void }) {
  const state = useAction()
  const [items, set] = useState<CopyRecord[]>()
  const [choice, select] = useState<CopyRecord>()
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])
  function cancel() {
    live.current = false
    close()
  }
  useEffect(() => {
    void state.act(async () => set(await copyApi.history()))
  }, [])
  return (
    <Panel title="已确认的文案" close={cancel} className="dp-records">
      {choice ? (
        <>
          <div className="dp-review-copy">
            <strong>{choice.data.brief.name}</strong>
            <p>
              {block
                ? Object.values(textFor(block, choice.data))[0] || '没有已核实的规格'
                : [
                    choice.data.listing.title,
                    ...choice.data.listing.points,
                    choice.data.listing.description,
                    choice.data.brief.facts,
                  ]
                    .filter(Boolean)
                    .join('\n')}
            </p>
          </div>
          <p>
            {block
              ? '只替换「' +
                names[block.kind] +
                '」的' +
                (block.kind === 'hero' ? '标题' : '正文') +
                '，请确认是同一件商品。'
              : '将用这份文案新建详情页。'}
          </p>
          <div className="dp-line">
            <button className="md-secondary" onClick={() => select(undefined)}>
              重新选择
            </button>
            <span className="grow" />
            <button
              className="md-primary"
              disabled={state.busy || (block?.kind === 'specs' && !choice.data.brief.facts.trim())}
              onClick={() =>
                void state.act(async () => {
                  if (live.current) await accept(choice.data)
                })
              }
            >
              <Check size={15} />
              {block ? '应用到本段' : '新建详情页'}
            </button>
          </div>
        </>
      ) : (
        <div className="dp-list">
          {items?.map((item) => (
            <button key={item.id} className="dp-summary" onClick={() => select(item)}>
              <div>
                <strong>{item.data.listing.title}</strong>
                <small>
                  {item.data.brief.name} · {localTime(item.updated)}
                </small>
              </div>
              <ArrowRight size={16} />
            </button>
          ))}
          {items?.length === 0 && (
            <p>还没有保存的文案。可以从首页打开「商品文案」，核对并保存后再选用。</p>
          )}
        </div>
      )}
      <Feedback state={state} />
    </Panel>
  )
}
export function NewDialog({
  open,
  close,
  copy,
}: Close & { open: (s: Session) => void; copy: () => void }) {
  const state = useAction()
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])
  function cancel() {
    live.current = false
    close()
  }
  function create(build: () => Promise<Session>) {
    void state.act(async () => {
      const next = await build()
      if (live.current) open(next)
    })
  }
  return (
    <Panel title="新建详情页" close={cancel}>
      <p>每次新建都会单独保存。请选同一件商品的照片，第一张用作首屏。</p>
      <ChooseButton
        multiple
        disabled={state.busy}
        label="新建详情页照片"
        className="md-primary"
        select={(files) =>
          create(async () => fresh(await fromInput({ files, ratio: '1:1', prompt: '' })))
        }
      >
        <Upload size={16} />
        选择商品照片
      </ChooseButton>
      <button className="md-secondary" onClick={copy} disabled={state.busy}>
        <Files size={16} />
        从已确认的文案开始
      </button>
      <button
        className="md-secondary"
        disabled={state.busy}
        onClick={() => create(async () => fresh(await fromInput(), 'blank'))}
      >
        <Plus size={16} />
        空白详情页
      </button>
      <button
        className="md-tertiary"
        disabled={state.busy}
        onClick={() =>
          create(async () => fresh(await (await import('./detailSample')).sampleSheet(), 'sample'))
        }
      >
        <ImagePlus size={16} />
        打开香水示例
      </button>
      <Feedback state={state} />
    </Panel>
  )
}
