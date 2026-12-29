import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Clipboard,
  Cloud,
  FileDown,
  FilePenLine,
  HardDrive,
  History,
  LoaderCircle,
  Package,
  ShieldCheck,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import type { DeskProps } from './DeskWindows'
import { BlobImage, DeskDialog, DeskHeader, Feedback, useAction } from './DeskUI'
import {
  copyApi,
  inProgress,
  localTime,
  nextId,
  type CopyBrief,
  type CopyQuote,
  type CopyTask,
  type CopyRecord,
  type DeskWindow,
} from './desk'
import { money } from './batch'
import {
  cleanBrief,
  composeLocal,
  emptyCopy,
  example,
  exportCopies,
  localCopy,
  localKey,
  parts,
  readCopy,
  showCopy,
  textOf,
  type DraftCopy,
} from './copywriting'
import './listing.css'

type Page = { brief: CopyBrief; text: DraftCopy }
function start(win: DeskWindow): Page {
  const row = win.product,
    card = win.seed?.profile
  if (row || card || win.seed?.files[0]) {
    return {
      brief: {
        name: row?.product_name ?? card?.name ?? '',
        features: row?.selling_point ?? card?.features ?? '',
        facts: row?.facts ?? card?.facts ?? '',
        platform: '商品页',
        tone: '简洁',
      },
      text: row?.listing ? showCopy(row.listing) : emptyCopy,
    }
  }
  return localCopy() ?? { brief: example, text: composeLocal(example) }
}
const labels: Record<keyof DraftCopy, string> = {
  title: '填写上架标题',
  points: '每行一条，最多三条',
  description: '结合已核实的商品信息，介绍外观与使用场景',
  keywords: '用顿号、逗号或换行分隔',
}
const limits = { title: 100, points: 302, description: 500, keywords: 263 }
const status = {
  queued: '等待中',
  running: '正在起草',
  succeeded: '待核对',
  interrupted: '已中断',
  failed: '未成功',
}
export default function ListingEditor({ win, close, s }: DeskProps) {
  const state = useAction()
  const { act, busy, tell, fail } = state
  const [page, set] = useState(() => start(win))
  const { brief, text } = page
  const [last, undo] = useState<Page>()
  const [quote, price] = useState<CopyQuote>()
  const [dialog, open] = useState<'send' | 'records' | 'save' | 'leave'>()
  const [records, remember] = useState<CopyRecord[]>([])
  const [jobs, history] = useState<CopyTask[]>([])
  const [proof, review] = useState<CopyTask>()
  const [waiting, track] = useState('')
  const [lost, offline] = useState(false)
  const [dirty, change] = useState(false)
  const [localFailed, setLocalFailed] = useState(false)
  const [retry, again] = useState(0)
  const [confirmed, mark] = useState('')
  const plain = !win.product && !win.seed?.profile && !win.seed?.files.length
  const image = win.product?.file ?? win.seed?.files[0]
  const sample = plain && JSON.stringify(brief) === JSON.stringify(example)
  const locked = busy || !!waiting || !!proof
  const snapshot = JSON.stringify(page)
  const linked = !!win.adopt
  const id = useRef('')
  const [syncTitle, sync] = useState(false)
  const [manual, showManual] = useState('')
  const sameProduct = (v: CopyBrief) => !linked || v.name === brief.name
  useEffect(() => {
    let live = true
    void copyApi
      .quote()
      .then((result) => {
        if (live) price(result)
      })
      .catch(() => {
        if (live) offline(true)
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!plain || !dirty) return
    try {
      localStorage.setItem(localKey, snapshot)
      setLocalFailed(false)
    } catch {
      setLocalFailed(true)
      fail('暂时无法自动保存草稿，请在关闭前确认保存')
    }
  }, [snapshot, plain, dirty])
  useEffect(() => {
    if (!waiting) return
    let live = true,
      timer: number
    async function poll() {
      try {
        const value = await copyApi.result(waiting)
        if (!live) return
        offline(false)
        if (inProgress(value.data.status)) timer = window.setTimeout(poll, 1200)
        else {
          track('')
          if (value.data.listing) {
            review(value)
            tell('文案建议已到，可以对照原稿核实')
          } else fail(value.data.error || '未返回可编辑的文案')
        }
      } catch {
        if (live) offline(true)
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [waiting, retry])

  function replace(next: Page, notice?: string) {
    undo(page)
    set(next)
    change(true)
    review(undefined)
    open(undefined)
    if (notice) tell(notice)
  }
  function revise(next: Partial<Page>) {
    set({ ...page, ...next })
    change(true)
  }
  function field(key: keyof CopyBrief, value: string) {
    revise({ brief: { ...brief, [key]: value } })
  }
  function leave() {
    if (busy) return
    if ((!plain && dirty) || (plain && dirty && localFailed) || waiting) open('leave')
    else close()
  }
  function recent() {
    void act(async () => {
      const [saved, tasks] = await Promise.all([copyApi.history(), copyApi.recent()])
      remember(saved)
      history(tasks)
      open('records')
    })
  }
  function request() {
    if (locked) return
    void act(async () => {
      cleanBrief(brief)
      const current = await copyApi.quote()
      price(current)
      if (!current.available) throw Error('当前为本机模式，请使用本机起草')
      id.current = nextId()
      open('send')
    })
  }
  function send() {
    if (!quote) return
    open(undefined)
    void act(async () => {
      try {
        const task = await copyApi.generate(id.current, cleanBrief(brief), quote)
        track(task.id)
        offline(false)
      } catch (e) {
        if (!(e instanceof Error && 'code' in e) || e.code === 'OFFLINE') {
          offline(true)
          track(id.current)
        }
        throw e
      }
    })
  }
  function validate() {
    return copyApi.review(cleanBrief(brief), readCopy(text))
  }
  function save() {
    open(undefined)
    void act(async () => {
      const source = cleanBrief(brief),
        output = readCopy(text)
      if (linked && source.features.length > 160)
        throw Error('套图里的核心卖点最多 160 字，请先精简')
      const result = await copyApi.save(source, output, id.current)
      mark(snapshot)
      change(false)
      setLocalFailed(false)
      if (win.adopt) {
        win.adopt(result.data.brief, result.data.listing, syncTitle)
        close()
      } else {
        if (plain)
          try {
            localStorage.setItem(localKey, snapshot)
          } catch {
            /* server copy is safe */
          }
        tell('已保存到本机文案记录')
      }
    })
  }
  function copy(value: string) {
    void act(async () => {
      await validate()
      try {
        await navigator.clipboard.writeText(value)
        tell('已复制到剪贴板')
      } catch {
        showManual(value)
      }
    })
  }
  const suggested = proof?.data.listing ? showCopy(proof.data.listing) : undefined
  const facts = [
    ['商品名称', brief.name],
    ['商品特点', brief.features],
    ['核实信息', brief.facts],
    ['用途和语气', brief.platform + ' · ' + brief.tone],
  ]
  return (
    <DeskDialog title="商品文案" className="lc" close={leave}>
      <DeskHeader title="商品文案" close={leave} disabled={busy}>
        <span className="md-saved">
          <HardDrive size={15} />
          {plain && dirty
            ? localFailed
              ? '草稿尚未保存到本机'
              : '草稿已保留在本机'
            : '仅保存在这台设备'}
        </span>
        <button className="md-secondary" onClick={recent} disabled={busy || !!waiting}>
          <History size={16} />
          文案记录
        </button>
      </DeskHeader>
      <div className="lc-layout">
        <aside className="lc-input">
          <div className="lc-heading">
            <h3>商品资料</h3>
            {plain && (
              <button
                className="md-tertiary"
                disabled={locked}
                onClick={() =>
                  replace(
                    sample || brief.name
                      ? { brief: { ...brief, name: '', features: '', facts: '' }, text: emptyCopy }
                      : { brief: example, text: composeLocal(example) },
                  )
                }
              >
                {sample ? '换成我的商品' : brief.name ? '清空资料' : '填入示例'}
              </button>
            )}
          </div>
          <div className="lc-product">
            {image ? (
              <BlobImage blob={image} />
            ) : sample ? (
              <img src="/mira-trial.png" alt="示例香氛" />
            ) : (
              <Package size={26} />
            )}
            <div>
              <strong>{brief.name || '新商品'}</strong>
              <span>
                {sample
                  ? '示例商品 · 资料仅用于演示'
                  : image
                    ? '照片仅本机显示，不随文案发送'
                    : '可直接填写，无需上传图片'}
              </span>
            </div>
          </div>
          <fieldset disabled={locked}>
            <label>
              商品名称
              <input
                aria-label="商品名称"
                maxLength={100}
                placeholder="例如 冰蓝随行杯"
                value={brief.name}
                onChange={(e) => field('name', e.target.value)}
              />
            </label>
            <label>
              商品特点
              <textarea
                rows={3}
                aria-label="商品特点"
                maxLength={linked ? 160 : 300}
                value={brief.features}
                onChange={(e) => field('features', e.target.value)}
                placeholder="填写真实的设计特点，多个特点可用逗号隔开"
              />
            </label>
            <label>
              <span>
                <ShieldCheck size={15} />
                已核实信息
              </span>
              <textarea
                rows={2}
                aria-label="已核实信息"
                maxLength={300}
                value={brief.facts}
                onChange={(e) => field('facts', e.target.value)}
                placeholder="如材质、容量、尺寸，未知请留空"
              />
            </label>
            <div className="lc-options">
              {(['platform', 'tone'] as const).map((key) => (
                <label key={key}>
                  {key === 'tone' ? '语气' : '使用场合'}
                  <select value={brief[key]} onChange={(e) => field(key, e.target.value)}>
                    {(key === 'tone'
                      ? ['简洁', '轻松', '专业']
                      : ['商品页', '社交分享', '搜索列表']
                    ).map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="lc-run">
            <button
              className={quote?.available ? 'md-secondary' : 'md-primary'}
              disabled={locked}
              onClick={() =>
                void act(() =>
                  replace({ brief, text: composeLocal(brief) }, '已用填写的资料起草，可撤回'),
                )
              }
            >
              <FilePenLine size={16} />
              本机起草
            </button>
            {quote?.available ? (
              <button className="md-primary" onClick={request} disabled={locked}>
                <Sparkles size={16} />
                AI 起草
              </button>
            ) : (
              <span className="lc-local">
                <HardDrive size={16} />
                免费 · 本机处理
              </span>
            )}
          </div>
          <p>
            {quote?.available
              ? '本机起草只整理已有资料。AI 起草会先展示发送内容和预估费用。'
              : '本机起草整理已有资料，连接云端模型后可用 AI 改写。'}
          </p>
        </aside>
        <section className="lc-writing">
          <div className="lc-heading">
            <h3>{suggested ? '核对 AI 建议' : '上架文案'}</h3>
            {!suggested && <span>{confirmed === snapshot ? '已保存' : '可直接编辑'}</span>}
            <div className="grow" />
            {last && !suggested && (
              <button
                className="md-tertiary"
                disabled={locked}
                onClick={() => {
                  set(last)
                  undo(undefined)
                  change(true)
                }}
              >
                <Undo2 size={15} />
                撤回
              </button>
            )}
            {suggested ? (
              <button className="md-secondary" onClick={() => review(undefined)}>
                保留原稿
              </button>
            ) : (
              <button
                className="md-secondary"
                disabled={!textOf(text) || busy}
                onClick={() => copy(textOf(text))}
              >
                <Clipboard size={15} />
                复制全部
              </button>
            )}
          </div>
          {waiting && (
            <div role="status" className="lc-progress">
              <LoaderCircle size={16} className="spin" />
              {lost ? '连接中断，尚未重新提交' : '正在撰写文案，请稍候'}
              {lost && (
                <button className="md-tertiary" onClick={() => again((n) => n + 1)}>
                  查询结果
                </button>
              )}
            </div>
          )}
          <div className="lc-paper">
            {suggested && (
              <div className="lc-compare">
                <span>当前文案</span>
                <span>AI 建议</span>
              </div>
            )}
            {(Object.keys(parts) as (keyof DraftCopy)[]).map((key) => (
              <div className={'lc-piece lc-' + key} key={key}>
                <div className="lc-heading">
                  <label htmlFor={'copy-' + key}>{parts[key]}</label>
                  <div className="grow" />
                  {!suggested && (
                    <>
                      <small>
                        {key === 'points'
                          ? '每行一条 · 最多三条'
                          : key === 'keywords'
                            ? '用顿号分隔'
                            : text[key].length + ' / ' + limits[key]}
                      </small>
                      <button
                        onClick={() => copy(text[key])}
                        disabled={!text[key] || busy}
                        aria-label={'复制' + parts[key]}
                        title={'复制' + parts[key]}
                      >
                        <Clipboard size={15} />
                      </button>
                    </>
                  )}
                </div>
                {suggested ? (
                  <div className="lc-compare">
                    <div>{text[key] || '未填写'}</div>
                    <div>{suggested[key]}</div>
                  </div>
                ) : (
                  <textarea
                    id={'copy-' + key}
                    rows={key === 'points' || key === 'description' ? 3 : 1}
                    maxLength={limits[key]}
                    placeholder={labels[key]}
                    value={text[key]}
                    disabled={busy}
                    onChange={(e) => revise({ text: { ...text, [key]: e.target.value } })}
                  />
                )}
              </div>
            ))}
          </div>
          <footer>
            {suggested ? (
              <>
                <p>采用后仍可编辑，请核实每一项事实。</p>
                <div className="grow" />
                <button
                  className="md-primary"
                  onClick={() =>
                    replace(
                      { brief: proof!.data.brief, text: suggested },
                      '已填入建议，确认前仍可撤回',
                    )
                  }
                >
                  采用建议
                  <ArrowRight size={16} />
                </button>
              </>
            ) : (
              <>
                <p>请核实规格与宣传用语。保存后不会自动发布。</p>
                <div className="grow" />
                <button
                  className="md-secondary"
                  disabled={busy || !textOf(text)}
                  onClick={() =>
                    void act(async () => {
                      await validate()
                      tell(
                        await exportCopies([
                          { sku: win.product?.sku_id ?? '', listing: readCopy(text) },
                        ]),
                      )
                    })
                  }
                >
                  <FileDown size={16} />
                  导出 CSV
                </button>
                {!linked && confirmed === snapshot ? (
                  <button
                    className="md-primary"
                    disabled={busy}
                    onClick={() =>
                      s.showWork({
                        view: 'detail',
                        approved: { brief: cleanBrief(brief), listing: readCopy(text) },
                        seed: win.seed,
                      })
                    }
                  >
                    做详情页 <ArrowRight size={16} />
                  </button>
                ) : (
                  <button
                    className="md-primary"
                    disabled={busy || !textOf(text) || waiting !== ''}
                    onClick={() =>
                      void act(async () => {
                        await validate()
                        id.current = nextId()
                        open('save')
                      })
                    }
                  >
                    <Check size={17} />
                    {linked ? '应用到套图' : '核对并保存'}
                  </button>
                )}
              </>
            )}
          </footer>
        </section>
      </div>
      <Feedback state={state} />

      {dialog && dialog !== 'records' && (
        <DeskDialog
          small
          title={
            dialog === 'send' ? '核对发送资料' : dialog === 'save' ? '确认商品文案' : '离开文案'
          }
          close={() => open(undefined)}
        >
          {dialog === 'send' ? (
            <>
              <Cloud size={25} />
              <h3>核对发送资料</h3>
              <p>
                将以下文字发给 {quote?.model} 起草一次文案，预计 {money(quote?.estimate ?? 0)}
                。不发送图片或文件，失败不自动重试。
              </p>
              <dl className="lc-summary">
                {facts.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value || '未填写'}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : dialog === 'save' ? (
            <>
              <ShieldCheck size={25} />
              <h3>确认商品文案</h3>
              <p>
                {linked
                  ? '保存一份记录，并将资料和文案带回这件商品。原照片不会被修改。'
                  : '核实内容无误后，将这份文案保存到本机记录。'}
              </p>
              <div className="lc-proof">{textOf(text)}</div>
              {linked && (
                <label className="lc-check">
                  <input
                    type="checkbox"
                    checked={syncTitle}
                    onChange={(e) => sync(e.target.checked)}
                  />
                  同时用文案标题和第一条卖点替换套图上的商品名与卖点
                </label>
              )}
            </>
          ) : (
            <>
              <h3>离开商品文案？</h3>
              <p>
                {waiting ? '模型可能仍在处理，结果可在文案记录里查看。' : ''}
                {plain && dirty && localFailed
                  ? '本机草稿自动保存失败，离开将丢失改动；可先返回并核对保存。'
                  : ''}
                {!plain && dirty ? '未保存的改动将被丢弃。' : ''}
              </p>
            </>
          )}
          <div className="md-line">
            <button className="md-secondary" onClick={() => open(undefined)}>
              {dialog === 'leave' ? '继续编辑' : '返回修改'}
            </button>
            <div className="grow" />
            <button
              className="md-primary"
              onClick={dialog === 'send' ? send : dialog === 'save' ? save : close}
            >
              {dialog === 'send'
                ? '确认发送一次'
                : dialog === 'save'
                  ? linked
                    ? '确认应用'
                    : '确认保存'
                  : '离开'}
            </button>
          </div>
        </DeskDialog>
      )}
      {dialog === 'records' && (
        <DeskDialog small className="lc-library" title="文案记录" close={() => open(undefined)}>
          <div className="lc-heading">
            <h3>文案记录</h3>
            <div className="grow" />
            <button className="md-icon" aria-label="关闭文案记录" onClick={() => open(undefined)}>
              <X size={16} />
            </button>
          </div>
          <h4>已保存文案</h4>
          {records
            .filter((v) => sameProduct(v.data.brief))
            .map((v) => (
              <button
                key={v.id}
                className="lc-record"
                onClick={() =>
                  replace(
                    { brief: v.data.brief, text: showCopy(v.data.listing) },
                    '已载入文案，可撤回',
                  )
                }
              >
                <FilePenLine size={17} />
                <span>
                  <strong>{v.data.listing.title}</strong>
                  <small>
                    {localTime(v.updated)} · {v.data.brief.platform}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          {!records.some((v) => sameProduct(v.data.brief)) && (
            <p>还没有保存过{linked ? '这件商品的' : ''}文案</p>
          )}
          <h4>AI 起草记录</h4>
          {jobs
            .filter((v) => sameProduct(v.data.brief))
            .map((v) => (
              <button
                key={v.id}
                className="lc-record"
                disabled={!v.data.listing && !inProgress(v.data.status)}
                onClick={() => {
                  open(undefined)
                  if (inProgress(v.data.status)) {
                    track(v.id)
                    offline(false)
                  } else review(v)
                }}
              >
                <Sparkles size={17} />
                <span>
                  <strong>
                    {v.data.brief.name} · {status[v.data.status]}
                  </strong>
                  <small>
                    {localTime(v.updated)} ·{' '}
                    {v.data.cost !== undefined ? '估算 ' + money(v.data.cost) : v.data.model}
                  </small>
                  {v.data.error && <small>{v.data.error}</small>}
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          {!jobs.some((v) => sameProduct(v.data.brief)) && <p>暂无 AI 起草记录</p>}
        </DeskDialog>
      )}
      {!!manual && (
        <DeskDialog small title="复制文字" close={() => showManual('')}>
          <h3>已选中文字，按 ⌘ C 复制</h3>
          <textarea
            aria-label="待复制文字"
            readOnly
            autoFocus
            rows={8}
            onFocus={(e) => e.currentTarget.select()}
            value={manual}
          />
          <button className="md-primary" onClick={() => showManual('')}>
            完成
          </button>
        </DeskDialog>
      )}
    </DeskDialog>
  )
}
