import { useEffect, useRef, useState } from 'react'
import {
  FilePenLine,
  ArrowUpRight,
  Check,
  ChevronRight,
  Cloud,
  FileCheck2,
  ImagePlus,
  Layers,
  LoaderCircle,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Undo2,
} from 'lucide-react'
import {
  cardApi,
  inProgress,
  nextId,
  productBrief,
  sizeText,
  stage,
  type Analysis,
  type Card,
  type Profile,
} from './desk'
import { money } from './batch'
import { loadSample } from './trialRender'
import type { DeskProps } from './DeskWindows'
import { BlobImage, ChooseButton, DeskDialog, DeskHeader, Feedback, useAction } from './DeskUI'
import './product.css'

const fields = [
  ['name', '商品名称', '填写名称', 100],
  ['category', '品类', '例如 美妆个护', 60],
  ['color', '主色', '点击左侧色卡取色', 80],
  ['material', '外观质感', '例如 磨砂、金属光泽', 80],
  ['features', '可见亮点', '轮廓、造型或包装细节', 160],
  ['audience', '建议受众', '适合哪些人群', 100],
  ['platform', '展示平台', '例如 小红书、天猫', 60],
  ['style', '视觉风格', '期望的画面质感', 100],
  ['scene', '拍摄场景', '背景、光线与构图', 200],
  ['facts', '已核实信息', '成分、容量、功效等请核对后手动填写', 160],
] as const
function initial(card: Card, file: File, sample: boolean): Profile {
  const { observed, profile } = card
  return (
    profile ?? {
      name: file.name.replace(/\.[^.]*$/, '').slice(0, 100),
      color: observed.palette[0].toUpperCase(),
      scene: observed.scene,
      style: observed.style,
      category: '',
      features: '',
      material: '',
      audience: '',
      platform: '',
      facts: '',
      ...(sample
        ? {
            category: '美妆个护 · 香水',
            features: '圆角方瓶，银色瓶盖与浅蓝透明瓶身',
            material: '通透玻璃质感',
            audience: '偏爱清新香氛的人群',
            platform: '小红书',
            color: '冰川蓝 / 银灰',
          }
        : {}),
    }
  )
}
type Route = 'save' | 'apply' | 'canvas' | 'batch' | 'copy'
type Loaded = { file: File; card: Card; sample: boolean }
export default function ProductCard({ s, win, close, canvas }: DeskProps) {
  const state = useAction(),
    { act, fail, tell, busy } = state
  const [source, setSource] = useState<Loaded>(),
    [form, update] = useState<Profile>()
  const [undo, backup] = useState<Profile>(),
    [dirty, change] = useState(false)
  const [result, setResult] = useState<Analysis | null>(),
    [offline, disconnect] = useState(false)
  const [confirm, ask] = useState<'leave' | 'analyze' | 'reload' | File>()
  const [quoteId, ticket] = useState(nextId)
  const [uncertain, check] = useState(false)
  const [retry, reload] = useState(0)
  const seq = useRef(0),
    first = useRef(win.seed?.files[0])
  const card = source?.card,
    analysis = result?.data
  const pending = inProgress(analysis?.status)
  async function read(input?: File, sample = !input) {
    const n = ++seq.current
    const file = input ?? (await loadSample())
    const { key } = await stage(file)
    const detail = await cardApi.get(key)
    if (seq.current !== n) return
    setSource({ file, card: detail, sample })
    update(initial(detail, file, sample))
    change(false)
    backup(undefined)
    setResult(detail.analysis)
    disconnect(false)
    ticket(nextId())
    check(false)
  }
  useEffect(() => {
    void act(() => read(first.current))
    return () => {
      seq.current++
    }
  }, [retry])
  const activeId = pending ? result?.id : uncertain ? quoteId : undefined
  useEffect(() => {
    if (!activeId) return
    let live = true,
      timer: number
    const poll = async () => {
      try {
        const value = await cardApi.result(activeId)
        if (!live) return
        if (value.data.key !== card?.media.key) throw Error('原图与识别记录不匹配')
        setResult(value)
        check(false)
        disconnect(false)
        if (!inProgress(value.data.status)) {
          ticket(nextId())
          return
        }
      } catch {
        if (!live) return
        disconnect(true)
      }
      timer = window.setTimeout(poll, 1800)
    }
    timer = window.setTimeout(poll, 700)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [activeId, card?.media.key])
  function add(files: File[]) {
    if (busy || confirm) return
    if (files.length !== 1) return fail('商品资料卡一次分析一张图片')
    if (dirty) ask(files[0])
    else void act(() => read(files[0]))
  }
  function leave() {
    if (busy) return
    if (dirty) ask('leave')
    else close()
  }
  function changeField(key: keyof Profile, value: string) {
    if (!form) return
    update({ ...form, [key]: value })
    change(true)
  }
  function submit(route: Route) {
    if (!source || !form || !card) return
    void act(async () => {
      if (!form.name.trim()) throw Error('请先填写商品名称')
      const seed = {
        files: [source.file],
        ratio: win.seed?.ratio ?? '1:1',
        prompt: productBrief(win.seed?.prompt ?? '', form),
        profile: form,
      }
      if (route === 'batch' && seed.prompt.length > 500)
        throw Error('当前场景和资料合计超过 500 字，请精简后再带入批量')
      if (dirty || !card.profile) {
        const saved = await cardApi.save(card.media.key, card.revision, form)
        setSource({ ...source, card: { ...card, revision: saved.revision, profile: saved.data } })
        change(false)
        backup(undefined)
      }
      if (route === 'copy') s.showWork({ view: 'copy', seed })
      else if (route === 'batch') s.openBatch('styles', seed)
      else if (route === 'canvas') await canvas(seed)
      else if (route === 'apply' && win.apply) {
        await win.apply(form, source.file)
        close()
      } else tell('资料已保存到本机，重新选择这张图可继续使用')
    })
  }
  function confirmAction() {
    const action = confirm
    ask(undefined)
    if (action === 'leave') return close()
    if (action === 'reload' && source) return void act(() => read(source.file, source.sample))
    if (action instanceof File) return void act(() => read(action))
    if (action === 'analyze' && card)
      void act(async () => {
        try {
          const job = await cardApi.analyze(card.media.key, quoteId, card.quote)
          setResult(job)
          if (!inProgress(job.data.status)) ticket(nextId())
        } catch (e) {
          // A lost response can never trigger a second, independently billed request.
          if (!(e instanceof Error && 'code' in e) || e.code === 'OFFLINE') check(true)
          throw e
        }
      })
  }
  const method =
    card && { alpha: '透明主体', solid: '纯色背景', whole: '整图取色' }[card.observed.method]
  const suggestion = analysis?.profile
  return (
    <DeskDialog
      title="商品分析"
      close={leave}
      className="md-product"
      add={win.target ? undefined : add}
    >
      <DeskHeader title="商品分析" close={leave} disabled={busy}>
        {card?.profile && !dirty && (
          <span className="md-saved">
            <Check size={15} />
            已存本机
          </span>
        )}
        {source && (
          <button
            className="md-secondary"
            disabled={busy}
            onClick={() =>
              dirty ? ask('reload') : void act(() => read(source.file, source.sample))
            }
          >
            重新读取
          </button>
        )}
        {!win.target && (
          <ChooseButton select={add} label="更换商品原图" disabled={busy} className="md-secondary">
            <ImagePlus size={16} />
            换图
          </ChooseButton>
        )}
      </DeskHeader>
      {source && card && form ? (
        <div className="pc-layout">
          <section className="pc-visual">
            <div className="pc-stage">
              <span className="pc-flag">{source.sample ? '内置示例' : method}</span>
              <div className={'pc-photo' + (pending ? ' scanning' : '')}>
                <BlobImage blob={source.file} alt={source.file.name} />
                <span aria-hidden="true" />
                <span aria-hidden="true" />
              </div>
              <div className="pc-caption">
                <b className="truncate">{source.file.name}</b>
                <span>
                  {card.media.width} × {card.media.height} px　·　{sizeText(card.media.size)}
                </span>
              </div>
            </div>
            <div className="pc-readout">
              <div className="md-line">
                <h3>画面色板</h3>
                <span className="grow" />
                <span>
                  {method}　·　亮度{card.observed.tone}
                </span>
              </div>
              <div className="pc-palette">
                {card.observed.palette.map((c) => (
                  <button
                    key={c}
                    aria-label={'主色使用 ' + c}
                    title={'填入主色 ' + c}
                    onClick={() => changeField('color', c.toUpperCase())}
                    disabled={busy}
                  >
                    <i style={{ background: c }} />
                    {c.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <section className="pc-analysis">
              <div className="md-line">
                <ScanSearch size={19} />
                <h3>
                  {pending ? '正在分析商品' : card.quote.available ? 'AI 商品识别' : '本机分析'}
                </h3>
                <div className="grow" />
                {card.quote.available && !uncertain && (
                  <button
                    className="md-soft"
                    disabled={busy || pending}
                    onClick={() => ask('analyze')}
                  >
                    {pending ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}
                    {pending ? '识别中' : suggestion ? '重新识别' : 'AI 识别'}
                    {!pending && ' · ' + money(card.quote.estimate)}
                  </button>
                )}
              </div>
              <p>
                {offline || uncertain
                  ? '正在核对上次请求，网络恢复后自动查询，不会重发。'
                  : pending
                    ? '可以先填写资料，识别建议需手动采纳。'
                    : analysis?.error ||
                      (suggestion
                        ? 'AI 建议已返回，核对后再填入。' +
                          (analysis?.cost !== undefined ? ' 本次 ' + money(analysis.cost) : '')
                        : card.quote.available
                          ? '确认后才会发送一张缩略图。名称与外观建议需核对。'
                          : source.sample
                            ? '示例资料已预填。色板、亮度与场景建议由本机生成。'
                            : '取色与场景建议已就绪。云端识别未开启，其余资料可手动填写。')}
              </p>
            </section>
          </section>
          <section className="pc-sheet">
            <div className="pc-scroll">
              <div className="md-line">
                <h2>商品资料卡</h2>
                <div className="grow" />
                {undo && (
                  <button
                    className="md-tertiary"
                    disabled={busy}
                    onClick={() => {
                      update({ ...undo, facts: form.facts })
                      backup(undefined)
                      change(true)
                    }}
                  >
                    <Undo2 size={14} />
                    撤回建议
                  </button>
                )}
                {dirty && <span>未保存</span>}
              </div>
              <p>
                {card.profile
                  ? '已读取这张图上次确认的资料。'
                  : source.sample
                    ? '用这件示例熟悉流程，或换成自己的商品图。'
                    : '请核对自动填入的内容，空白项可稍后补充。'}
              </p>
              {suggestion && (
                <details className="pc-suggestions" open={!undo && !card.profile}>
                  <summary>
                    <Sparkles size={15} />
                    查看 AI 建议
                    <ChevronRight size={15} />
                  </summary>
                  <dl>
                    {fields.map(([key, label]) =>
                      key !== 'facts' && suggestion[key] ? (
                        <div key={key}>
                          <dt>{label}</dt>
                          <dd>{suggestion[key]}</dd>
                        </div>
                      ) : null,
                    )}
                  </dl>
                  <button
                    disabled={busy}
                    className="md-soft"
                    onClick={() => {
                      if (!undo) backup(form)
                      change(true)
                      update({ ...form, ...suggestion })
                      tell('已填入 9 项建议，手填事实保留，可撤回')
                    }}
                  >
                    采用建议
                  </button>
                </details>
              )}
              <fieldset className="pc-grid" disabled={busy}>
                {fields.map(([key, label, placeholder, maxLength]) => (
                  <label key={key} className={'pc-field pc-' + key}>
                    <span>
                      {key === 'facts' && <ShieldCheck size={14} />}
                      {label}
                      {key === 'facts' && <small>仅手动填写</small>}
                    </span>
                    {key === 'scene' || key === 'facts' ? (
                      <textarea
                        rows={2}
                        {...{ placeholder, maxLength }}
                        aria-label={label}
                        value={form[key]}
                        onChange={(e) => changeField(key, e.target.value)}
                      />
                    ) : (
                      <input
                        {...{ placeholder, maxLength }}
                        aria-label={label}
                        value={form[key]}
                        onChange={(e) => changeField(key, e.target.value)}
                      />
                    )}
                  </label>
                ))}
              </fieldset>
            </div>
            <footer className="pc-footer">
              <button className="md-tertiary" disabled={busy} onClick={() => submit('save')}>
                <FileCheck2 size={16} />
                确认保存
              </button>
              <div className="grow" />
              {win.target ? (
                <button disabled={busy} className="md-primary" onClick={() => submit('apply')}>
                  {win.target === 'batch' ? '应用到该商品' : '加入画布提示词'}
                  <ArrowUpRight size={16} />
                </button>
              ) : (
                <>
                  <button className="md-secondary" disabled={busy} onClick={() => submit('copy')}>
                    <FilePenLine size={15} />
                    商品文案
                  </button>
                  {win.apply && (
                    <button
                      className="md-secondary"
                      disabled={busy}
                      onClick={() => submit('apply')}
                    >
                      填入首页
                    </button>
                  )}
                  <button className="md-secondary" disabled={busy} onClick={() => submit('batch')}>
                    <Layers size={15} />
                    带入批量
                  </button>
                  <button className="md-primary" disabled={busy} onClick={() => submit('canvas')}>
                    带入画布
                    <ArrowUpRight size={16} />
                  </button>
                </>
              )}
            </footer>
          </section>
        </div>
      ) : (
        <div className="md-blank">
          {busy ? (
            <LoaderCircle size={26} className="spin" />
          ) : (
            <button className="md-secondary" onClick={() => reload((n) => n + 1)}>
              重新载入
            </button>
          )}
        </div>
      )}
      <Feedback state={state} />
      {confirm && (
        <DeskDialog
          small
          title={
            confirm === 'analyze'
              ? '确认 AI 识别'
              : confirm === 'leave'
                ? '离开前确认'
                : confirm === 'reload'
                  ? '重新读取前确认'
                  : '更换前确认'
          }
          close={() => ask(undefined)}
        >
          {confirm === 'analyze' && card ? (
            <>
              <Cloud size={25} />
              <h2>确认发送商品图？</h2>
              <p>
                只向视觉模型 {card.quote.model}{' '}
                发送当前图片的缩略图和固定识别要求。文件名、资料卡和手填信息留在本机。
              </p>
              <p>预计 {money(card.quote.estimate)}，费用按实际用量计算。仅识别，不生成图片。</p>
            </>
          ) : (
            <>
              <h2>资料还有修改未保存</h2>
              <p>继续会放弃本次编辑。上次已保存的资料仍会保留。</p>
            </>
          )}
          <div className="md-line">
            <button autoFocus className="md-secondary" onClick={() => ask(undefined)}>
              返回编辑
            </button>
            <div className="grow" />
            <button className="md-primary" onClick={confirmAction}>
              {confirm === 'analyze' ? '确认付费识别' : '放弃本次编辑'}
            </button>
          </div>
        </DeskDialog>
      )}
    </DeskDialog>
  )
}
