import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  Cloud,
  Eye,
  Images,
  Laptop,
  ListChecks,
  Play,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import { nextId } from '../desk'
import { useCatalogRead as useRead } from '../catalogState'
import { errMsg } from '../studio'
import {
  api,
  type Art,
  type Background,
  type Line,
  type Quote,
  type Result,
  type Row,
  type Selection,
  type Work,
} from './api'
import { Check as Pick, Drawer, Loading, Thumb, useDirty } from './Common'
import {
  backgrounds,
  complete,
  medium,
  money,
  needImages,
  phases,
  planned,
  scope,
  trialOk,
  type Ui,
} from './model'

export function Planner({
  ui,
  rows,
  command,
  slot,
}: {
  ui: Ui
  rows: Row[]
  command: string
  slot?: string
}) {
  const [text, write] = useState(command)
  const [method, choose] = useState<Work['method']>('local')
  const [background, paint] = useState<Background>()
  const [keys, set] = useState<string[] | undefined>(slot ? [slot] : undefined)
  const [allowed, approve] = useState(false)
  const [result, accept] = useState<Result>()
  const [error, fail] = useState('')
  const { plan } = ui
  const parsed = useRead(text.trim() ? text : '', () => api.intentQuote(text), 240)
  const offer = parsed.data
  const active = result?.status === 'queued' || result?.status === 'running'
  const requestData = {
    ...scope(plan, rows),
    text,
    slots: keys || [],
    method,
    background,
    intent_id: result?.status === 'succeeded' ? result.id : undefined,
  }
  const read = useRead(
    JSON.stringify(requestData),
    () => api.outline(requestData),
    text === command ? 0 : 140,
  )
  const outline = read.data
  const [request] = useState(nextId)
  const [intentId, renew] = useState(nextId)
  const keysChanged = slot
    ? !keys || keys.length !== 1 || keys[0] !== slot
    : keys !== undefined
  useDirty(
    ui,
    text !== command ||
      method !== 'local' ||
      background !== undefined ||
      keysChanged ||
      !!result,
  )
  const choices = plan.scheme.slots.map((slot) => ({
    ...slot,
    count: rows.filter((r) => needImages(r).some((c) => c.key === slot.key)).length,
  }))
  const selected = (keys ?? outline?.suggested ?? []).filter(
    (k) => !outline?.protected.includes(k) && choices.some((s) => s.count && s.key === k),
  )
  const units = keys?.length === 0 ? {} : outline?.units || {}
  const n = Object.values(units).flat().length
  useEffect(() => {
    if (!result || !active || error) return
    let live = true
    const timer = window.setTimeout(
      () =>
        api.intent(result.id).then(
          (r) => {
            if (live) accept(r)
          },
          (e) => {
            if (live) fail(errMsg(e))
          },
        ),
      1100,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [result, active, error])
  function parse() {
    if (!allowed || active || !offer?.available) return
    void ui.act(async () => {
      const r = await api.parse(text, offer, intentId)
      accept(r)
      approve(false)
      set(undefined)
    })
  }
  function order() {
    if (active || !n) return
    void ui.act(async () => {
      const w = await api.order({
        ...scope(plan, rows),
        text,
        slots: selected,
        method,
        background: background || outline?.background,
        intent_id: result?.status === 'succeeded' ? result.id : undefined,
        request_id: request,
      })
      ui.go({ type: 'run', id: w.id })
      ui.refresh()
    })
  }
  return (
    <Drawer
      ui={ui}
      title="预览补图任务"
      overline={plan.scheme.name + '  /  ' + rows.length + ' 件商品'}
      wide
      footer={
        <>
          <span className="la-foot-note">只列清单，不会启动制作</span>
          <span className="grow" />
          <button
            className="md-primary"
            disabled={
              !n || ui.busy || active || (!keys && !!text.trim() && !parsed.data && !parsed.issue)
            }
            onClick={order}
          >
            <ListChecks size={16} />
            创建任务清单
          </button>
        </>
      }
    >
      <div className="la-form">
        <div className="la-row between">
          <h3>补图指令</h3>
          <small>只处理所选商品的空位</small>
        </div>
        <textarea
          aria-label="编辑补图指令"
          rows={2}
          disabled={active || ui.busy}
          value={text}
          maxLength={400}
          placeholder="例如，主图不动，只补场景图"
          onChange={(e) => {
            write(e.target.value)
            accept(undefined)
            approve(false)
            set(undefined)
            renew(nextId())
            fail('')
          }}
        />
        {parsed.issue && <p role="alert">{parsed.issue} · 可以手动选择图位。</p>}
        {offer?.available && !result && (
          <details className="la-expand">
            <summary>
              用 DeepSeek 辅助解析 <small>可选 · 预计 {money(offer.estimate)}</small>
            </summary>
            <p>
              默认在本机识别。启用后仅发送上面的文字和解析指令，建议不要填写真实货号、价格或隐私资料。解析不会启动生图。
            </p>
            <div className="la-row between wrap">
              <label className="la-box">
                <input
                  type="checkbox"
                  checked={allowed}
                  onChange={(e) => approve(e.target.checked)}
                />
                同意发送文字并计费
              </label>
              <button className="md-soft" disabled={!allowed || ui.busy} onClick={parse}>
                <Cloud size={15} />
                解析一次
              </button>
            </div>
          </details>
        )}
        {active && !error && <Loading>正在解析指令，结果不会直接启动制作</Loading>}
        {error && <Loading issue={error} retry={() => fail('')} />}
        {(result?.error || result?.status === 'interrupted') && (
          <p className="la-hint warn">
            {result.error || '解析中断，请改用本机判断，不会自动重试。'}
          </p>
        )}
        <div className="la-row between wrap">
          <h3>需要补哪些图</h3>
          <small>{result?.suggestion ? '模型建议' : keys ? '手动选择' : '本机识别'} · 可调整</small>
        </div>
        {read.issue && (
          <div role="alert" className="la-hint warn">
            {read.issue}
          </div>
        )}
        <div className="la-tags">
          {choices.map((s) => (
            <button
              key={s.key}
              disabled={!s.count || active || outline?.protected.includes(s.key)}
              aria-pressed={selected.includes(s.key)}
              onClick={() =>
                set(
                  selected.includes(s.key)
                    ? selected.filter((k) => k !== s.key)
                    : [...selected, s.key],
                )
              }
            >
              {selected.includes(s.key) && <Check size={13} />}
              {s.label} · {outline?.protected.includes(s.key) ? '保留' : s.count || '已齐'}
            </button>
          ))}
        </div>
        <details
          className="la-expand"
          open={!!outline && rows.length !== Object.keys(units).length && rows.length < 9}
        >
          <summary>
            {!outline && !read.issue
              ? '正在核对范围…'
              : '本次范围 · ' + Object.keys(units).length + ' 件商品 · 补 ' + n + ' 张'}
          </summary>
          {rows.map((r) => (
            <div className="la-next" key={r.unit}>
              <span>
                {r.sku} · {r.name}
              </span>
              <small>
                {needImages(r)
                  .filter((c) => units[r.unit]?.includes(c.key))
                  .map((c) => c.label)
                  .join('、') || '跳过'}
              </small>
            </div>
          ))}
        </details>
        {outline?.limit != null && (
          <small>
            按勾选和图位顺序，{outline.per_unit ? '每件' : '合计'}最多补 {outline.limit} 张。
          </small>
        )}
        <div className="la-method">
          {(['local', 'ai'] as const).map((k) => (
            <button key={k} aria-pressed={method === k} onClick={() => choose(k)}>
              {k === 'local' ? <Laptop size={18} /> : <Sparkles size={18} />}
              <span>
                <strong>{k === 'local' ? '本机排版' : 'AI 场景制作'}</strong>
                <small>{k === 'local' ? '参考图与底色合成 · 免费' : '单独报价 · 先试一张'}</small>
              </span>
            </button>
          ))}
        </div>
        <label>
          场景底色
          <select
            value={background || ''}
            onChange={(e) => paint((e.target.value || undefined) as Background | undefined)}
          >
            <option value="">
              {outline && !background
                ? outline.origin + ' · ' + backgrounds[outline.background]
                : '按指令和方案风格'}
            </option>
            {Object.entries(backgrounds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <p className="la-hint">
          先找同货号的可复用通过稿，再用档案首图或现有主图作为参考。已占用的图位和指令中明确保留的图位会跳过。
          {method === 'local'
            ? '本机只做排版。背景复杂时保留整张照片，放入场景中。'
            : '调用真实模型前会列出图片、文字和预计费用。'}
        </p>
      </div>
    </Drawer>
  )
}

type Ticket = { body: Selection; quote: Quote; id: string }
export function Run({ ui, id }: { ui: Ui; id: string }) {
  const read = useRead(id, () => api.sync(id))
  return read.data ? (
    <Tasks ui={ui} initial={read.data} />
  ) : (
    <Drawer title="补图任务" ui={ui}>
      <Loading issue={read.issue} retry={read.retry} />
    </Drawer>
  )
}

function currentPic(line: Line): Art | undefined {
  return (
    line.reuse ||
    (line.candidate ? medium(line.candidate) : line.source ? medium(line.source) : undefined)
  )
}
export const runnable = (w: Work) => w.lines.filter(planned).map((l) => l.id)
function nameOf(w: Work) {
  return w.cancelled
    ? '任务已停止'
    : complete(w)
      ? '补图完成'
      : w.running
        ? '正在制作'
        : w.waiting
          ? '核对候选图'
          : trialOk(w)
            ? '继续制作'
            : '补图任务清单'
}

function ProofPhoto({ plan, line, value }: { plan: string; line: Line; value: Art }) {
  const [single, toggle] = useState(false)
  const label = line.reuse
    ? '通过稿'
    : line.status === 'accepted'
      ? '已采用'
      : line.candidate
        ? '候选图'
        : '参考图'
  const compare = !!line.source && !!(line.candidate || line.reuse)
  return (
    <div>
      {compare && (
        <div className="la-row between la-proof-bar">
          <strong>
            {line.sku} · {line.label}
          </strong>
          <button onClick={() => toggle(!single)} className="la-link" aria-pressed={single}>
            {single ? '对照参考图' : '单看' + label}
          </button>
        </div>
      )}
      {compare && !single && line.source ? (
        <div className="la-compare la-proof-pair">
          <figure>
            <Thumb
              plan={plan}
              unit={line.unit}
              value={medium(line.source)}
              large
              alt={line.sku + ' 参考图'}
            />
            <figcaption>参考图</figcaption>
          </figure>
          <figure>
            <Thumb plan={plan} unit={line.unit} value={value} large alt={line.sku + ' ' + label} />
            <figcaption>{label}</figcaption>
          </figure>
        </div>
      ) : (
        <div className="la-review-photo">
          <Thumb plan={plan} unit={line.unit} value={value} large alt={line.sku + ' ' + label} />
          {!compare && (
            <span>
              {line.sku} · {label}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function Tasks({ ui, initial }: { ui: Ui; initial: Work }) {
  const [w, set] = useState(initial)
  const [issue, fail] = useState('')
  const [chosen, choose] = useState<string[]>(() =>
    runnable(initial).slice(0, trialOk(initial) ? 30 : 1),
  )
  const [focus, open] = useState(
    initial.lines.find((v) => v.status === 'review')?.id || chosen[0] || initial.lines[0].id,
  )
  const [stop, ask] = useState(false)
  const [note, write] = useState(w.note)
  const [savedNote, markSaved] = useState(w.note)
  useDirty(ui, note !== savedNote)
  const [offer, quote] = useState<Ticket>()
  const [allowed, allow] = useState(false)
  const current = w.lines.find((v) => v.id === focus) || w.lines[0]
  const finished = complete(w)
  const trial = !trialOk(w)
  const locked = !!(w.running || w.cancelled || w.stale || finished)
  const todo = runnable(w)
  const photo = currentPic(current)
  const review = w.lines.filter((l) => l.status === 'review')
  const plannedCost = w.lines.filter(planned).reduce((n, l) => n + l.cost, 0)
  const inflight = useRef(false)
  function reset() {
    allow(false)
    quote(undefined)
    ask(false)
  }
  function update(next: Work, preferred?: string, submittedNote?: string) {
    set(next)
    if (submittedNote !== undefined) markSaved(submittedNote)
    fail('')
    reset()
    const left = runnable(next)
    const preferredReady = next.lines.find((l) => l.id === preferred && l.status === 'review')
    const active = preferredReady || next.lines.find((v) => v.status === 'review')
    choose(left.slice(0, trialOk(next) ? 30 : 1))
    open(active?.id || left[0] || preferred || next.lines[0].id)
    ui.refresh()
  }
  useEffect(() => {
    if (!w.running || ui.busy || issue) return
    let live = true
    const timer = window.setTimeout(async () => {
      if (inflight.current) return
      try {
        const next = await api.sync(w.id)
        if (live) {
          if (next.running) set(next)
          else update(next)
        }
      } catch (e) {
        if (live) fail(errMsg(e))
      }
    }, 1300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [w, ui.busy, issue])
  function toggle(id: string) {
    if (locked) return
    if (trial) choose([id])
    else if (chosen.includes(id)) choose(chosen.filter((x) => x !== id))
    else if (chosen.length >= 30) {
      ui.fail('一轮最多制作 30 张，可以分轮继续')
      return
    } else choose([...chosen, id])
    open(id)
    reset()
  }
  function estimate() {
    if (!chosen.length || locked) return
    void ui.act(async () => {
      const body = { ids: chosen, trial, revision: w.revision, note }
      const q = await api.offer(w.id, body)
      quote({ quote: q, body, id: nextId() })
      allow(false)
    })
  }
  function run() {
    if (!offer || locked || (offer.quote.mode === 'api' && !allowed)) return
    void ui.act(async () => {
      inflight.current = true
      try {
        update(
          await api.start(w.id, offer.body, offer.quote, offer.id, allowed),
          offer.body.ids[0],
          offer.body.note ?? '',
        )
      } finally {
        inflight.current = false
      }
    })
  }
  function decide(yes: boolean) {
    void ui.act(async () => {
      const next = await api.decide(w, current.id, yes)
      update(next, current.id)
      ui.tell(
        yes
          ? current.sku + ' · ' + current.label + ' 已通过，已保存到当前方案'
          : '未采用，不会自动重做',
      )
    })
  }

  const paying = offer?.quote.mode === 'api'
  const cloud = w.mode === 'api'
  const modeLabel = cloud ? 'AI 制作' : w.mode === 'mock' ? '模拟制作' : '本机排版'
  const button = trial ? '试做一张' : '制作 ' + chosen.length + ' 张'
  const refresh = () => ui.act(async () => update(await api.sync(w.id), focus))
  const allReused = w.lines.filter((l) => l.reuse && l.status === 'review').length
  return (
    <Drawer
      section={!!offer}
      title={nameOf(w)}
      ui={ui}
      overline={w.name + '  /  ' + modeLabel}
      wide
      footer={
        <>
          {stop ? (
            <>
              <button className="md-secondary" onClick={() => ask(false)}>
                先保留
              </button>
              <span className="grow" />
              <button
                className="md-primary"
                disabled={ui.busy}
                onClick={() => ui.act(async () => update(await api.stop(w)))}
              >
                确认停止余项
              </button>
            </>
          ) : offer ? (
            <>
              <button className="md-secondary" disabled={ui.busy} onClick={reset}>
                修改清单
              </button>
              <span className="grow" />
              <button
                className="md-primary"
                disabled={ui.busy || !!(paying && !allowed)}
                onClick={run}
              >
                <Play size={15} />
                确认{button} · {money(offer.quote.estimate)}
              </button>
            </>
          ) : w.cancelled || finished ? (
            <>
              <span className="la-foot-note">已通过的图片已保留</span>
              <span className="grow" />
              <button className="md-primary" onClick={ui.back}>
                返回检查表
                <ArrowRight size={15} />
              </button>
            </>
          ) : (
            <>
              <button
                className="la-link"
                disabled={ui.busy}
                onClick={() => {
                  ask(true)
                }}
              >
                <Square size={13} />
                停止余项
              </button>
              <span className="grow" />
              {w.stale ? (
                <button className="md-secondary" onClick={ui.back}>
                  返回核对
                </button>
              ) : w.running ? (
                <button className="md-secondary" onClick={refresh} disabled={ui.busy}>
                  <RefreshCw size={15} />
                  刷新进度
                </button>
              ) : current.status === 'review' ? (
                <>
                  <button className="md-secondary" disabled={ui.busy} onClick={() => decide(false)}>
                    <X size={15} />
                    不采用
                  </button>
                  <button className="md-primary" disabled={ui.busy} onClick={() => decide(true)}>
                    <Check size={16} />
                    <span className="la-accept-verb">通过并填入</span>
                    <span className="la-action-name">{current.label}</span>
                  </button>
                </>
              ) : review.length && !chosen.length ? (
                <button className="md-primary" onClick={() => open(review[0].id)}>
                  去选稿 <ChevronRight size={14} />
                </button>
              ) : (
                <button
                  className="md-primary"
                  disabled={!chosen.length || ui.busy}
                  onClick={estimate}
                >
                  <Eye size={15} />
                  {trial ? '核对试稿' : '核对这 ' + chosen.length + ' 张'}
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="la-form">
        {stop && (
          <p className="la-hint warn">
            未采用的候选图和剩余任务将停止。已通过的图片照常保留，已发出的模型调用可能已经计费。
          </p>
        )}
        {w.stale && (
          <p className="la-hint warn">
            店铺或商品资料已变化，请重新核对。保留已通过的内容，先停止余项再建新任务。
          </p>
        )}
        {!!issue && <Loading issue={issue} retry={refresh} />}
        {w.text && (
          <p className="la-command">
            <Sparkles size={16} />
            {w.text}
          </p>
        )}
        <div className="la-stats">
          <span>
            <b>
              {w.passed}/{w.total}
            </b>
            已通过
          </span>
          <span>
            <b>{allReused}</b>可复用
          </span>
          <span>
            <b>{todo.length}</b>需制作
          </span>
          <span>
            <b>{money(plannedCost)}</b>剩余预估
          </span>
        </div>
        {offer ? (
          <div className="la-form la-ticket">
            <div className="la-row between">
              <h3>{trial ? '试稿确认' : '制作确认'}</h3>
              <strong>{money(offer.quote.estimate)}</strong>
            </div>
            <p>
              {modeLabel} · {offer.quote.model || backgrounds[w.background]} · {offer.quote.count}{' '}
              张
            </p>
            {w.lines
              .filter((l) => chosen.includes(l.id))
              .map((l, i) => (
                <div key={l.id} className="la-row la-task">
                  {l.source && <Thumb plan={w.plan} unit={l.unit} value={medium(l.source)} />}
                  <div>
                    <strong>
                      {l.sku} · {l.label}
                    </strong>
                    <p>
                      {paying || w.method === 'ai'
                        ? offer.quote.prompts[i]
                        : l.kind === 'white'
                          ? '纯净白底'
                          : backgrounds[w.background]}
                    </p>
                  </div>
                </div>
              ))}
            {paying ? (
              <>
                <p className="la-hint warn">
                  参考图、商品名称和制作提示会发送至配置的模型服务商。费用按实际用量结算，失败也可能计费。仅本轮勾选的任务会启动。
                </p>
                <label className="la-box">
                  <input
                    type="checkbox"
                    checked={allowed}
                    onChange={(e) => allow(e.target.checked)}
                  />
                  我确认本轮内容和预估费用，同意发送并制作
                </label>
              </>
            ) : (
              <p className="la-hint">
                <ShieldCheck size={14} />
                {w.mode === 'mock'
                  ? '当前为模拟制作，不会调用真实模型'
                  : '只在本机合成，不调用付费模型'}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="la-row between wrap">
              <h3>{trial && todo.length && !review.length ? '先选一张试做' : '任务明细'}</h3>
              {!trial && todo.length > 0 && !locked && (
                <div className="la-row">
                  <button className="la-link" onClick={() => choose(todo.slice(0, 30))}>
                    选待制作
                  </button>
                  {!!w.failed && (
                    <button
                      className="la-link"
                      onClick={() => {
                        const ids = w.lines
                          .filter((l) => l.status === 'failed' || l.status === 'rejected')
                          .slice(0, 30)
                          .map((l) => l.id)
                        choose(ids)
                        if (ids.length) open(ids[0])
                      }}
                    >
                      <RotateCw size={14} />
                      只选失败和退稿
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="la-task-list">
              {w.lines.map((l) => (
                <div key={l.id} className="la-row la-task" data-active={focus === l.id}>
                  {planned(l) && !locked ? (
                    <Pick
                      label={'选择 ' + l.sku + ' ' + l.label}
                      checked={chosen.includes(l.id)}
                      toggle={() => toggle(l.id)}
                    />
                  ) : l.status === 'accepted' ? (
                    <Check size={17} />
                  ) : l.status === 'blocked' ? (
                    <CircleAlert size={17} />
                  ) : (
                    <Images size={17} />
                  )}
                  <button
                    type="button"
                    aria-label={'查看 ' + l.sku + ' ' + l.label}
                    onClick={() => {
                      open(l.id)
                      if (trial && planned(l) && !locked) choose([l.id])
                    }}
                  >
                    {currentPic(l) && <Thumb plan={w.plan} unit={l.unit} value={currentPic(l)!} />}
                    <span>
                      <strong>
                        {l.sku} · {l.label}
                      </strong>
                      <small>
                        {l.name} {l.trial ? ' · 试稿' : ''}
                      </small>
                    </span>
                    <em data-state={l.status}>
                      {l.reuse && l.status === 'review' ? '复用待核对' : phases[l.status]}
                    </em>
                  </button>
                </div>
              ))}
            </div>
            {current.error && <p className="la-hint warn">{current.error}</p>}
            {current.status === 'blocked' && (
              <button
                className="md-secondary"
                onClick={() => ui.guard(() => ui.go({ type: 'card', unit: current.unit }))}
              >
                编辑商品档案
              </button>
            )}
            {photo && <ProofPhoto key={current.id} plan={w.plan} line={current} value={photo} />}
            {current.status === 'review' && (
              <p>
                请核对商品外观、文字和价格。只有确认通过后，这一张才会进入「{ui.plan.scheme.name}
                」。
              </p>
            )}
            {w.method === 'ai' && todo.length > 0 && !locked && (
              <label>
                统一拍摄要求
                <textarea
                  value={note}
                  rows={2}
                  maxLength={180}
                  placeholder={ui.plan.scheme.style || '为空时使用店铺方案风格'}
                  onChange={(e) => write(e.target.value)}
                />
              </label>
            )}
            {w.method === 'local' && (
              <p>使用{backgrounds[w.background]}进行本机排版。白底图固定使用白色背景。</p>
            )}
            {w.method === 'ai' && <p>只有核对并确认本轮费用后才会制作。复用通过稿免费。</p>}
            {w.running > 0 && (
              <p className="la-hint">
                正在处理 {w.running} 张。关掉面板后，可从「补图任务」查看进度。
              </p>
            )}
          </>
        )}
      </div>
    </Drawer>
  )
}
