import { useEffect, useRef, useState, type ComponentProps } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Cloud,
  Languages,
  LoaderCircle,
  ScanText,
  Sparkles,
  X,
} from 'lucide-react'
import { nextId, inProgress } from './desk'
import { StudioError } from './api'
import { errMsg } from './studio'
import {
  campaignApi,
  languages,
  type Brief,
  type Frame,
  type LanguageEdit,
  type Quote,
  type Translation,
} from './campaign'
import { mergeText, phrases, written } from './campaignDraft'
import { LanguageSelect, Message, Popup, Segments } from './CampaignControls'
import { ScanPanel } from './CampaignText'

type Props = ComponentProps<typeof ScanPanel> & { chosen: Frame[] }
type Proposal = { brief: Brief; quote: Quote }

export function CampaignLanguage(props: Props) {
  const { w, update, chosen } = props
  const t = w.translate
  const regions = w.scan.regions
  const rows = phrases(chosen, regions)
  const chosenText = rows.filter((s) => !t.omit.includes(s))
  const fields = new Map(t.values)
  const missing = chosenText.filter((k) => !fields.get(k)?.trim())
  const request = JSON.stringify({ locale: t.locale, texts: missing })
  const count = written(t, rows).length
  const [price, setPrice] = useState<{ key: string; data: Proposal }>()
  const [confirm, ask] = useState<Proposal>()
  const [working, setWorking] = useState(false)
  const [error, fail] = useState('')
  const [hint, tell] = useState('')
  const [problem, advise] = useState('')
  const [queryError, disconnect] = useState('')
  const [attempt, refresh] = useState(0)
  const [recognizing, showScan] = useState(!rows.length || !!regions.length)
  const sending = useRef(false)
  const latest = useRef(t)
  latest.current = t
  const active = !!t.pending || working
  const current = price?.key === request ? price.data : undefined
  const hits = current?.quote.offline.filter(Boolean).length ?? 0
  function edit(change: Partial<LanguageEdit>) {
    const next = { ...latest.current, ...change }
    latest.current = next
    update({ translate: next })
  }
  useEffect(() => {
    if (active) return
    let alive = true
    advise('')
    const brief = JSON.parse(request) as Brief
    if (!brief.texts.length) return
    if (
      brief.texts.length > 240 ||
      brief.texts.some((s) => s.length > 300) ||
      brief.texts.join('').length > 16000
    ) {
      advise('原文较多，请分组选择图片，或手动填写。')
      return
    }
    const timer = setTimeout(() => {
      void campaignApi
        .quote(brief)
        .then((quote) => {
          if (alive) setPrice({ key: request, data: { brief, quote } })
        })
        .catch((e) => {
          if (alive) advise(errMsg(e))
        })
    }, 180)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [request, active, attempt])

  function receive(answer: Translation) {
    if (answer.digest !== latest.current.digest || answer.brief.locale !== latest.current.locale) {
      disconnect('这份结果与当前目标语言或文字不符，已停止套用。')
      return
    }
    if (answer.status === 'succeeded' && answer.translations.length === answer.brief.texts.length) {
      edit({
        pending: '',
        digest: '',
        values: mergeText(latest.current.values, answer.brief.texts, answer.translations),
      })
      tell(
        '收到 ' +
          answer.translations.length +
          ' 条译文，估算 ¥' +
          (answer.cost ?? 0).toFixed(4) +
          '。请逐句核对后再排版。',
      )
    } else {
      edit({ pending: '', digest: '' })
      fail(answer.error || '上次请求可能已计费，未自动重试。')
    }
  }
  useEffect(() => {
    if (!t.pending || working || queryError) return
    let live = true,
      timer = 0
    async function check() {
      try {
        const answer = await campaignApi.result(t.pending)
        if (!live) return
        if (inProgress(answer.status)) timer = window.setTimeout(check, 950)
        else receive(answer)
      } catch (e) {
        if (live) disconnect(errMsg(e) + '。请只查询原任务，以免重复计费。')
      }
    }
    timer = window.setTimeout(check, 500)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [t.pending, working, queryError, attempt])

  async function send() {
    if (!confirm || sending.current || active || current?.quote.digest !== confirm.quote.digest) return
    sending.current = true
    setWorking(true)
    ask(undefined)
    fail('')
    tell('')
    disconnect('')
    const requestId = nextId()
    edit({ pending: requestId, digest: confirm.quote.digest })
    try {
      const result = await campaignApi.translate(requestId, confirm.brief, confirm.quote)
      if (result.digest !== confirm.quote.digest) throw Error('翻译请求编号不匹配，请核对后重试')
      if (result.id !== requestId) edit({ pending: result.id })
    } catch (e) {
      if (
        e instanceof StudioError &&
        (e.code === 'MODEL_UNAVAILABLE' ||
          (e.status && e.status >= 400 && e.status < 500 && e.code !== 'OFFLINE'))
      ) {
        edit({ pending: '', digest: '' })
        fail(errMsg(e))
        return
      }
      // Reading by request ID is the only recovery operation after a lost response.
      disconnect(errMsg(e) + '。请先查原任务，未自动重发。')
    } finally {
      setWorking(false)
      sending.current = false
    }
  }

  return (
    <>
      <fieldset disabled={active} className="cp-lang-fields">
        <LanguageSelect
          value={t.locale}
          set={(locale) => {
            if (locale !== t.locale) {
              edit({ locale, values: [] })
              tell('')
              fail('')
            }
          }}
        />
        <Segments
          label="翻译结果"
          value={t.duplicate ? 'copy' : 'replace'}
          items={
            [
              ['copy', '新增语言版'],
              ['replace', '修改当前版'],
            ] as const
          }
          set={(key) => edit({ duplicate: key === 'copy' })}
        />
        <button className="cp-disclose" aria-expanded={recognizing} onClick={() => showScan((x) => !x)}>
          <ScanText size={15} /> 从当前图识字 {regions.length ? '· ' + regions.length + ' 行' : ''}
          <ChevronDown size={14} />
        </button>
        {recognizing && <ScanPanel {...props} translate />}
        {regions.length > 0 && (
          <div className="cp-local-note">
            <span>识字框仅用于当前图，补色和文字请对比核查。</span>
            <button onClick={() => update({ scan: { ...w.scan, regions: [] } })}>
              <X size={13} />
              移除识字框
            </button>
          </div>
        )}
        {!rows.length && <p>图中没有可编辑文字。先识别并勾选要翻译的文字，或到「改字」框选原文。</p>}
        {!!rows.length && (
          <section className="cp-block">
            <div className="cp-row">
              <h4>翻译文案</h4>
              <small>
                {count} / {chosenText.length} 条有改动
              </small>
            </div>
            <div className="cp-row">
              <button
                className="cp-lingo"
                disabled={!hits}
                onClick={() => {
                  if (!current) return
                  edit({ values: mergeText(t.values, current.brief.texts, current.quote.offline) })
                  showScan(false)
                  tell('已用本机词表填入 ' + hits + ' 条，未匹配的可手动补充。')
                }}
              >
                <Languages size={14} />
                本机词表{hits ? ' · ' + hits : ''}
              </button>
              <button
                className="cp-lingo cp-ai"
                disabled={!current?.quote.available}
                onClick={() => ask(current)}
              >
                <Sparkles size={14} />
                AI 翻译{current?.quote.available ? ' · ' + missing.length : ''}
              </button>
            </div>
            {problem ? (
              <p>{problem}</p>
            ) : missing.length > 0 ? (
              <p>
                {current?.quote.available
                  ? '仅翻译勾选且未填写的文字。发送前会再次确认。'
                  : current?.quote.reason || '正在本机核对可用词条…'}
              </p>
            ) : (
              <p>留空的行保留原文。价格和品牌层不自动翻译。</p>
            )}
          </section>
        )}
      </fieldset>
      {active && !queryError && (
        <div className="cp-live">
          <LoaderCircle className="spin" size={14} />
          等待译文 · 关闭窗口可稍后查询
        </div>
      )}
      {queryError && (
        <>
          <Message>{queryError}</Message>
          <div className="cp-row">
            <button
              className="md-soft"
              onClick={() => {
                disconnect('')
                refresh((v) => v + 1)
              }}
            >
              重新查询
            </button>
            <button
              className="cp-subtle"
              onClick={() => {
                edit({ pending: '', digest: '' })
                disconnect('')
                fail('已停止查询。上次翻译可能已计费，不会自动重试。')
              }}
            >
              停止查询
            </button>
          </div>
        </>
      )}
      {error && <Message close={() => fail('')}>{error}</Message>}
      {hint && (
        <Message ok close={() => tell('')}>
          {hint}
        </Message>
      )}
      {rows.length > 0 && (
        <fieldset className="cp-language-list" disabled={active}>
          <div className="cp-row">
            <small>{chosenText.length} 条已选 · 相同文案已合并</small>
            <button
              className="cp-link"
              onClick={() => edit({ omit: chosenText.length === rows.length ? [...rows] : [] })}
            >
              {chosenText.length === rows.length ? '取消全选' : '全选'}
            </button>
          </div>
          {rows.map((src, i) => {
            const included = !t.omit.includes(src)
            return (
              <div key={src} className={'cp-line-pair' + (!included ? ' cp-muted' : '')}>
                <label>
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() =>
                      edit({ omit: included ? [...t.omit, src] : t.omit.filter((v) => v !== src) })
                    }
                  />
                  <span>{src}</span>
                </label>
                {included && (
                  <textarea
                    aria-label={'第 ' + (i + 1) + ' 条译文'}
                    maxLength={300}
                    rows={src.length > 36 ? 3 : 1}
                    placeholder={'填写' + languages[t.locale] + '译文'}
                    value={fields.get(src) ?? ''}
                    onChange={(e) => {
                      fields.set(src, e.target.value)
                      edit({ values: [...fields] })
                    }}
                  />
                )}
              </div>
            )
          })}
          <p>未勾选或未填写的内容将保留原文。请核对商标、型号和规格。</p>
        </fieldset>
      )}
      {confirm && (
        <Popup
          title="发送文字到 DeepSeek"
          close={() => ask(undefined)}
          footer={
            <>
              <button className="md-secondary" onClick={() => ask(undefined)}>
                取消
              </button>
              <button
                className="md-primary"
                disabled={!current || current.quote.digest !== confirm.quote.digest}
                onClick={() => void send()}
              >
                <Cloud size={15} />
                确认发送并翻译
              </button>
            </>
          }
        >
          <div className="cp-line">
            <Languages size={18} />
            {confirm.brief.texts.length} 条短文案 <ArrowRight size={15} />
            {languages[confirm.brief.locale]}
          </div>
          <div className="cp-confirm-lines">
            {confirm.brief.texts.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </div>
          <p>
            接收方为 DeepSeek，使用 {confirm.quote.model}
            。仅发送上面列出的文字、目标语言与固定翻译指令，不发送图片或其他商品资料。
          </p>
          <strong>费用估算 ¥{confirm.quote.estimate.toFixed(4)}</strong>
          <p>实际以服务商账单为准。翻译失败不会自动重试。</p>
          <div className="cp-line">
            <Check size={14} />
            取得译文后由你核对，再决定是否应用。
          </div>
        </Popup>
      )}
    </>
  )
}
