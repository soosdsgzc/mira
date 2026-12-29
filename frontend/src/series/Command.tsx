import { useEffect, useState } from 'react'
import { ArrowUp, LoaderCircle, Sparkles, WandSparkles } from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { money, type Ui } from '../launch/model'
import { nextId } from '../desk'
import { errMsg } from '../studio'
import { series, type Quote, type Suggestion } from './api'
import { Modal, ErrorLine, sections } from './shared'
import { matching } from './model'

const example = '用第二版暖白背景，保留主图，只补场景图和详情首屏'
type Advice = Awaited<ReturnType<typeof series.advice>>
type Props = { ui: Ui; apply: (s: Suggestion, text: string) => void; disabled?: boolean }

function readId(store: string) {
  try {
    const id = localStorage.getItem(store)
    return id && /^[a-f0-9]{32}$/.test(id) ? id : ''
  } catch {
    return ''
  }
}
function paidKey(plan: string) {
  return 'mira.series.intent.1.' + plan
}

export function Command({ ui, apply, disabled }: Props) {
  const store = paidKey(ui.plan.id)
  const [draft, write] = useState('')
  const [show, toggle] = useState(false)
  const [ticket, track] = useState(() => readId(store))
  const [res, receive] = useState<Advice>()
  const [broken, fail] = useState('')
  const [turn, refresh] = useState(0)
  const text = draft.trim()
  const quote = useRead(text, () => series.quote(text), 245)
  const q = quote.data
  const answer = res?.status === 'succeeded' ? res.suggestion : null
  const active = !!ticket && (!res || ['queued', 'running'].includes(res.status))
  const suggestion = answer || q?.local
  const command = answer ? res!.text : text
  useEffect(() => {
    if (!active) return
    let live = true,
      timeout = 0
    const poll = async () => {
      try {
        const r = await series.advice(ticket)
        if (!live) return
        receive(r)
        write(r.text)
        fail('')
        if (['queued', 'running'].includes(r.status)) timeout = window.setTimeout(poll, 900)
      } catch (e) {
        if (live) fail(errMsg(e))
      }
    }
    timeout = window.setTimeout(poll, 600)
    return () => {
      live = false
      window.clearTimeout(timeout)
    }
  }, [ticket, turn, active])
  const forget = () => {
    try {
      if (readId(store) === ticket) localStorage.removeItem(store)
    } catch {
      /* keep the result in memory only */
    }
    receive(undefined)
    fail('')
    track('')
  }
  const send = (offer: Quote) =>
    void ui.act(async () => {
      if (ticket || offer !== q || !offer.available) return
      const id = nextId()
      if (readId(store)) throw Error('还有一条已提交的解析，请重新打开查看')
      try {
        localStorage.setItem(store, id)
      } catch {
        throw Error('无法在本机保存任务编号，请用本机解析')
      }
      track(id)
      try {
        receive(await series.parse(text, offer, id))
      } catch {
        fail('未收到提交结果，请只查询本次记录，避免重复付费。')
      }
    })
  const use = () => {
    if (!suggestion || active) return
    apply(suggestion, command)
    forget()
    toggle(false)
  }
  const mapped = suggestion ? matching(ui.plan, suggestion) : []
  const labels = sections(ui.plan).filter((x) => mapped.includes(x.key))
  return (
    <>
      <div className="sr-command">
        <Sparkles size={18} strokeWidth={1.8} />
        <input
          aria-label="系列制作指令"
          placeholder={example}
          value={draft}
          maxLength={400}
          disabled={!!ticket}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !disabled && text) toggle(true)
          }}
        />
        {!text && !ticket && (
          <button className="sr-example-btn" onClick={() => write(example)}>
            填入示例
          </button>
        )}
        <button
          className="sr-send"
          title={ticket ? '查看指令结果' : '预览指令 · 本机免费'}
          aria-label={ticket ? '查看指令结果' : '预览指令'}
          onClick={() => toggle(true)}
          disabled={ui.busy || disabled || (!text && !ticket)}
        >
          {active ? (
            <LoaderCircle size={17} className="spin" />
          ) : ticket ? (
            <WandSparkles size={17} />
          ) : (
            <ArrowUp size={17} />
          )}
        </button>
      </div>
      {show && (
        <Modal
          title="预览指令"
          close={() => toggle(false)}
          blocked={ui.busy}
          footer={
            <>
              {ticket ? (
                <button
                  className="md-secondary"
                  disabled={ui.busy || (active && !broken)}
                  onClick={forget}
                >
                  结束查看
                </button>
              ) : (
                <button className="md-secondary" onClick={() => toggle(false)}>
                  返回修改
                </button>
              )}
              <button
                className="md-primary"
                disabled={
                  disabled || ui.busy || !suggestion || active || (!mapped.length && !suggestion.sample)
                }
                onClick={use}
              >
                应用到试样
              </button>
            </>
          }
        >
          <p className="sr-callout">{command || '正在找回指令…'}</p>
          <ErrorLine
            message={ui.error || broken || res?.error || quote.issue}
            retry={
              broken
                ? () => {
                    fail('')
                    refresh((v) => v + 1)
                  }
                : quote.issue
                  ? quote.retry
                  : undefined
            }
          />
          {active && !broken ? (
            <p>正在查询已提交的任务，不会重复发送。</p>
          ) : suggestion && !active ? (
            <div className="sr-advice">
              <strong>
                {answer ? 'DeepSeek 建议' : '本机解析'} ·{' '}
                {suggestion.sample ? '第 ' + suggestion.sample + ' 版' : '沿用当前构图'}
              </strong>
              <div className="sr-tags">
                {labels.map((a) => (
                  <span key={a.key}>{a.label}</span>
                ))}
              </div>
              <p>
                {mapped.length
                  ? '仅选中以上项目。已有稿件继续保留。'
                  : '没有匹配到当前方案的图位，制作范围保持不变。'}
                本次只调整试样和勾选项。
              </p>
              {answer && res?.cost != null && <small>本次解析 {money(res.cost)}</small>}
            </div>
          ) : (
            !broken && !quote.issue && <p>正在本机解析…</p>
          )}
          {!!q?.available && !ticket && (
            <details className="sr-paid">
              <summary>用 DeepSeek 辅助解析 · 预计 {money(q.estimate)}</summary>
              <p>
                将上方指令和固定解析提示发送至 DeepSeek（{q.model}
                ）。请先移除敏感信息。不会附带图片、档案或价格表，不调用生图服务。请求可能计费，失败不自动重发。
              </p>
              <button className="md-secondary" disabled={ui.busy} onClick={() => send(q)}>
                确认发送一次 · 预计 {money(q.estimate)}
              </button>
            </details>
          )}
          {!q?.available && !ticket && <small>{q?.reason}</small>}
        </Modal>
      )}
    </>
  )
}
