import { useEffect, useRef, useState } from 'react'
import {
  Gift,
  ChevronRight,
  Layers3,
  Plus,
  Check,
  ArrowLeft,
  RefreshCw,
  ArrowUp,
  CalendarDays,
  AlertTriangle,
} from 'lucide-react'
import { StudioError } from '../api'
import { type DeskProps } from '../DeskWindows'
import { nextId, stage, localTime } from '../desk'
import { type Run, Modal, ReadMoney, ProductPicker, Pic } from './Parts'
import {
  events,
  initialPage,
  formats,
  layouts,
  scenes,
  slots,
  setup,
  amount,
  example,
  phases,
  type Option,
  type Quote,
  type State,
  type Suggestion,
  type Product,
  type Summary,
  type Design,
} from './api'

export function Settings({ d, change }: { d: Design; change: (d: Design) => void }) {
  const alter = (fn: (m: Design) => void) => {
    const n = structuredClone(d)
    fn(n)
    change(n)
  }
  const needed = Math.max(0, 2 - d.products.length)
  return (
    <div className="plan">
      <div className="cols">
        <label>
          活动名称
          <input
            className="field"
            maxLength={46}
            value={d.name}
            onChange={(e) => alter((n) => (n.name = e.target.value))}
          />
        </label>
        <label>
          结束日期
          <input
            className="field"
            type="date"
            value={d.ends}
            onChange={(e) => alter((n) => (n.ends = e.target.value))}
          />
        </label>
      </div>
      <div className="cols">
        {d.phases.map((p, i) => (
          <div className="phase" key={i}>
            <h3>
              <CalendarDays />
              {phases[i]}
            </h3>
            <label>
              开始日期
              <input
                className="field"
                type="date"
                value={p.starts}
                onChange={(e) => alter((n) => (n.phases[i].starts = e.target.value))}
              />
            </label>
            <label>
              组合标题
              <input
                className="field"
                value={p.title}
                maxLength={40}
                onChange={(e) => alter((n) => (n.phases[i].title = e.target.value))}
              />
            </label>
            <input
              className="field"
              aria-label={phases[i] + '补充文案'}
              placeholder="底部文案（选填）"
              value={p.caption}
              maxLength={40}
              onChange={(e) => alter((n) => (n.phases[i].caption = e.target.value))}
            />
            <div className="flags">
              <label>
                <input
                  type="checkbox"
                  checked={p.show}
                  onChange={(e) => alter((n) => (n.phases[i].show = e.target.checked))}
                />
                组合价
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={p.singles}
                  onChange={(e) => alter((n) => (n.phases[i].singles = e.target.checked))}
                />
                单品价
              </label>
            </div>
            {p.show && (
              <label>
                组合价（元）
                <ReadMoney value={p.price} set={(v) => alter((n) => (n.phases[i].price = v))} />
              </label>
            )}
          </div>
        ))}
      </div>
      <div className="strip">
        {formats.map((v, i) => (
          <button
            key={v}
            className="button"
            aria-pressed={d.formats.includes(i)}
            disabled={d.formats.length === 1 && d.formats.includes(i)}
            onClick={() =>
              alter(
                (n) =>
                  (n.formats = n.formats.includes(i)
                    ? n.formats.filter((r) => r !== i)
                    : [...n.formats, i].sort()),
              )
            }
          >
            {d.formats.includes(i) && <Check />}
            {v}
          </button>
        ))}
        <small>{needed ? `还需添加 ${needed} 款才可试排` : `${slots(d).length} 张 · 预热和开售`}</small>
      </div>
      <p>未填日期不印在图中。组合价独立填写，不会更改商品库或单品价。赠品不标单品价。</p>
    </div>
  )
}
export function Members({
  d,
  change,
  pick,
  remove,
}: {
  d: Design
  change: (d: Design) => void
  pick: (i: number) => void
  remove?: (i: number) => void
}) {
  function patch(i: number, a: Partial<Product>) {
    const n = structuredClone(d)
    if (a.role === '主推')
      n.products.forEach((m) => {
        if (m.role === '主推') m.role = '搭配'
      })
    Object.assign(n.products[i], a)
    change(n)
  }
  return (
    <div className="members">
      {d.products.map((m, i) => (
        <div className="member" key={m.image + i}>
          <Pic hash={m.image} />
          <div>
            <small>{m.sku}</small>
            <input
              className="field"
              aria-label={m.sku + '展示名'}
              maxLength={50}
              value={m.name}
              onChange={(e) => patch(i, { name: e.target.value })}
            />
            <input
              className="field"
              aria-label={m.sku + '副标题'}
              maxLength={60}
              placeholder="单品副标题"
              value={m.sub}
              onChange={(e) => patch(i, { sub: e.target.value })}
            />
          </div>
          <div>
            <select
              aria-label={m.sku + '角色'}
              className="field"
              value={m.role}
              onChange={(e) => patch(i, { role: e.target.value })}
            >
              {['主推', '搭配', '赠品'].map((v) => (
                <option disabled={m.role === '主推' && v !== '主推'} key={v}>
                  {v}
                </option>
              ))}
            </select>
            {m.role !== '赠品' && (
              <ReadMoney value={m.price} placeholder="单品价 ¥" set={(v) => patch(i, { price: v })} />
            )}
          </div>
          <div>
            <button className="quiet" onClick={() => pick(i)}>
              换商品
            </button>
            {remove && (
              <button className="quiet" onClick={() => remove(i)}>
                移除
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
export function validate(d: Design) {
  if (!d.name.trim() || d.products.some((p) => !p.name.trim()) || d.phases.some((p) => !p.title.trim()))
    throw Error('请填写活动名称、商品名和两个档期的组合标题')
  if (d.products.length < 2 || d.products.length > 3) throw Error('请选择 2 至 3 款商品。')
  const dates = [...d.phases.map((p) => p.starts), d.ends].filter(Boolean)
  if (dates.join() !== dates.sort().join()) throw Error('请按预热、开售、结束的先后顺序填写日期')
}
const BRIEF_SPLIT = /[，,。．；;！!？?、\n]|(?<=元|价|格)(?=预热|开售)/
const BRIEF_PRICE =
  /(?:组合|礼盒|套装)(?:图上|图)?(?:价格|价|标价|卖|售价|标)(?:为|是|标|定为)?\s*[:：]?\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*元?$/
const BRIEF_DAY = /^(预热|开售|结束)(?:期|日期)?\s*[:：]?\s*(\d{4}-\d{2}-\d{2})$/
const BRIEF_HIDDEN = /不标价|不显示价格|隐藏价格|不标组合价/
const BRIEF_SKIP = /不|别|折|减|降|万|千|赠|单品|%/
const briefClauses = (text: string) =>
  text
    .split(BRIEF_SPLIT)
    .map((s) => s.trim())
    .filter(Boolean)
const moneyText = (cents: number) => {
  const value = cents / 100
  return Number.isInteger(value) ? String(value) : String(+value.toFixed(2))
}
function priceClauseStats(clause: string) {
  const stripped = clause
    .replace(/\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}/g, ' ')
    .replace(/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日?/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*[:：xX×]\s*\d+(?:\.\d+)?/g, ' ')
    .replace(
      /\d+(?:\.\d+)?\s*(?:款|件|张|个|套|列|行|种|天|日|月|年|cm|mm|ml|g|kg|px|%)/gi,
      ' ',
    )
  const amounts = stripped.match(/\d+(?:\.\d+)?/g) || []
  const currency = /[¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:元(?![旦月])|块|块钱)/.test(stripped)
  const priceWord = /价|售价|定价|标价|卖|金额|预算|优惠|满减|券/.test(clause)
  const negated =
    /^(?:不|别|不要|无需|取消|隐藏|跳过)|(?:不|别|无需|取消|隐藏|跳过)(?:再)?(?:写|用|标|显示|设置|填|采用|展示|标价|价格|金额)/.test(
      clause,
    )
  return { amounts, intent: (currency || (amounts.length > 0 && priceWord)) && !negated, negated }
}
type BriefToken = {
  clause: string
  phase: 0 | 1
  hidden: boolean
  skipped: boolean
  price?: number
  intent: boolean
  negated: boolean
  amounts: string[]
  day?: string
}
function analyzeBrief(text: string) {
  const tokens: BriefToken[] = []
  const prices: number[][] = [[], []]
  const hidden = [false, false]
  let phase: 0 | 1 = 1
  for (const clause of briefClauses(text)) {
    if (clause.startsWith('预热')) phase = 0
    if (clause.startsWith('开售')) phase = 1
    const isHidden = BRIEF_HIDDEN.test(clause)
    if (isHidden) hidden[phase] = true
    const skipped = BRIEF_SKIP.test(clause)
    const m = clause.match(BRIEF_PRICE)
    let price: number | undefined
    if (!skipped && m && amount(m[1]) && clause.match(/\d+(?:\.\d+)?/g)?.length === 1)
      price = amount(m[1])!
    if (price !== undefined) prices[phase].push(price)
    const dayMatch = clause.match(BRIEF_DAY)
    const stats = priceClauseStats(clause)
    tokens.push({
      clause,
      phase,
      hidden: isHidden,
      skipped,
      price,
      intent: stats.intent,
      negated: stats.negated,
      amounts: stats.amounts,
      day:
        dayMatch &&
        Number.isFinite(Date.parse(dayMatch[2])) &&
        new Date(dayMatch[2]).toISOString().startsWith(dayMatch[2])
          ? dayMatch[1]
          : undefined,
    })
  }
  return { tokens, prices, hidden }
}
export function applyBrief(d: Design, text: string, style: Suggestion) {
  const n = structuredClone(d)
  for (const k of slots(n)) n.pages[k] = { ...initialPage(), layout: style.layout, scene: style.scene }
  const { tokens, prices, hidden } = analyzeBrief(text)
  for (const token of tokens) {
    if (!token.day) continue
    const day = token.clause.match(BRIEF_DAY)!
    if (token.day === '结束') n.ends = day[2]
    else n.phases[token.phase].starts = day[2]
  }
  n.phases.forEach((g, i) => {
    if (hidden[i]) g.show = false
    else if (prices[i].length === 1) {
      g.price = prices[i][0]
      g.show = true
    }
  })
  return n
}
// 未采用的金额/标价提示。只描述“没有自动写入”，已有设置必须说明保留并请复查。
export function briefPriceNotice(before: Design, _after: Design, text: string) {
  const { tokens, prices, hidden } = analyzeBrief(text)
  const notices: string[] = []
  for (const phase of [0, 1] as const) {
    const adopted = !hidden[phase] && prices[phase].length === 1 ? prices[phase][0] : undefined
    const unadopted = tokens.filter((token) => {
      if (token.phase !== phase) return false
      if (token.price !== undefined)
        return !(adopted !== undefined && token.price === adopted && prices[phase].length === 1)
      return token.intent && !token.negated
    })
    if (!unadopted.length) continue
    const label = phase === 0 ? '预热' : '开售'
    const amounts: string[] = []
    for (const token of unadopted) {
      const values =
        token.amounts.length > 0
          ? token.amounts
          : token.price !== undefined
            ? [moneyText(token.price)]
            : []
      for (const value of values) if (!amounts.includes(value)) amounts.push(value)
    }
    const oldPrice = before.phases[phase].price
    const preserve =
      adopted === undefined && oldPrice !== null && oldPrice !== undefined
        ? '已保留原有' +
          label +
          '组合价 ¥' +
          moneyText(oldPrice) +
          '，本次未自动改写，请复查这是否就是你想要的金额。'
        : ''
    const noWrite = '本次未自动写入' + label + '组合价，也未自动改写，请在档期与尺寸中核对并复查。'
    const appliedNote =
      adopted !== undefined
        ? '已按明确的组合价自动填入 ¥' + moneyText(adopted) + '，其他金额未自动采用，请复查是否冲突。'
        : ''
    const explicitConflict =
      prices[phase].length > 1 ||
      amounts.length > 1 ||
      (adopted !== undefined && unadopted.length > 0)
    const hiddenConflict =
      hidden[phase] &&
      unadopted.some(
        (token) =>
          token.price !== undefined ||
          /标价|价格|元|¥|￥|金额|价/.test(token.clause),
      )
    const single = unadopted.some((token) => /单品/.test(token.clause))
    const combo = unadopted.some((token) => /(?:组合|礼盒|套装)/.test(token.clause))
    let reason = ''
    if (explicitConflict) {
      const list = amounts.length
        ? '（' + amounts.map((value) => value + ' 元').join('、') + '）'
        : ''
      reason =
        label +
        '标价有冲突：出现多个金额' +
        list +
        '，无法自动判断采用哪一个。' +
        (appliedNote || preserve || noWrite)
    } else if (hiddenConflict) {
      const amt = amounts.length ? ' ' + amounts[0] + ' 元' : ''
      reason =
        label +
        '标价有冲突：同时写了“不标价”和金额' +
        amt +
        '。' +
        (preserve || noWrite)
    } else if (single) {
      const amt = amounts.length ? ' ' + amounts[0] + ' 元' : ''
      reason =
        label +
        '单品价' +
        amt +
        '不会自动填入组合价。' +
        (preserve || noWrite)
    } else if (combo && amounts.length) {
      reason =
        label +
        '组合价 ' +
        amounts[0] +
        ' 元没有自动采用。' +
        (preserve || noWrite)
    } else {
      reason =
        label +
        '金额没说明是组合价还是单品价，' +
        (preserve || '本次未自动写入任何价格，请在档期与尺寸中核对。')
      if (amounts[0]) reason += '可写「' + label + '组合价 ' + amounts[0] + ' 元」。'
      else if (!preserve) reason += '可写「' + label + '组合价 299 元」。'
    }
    notices.push(reason)
  }
  return notices.join(' ')
}
const TICKET_KEY = 'mira-event-order'

function readTicket() {
  try {
    return localStorage.getItem(TICKET_KEY) || ''
  } catch {
    return ''
  }
}

function writeTicket(id: string) {
  try {
    if (id) localStorage.setItem(TICKET_KEY, id)
    else localStorage.removeItem(TICKET_KEY)
  } catch {
    /* accessible for this session */
  }
}

export function Start({
  win,
  close,
  run,
  open,
  create,
  options,
  recent,
  reload,
}: {
  win: DeskProps['win']
  close: () => void
  run: Run
  open: (s: State) => Promise<void>
  create: (d: Design) => Promise<void>
  options: Option[]
  recent: Summary[]
  reload: () => Promise<void>
}) {
  const [text, type] = useState(win.seed?.prompt || ''),
    [d, set] = useState(() => setup([])),
    [edit, show] = useState(!!win.eventUnits?.length || !!text || !!win.seed?.files.length),
    [picker, pick] = useState(-1),
    [quote, ask] = useState<Quote>(),
    [suggestion, suggest] = useState<Suggestion>(),
    [tip, tell] = useState(''),
    [filter, search] = useState(''),
    [seedOriginal, setSeedOriginal] = useState(''),
    [pendingLeave, setPendingLeave] = useState<{ action: () => void } | null>(null),
    [priceNotice, setPriceNotice] = useState(''),
    [busy, setBusy] = useState(false)
  const baseline = useRef({ d, text })
  const returnFocus = useRef<HTMLElement | null>(null)
  const busyRef = useRef(false)
  const dirty = text !== baseline.current.text || JSON.stringify(d) !== JSON.stringify(baseline.current.d)
  const hasSeed = !!seedOriginal && d.products.some((m) => m.original === seedOriginal)
  const runLocked: Run = (fn, label) => {
    if (busyRef.current) return
    run(async () => {
      busyRef.current = true
      setBusy(true)
      try {
        await fn()
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    }, label)
  }
  function requestLeave(action: () => void, source?: HTMLElement | null) {
    if (busyRef.current) return
    if (!dirty) {
      action()
      return
    }
    const active = document.activeElement
    returnFocus.current =
      source ||
      (active instanceof HTMLElement && active !== document.body ? active : null)
    setPendingLeave({ action })
  }
  function cancelLeave() {
    setPendingLeave(null)
  }
  function confirmLeave() {
    const pending = pendingLeave
    returnFocus.current = null
    setPendingLeave(null)
    pending?.action()
  }
  useEffect(() => {
    if (pendingLeave !== null) return
    const target = returnFocus.current
    returnFocus.current = null
    if (target && target.isConnected) target.focus()
  }, [pendingLeave])
  const [onlineId, remember] = useState(readTicket)
  const units = win.eventUnits ?? []
  const allowed = units.length ? options.filter((o) => units.includes(o.unit)) : options
  const update = (n: Design, notice = '') => {
    set(n)
    show(true)
    setPriceNotice(notice)
  }
  function add(p: Product) {
    const ps = d.products.slice()
    ps[picker] = { ...p, role: ps[picker]?.role ?? (picker ? '搭配' : '主推') }
    update({ ...d, products: ps })
    pick(-1)
  }
  const inspect = (v: Suggestion) => {
    const next = applyBrief(d, text, v)
    suggest(v)
    ask(undefined)
    update(next, briefPriceNotice(d, next, text))
  }
  function online(id?: string) {
    runLocked(async () => {
      const requested = id || ''
      let ticket = requested || onlineId || readTicket()
      let record: Awaited<ReturnType<typeof events.result>> | undefined
      if (requested) {
        record = await events.result(requested)
      } else if (ticket) {
        try {
          record = await events.result(ticket)
        } catch (caught) {
          // Only an explicit not-found proves the earlier submission never
          // created a record; network errors stay query-only and never resend.
          if (!(caught instanceof StudioError) || caught.status !== 404) throw caught
          record = undefined
        }
        if (record) {
          const active = ['queued', 'running'].includes(record.status)
          if (record.text && record.text !== text) {
            if (active) {
              throw Error('上一次在线解析仍在处理中，请先点击“查询上次解析”查看结果，避免重复提交')
            }
            remember('')
            writeTicket('')
            ticket = ''
            record = undefined
          }
        }
        if (!record && ticket) {
          // Server has no record for this ticket: retry with the same request id
          // so a lost response cannot turn into a second charged submission.
          remember(ticket)
          writeTicket(ticket)
          record = await events.submit(text, quote!, ticket)
        }
      }
      if (!record) {
        const fresh = nextId()
        remember(fresh)
        writeTicket(fresh)
        record = await events.submit(text, quote!, fresh)
      }
      remember(record.id)
      writeTicket(record.id)
      for (let i = 0; i < 70 && ['queued', 'running'].includes(record.status); i++) {
        await new Promise((ok) => setTimeout(ok, 1200))
        record = await events.result(record.id)
      }
      if (!record.suggestion) {
        if (!['queued', 'running'].includes(record.status)) {
          remember('')
          writeTicket('')
        }
        throw Error(record.error || '结果暂未返回。可稍后查询，不会自动重复计费。')
      }
      type(record.text)
      suggest(record.suggestion)
      const next = applyBrief(d, record.text, record.suggestion)
      update(next, briefPriceNotice(d, next, record.text))
      ask(undefined)
      remember('')
      writeTicket('')
    }, '等待文字建议')
  }
  useEffect(() => {
    if (!units.length || !options.length) return
    tell(
      units.length > 3
        ? '已选超过三款。请在已选范围中明确挑出 2 至 3 款。'
        : '请从已选货号中确认活动照片，原稿不变。',
    )
  }, [options, units.length])
  async function importChosen() {
    const ps: Product[] = []
    for (const id of units) {
      const o = allowed.find((o) => o.unit === id)
      if (!o) throw Error('部分商品没有明确货号，请按 SKU 重新选择')
      const original = o.photos[0] || (o.shots ? (await events.source(o, 0)).image : '')
      if (!original) throw Error(o.name + ' 缺少图片，请点添加商品并选择本机图片')
      ps.push({
        name: o.name,
        sku: o.sku,
        unit: o.unit,
        original,
        stamp: o.stamp,
        sub: '',
        role: ps.length ? '搭配' : '主推',
        image: (await events.cut(original)).image,
        price: null,
      })
    }
    update({ ...d, products: ps })
  }
  return (
    <div className="landing">
      <div className="evTop">
        <button
          onClick={(e) => requestLeave(close, e.currentTarget)}
          className="project"
          disabled={busy}
        >
          <ArrowLeft />
          返回
        </button>
        <img alt="" className="mark" src="/mark.svg" />
        <b>映造 mira</b>
        <i className="rule" />
        活动创作台
        <button className="quiet" onClick={() => runLocked(reload)} disabled={busy}>
          <RefreshCw />
          刷新记录
        </button>
      </div>
      <div className="homeBody">
        <div className="intro">
          <div>
            <p className="eyebrow">MIRA　 /　 活动创作</p>
            <h1>{edit ? '核对活动清单' : '把一组商品，做成一整场活动'}</h1>
            <p>选好组合和档期，先看一张，再做整套。</p>
          </div>
          {!units.length && (
            <button
              className="winter"
              disabled={busy}
              onClick={(e) =>
                requestLeave(
                  () =>
                    runLocked(
                      async () => create(await example()),
                      '准备三款香氛与 32 个画幅',
                    ),
                  e.currentTarget,
                )
              }
            >
              <div>
                <small>试用 · 冬日赠香</small>
                <b>
                  用三款香氛体验 <ChevronRight />
                </b>
              </div>
              <div className="bottles">
                {[2, 1, 3].map((i) => (
                  <img key={i} alt="" src={'/atelier/' + i + '.png'} />
                ))}
              </div>
            </button>
          )}
        </div>
        <section className="askPanel">
          <textarea
            value={text}
            maxLength={400}
            onChange={(e) => {
              type(e.target.value)
              suggest(undefined)
              setPriceNotice('')
            }}
            placeholder="比如，做一套暖白礼盒海报，预热不标价，开售礼盒价 299 元，三件并排陈列。"
            aria-label="活动需求"
          />
          <div className="between">
            <div className="strip">
              <button
                className="button soft"
                onClick={() => {
                  show(true)
                  pick(d.products.length)
                }}
                disabled={d.products.length >= 3}
              >
                <Plus />
                添加商品
              </button>
              {onlineId && (
                <button className="quiet" onClick={() => online(onlineId)}>
                  查询上次解析
                </button>
              )}
              {text.trim() && (
                <button
                  className="quiet"
                  onClick={() => runLocked(async () => ask(await events.quote(text)))}
                >
                  在线建议
                </button>
              )}
            </div>
            <button
              className="button primary"
              onClick={() =>
                runLocked(async () => {
                  if (text.trim()) inspect((await events.quote(text)).local)
                  else {
                    setPriceNotice('')
                    show(true)
                  }
                })
              }
            >
              本机预览清单
              <ArrowUp />
            </button>
          </div>
        </section>
        {edit && (
          <div className="builder">
            {priceNotice && (
              <div className="price-intent-note" role="alert">
                <AlertTriangle size={17} />
                <div>
                  <b>有金额或标价没有自动写入</b>
                  <p>{priceNotice}</p>
                </div>
              </div>
            )}
            <section className="box">
              <h2>
                参与商品　<small>{d.products.length} / 3</small>
              </h2>
              {tip && <p>{tip}</p>}
              {!!units.length && units.length <= 3 && !d.products.length && (
                <button
                  className="button soft"
                  onClick={() => runLocked(importChosen, '载入所选商品')}
                  disabled={busy}
                >
                  带入已选 {units.length} 款
                </button>
              )}
              {!!win.seed?.files[0] &&
                (hasSeed ? (
                  <button className="button soft" disabled>
                    <Check />
                    已加入
                  </button>
                ) : d.products.length < 3 ? (
                  <button
                    className="button soft"
                    disabled={busy}
                    onClick={() =>
                      runLocked(async () => {
                        const f = win.seed!.files[0],
                          original = (await stage(f)).key
                        setSeedOriginal(original)
                        if (d.products.some((m) => m.original === original))
                          throw Error('该图已添加')
                        update({
                          ...d,
                          products: [
                            ...d.products,
                            {
                              sku: 'HOME-' + original.slice(0, 6),
                              name: f.name.split('.')[0].slice(0, 35) || '首页商品',
                              role: d.products.length ? '搭配' : '主推',
                              image: (await events.cut(original)).image,
                              original,
                              price: null,
                              stamp: '',
                              unit: null,
                              sub: '',
                            },
                          ],
                        })
                      })
                    }
                  >
                    加入首页图片
                  </button>
                ) : null)}
              <Members
                d={d}
                change={update}
                pick={pick}
                remove={(i) => {
                  const products = d.products.filter((_, j) => i !== j)
                  if (products.length && !products.some((p) => p.role === '主推'))
                    products[0] = { ...products[0], role: '主推' }
                  update({ ...d, products })
                }}
              />
              {d.products.length < 3 && (
                <button className="addProduct" onClick={() => pick(d.products.length)}>
                  <Plus />
                  从商品中心或本机选择{d.products.length < 2 ? ' · 至少两款' : ''}
                </button>
              )}
              <div className="idea">
                <Layers3 />
                {suggestion
                  ? layouts[suggestion.layout] +
                    ' · ' +
                    scenes[suggestion.scene] +
                    ' · 已识别 ' +
                    ([suggestion.teaser ? '预热' : '', suggestion.sale ? '开售' : '']
                      .filter(Boolean)
                      .join('和') || '未指定档期')
                  : '主次错落 · 暖白石台'}
                <p>
                  {d.products.length < 2
                    ? `再添加 ${2 - d.products.length} 款商品后，可试排两期、四种画幅并进入画布调图。`
                    : '默认两期、四种画幅。未明确的价格与日期待填。点击保存进入画布，可对比构图并单独调图。'}
                </p>
              </div>
            </section>
            <section className="box">
              <h2>档期与尺寸</h2>
              <Settings d={d} change={update} />
              <button
                className="button primary full"
                disabled={d.products.length < 2 || busy}
                onClick={() =>
                  runLocked(async () => {
                    validate(d)
                    const n = structuredClone(d)
                    for (const k of slots(n))
                      n.pages[k] ??= {
                        ...initialPage(),
                        layout: suggestion?.layout || 0,
                        scene: suggestion?.scene || 0,
                      }
                    await create(n)
                  })
                }
              >
                确认并保存草稿 · 试排组合图
              </button>
            </section>
          </div>
        )}
        <div className="between recentTitle">
          <h2>
            最近活动 <small>{recent.length}</small>
          </h2>
          {!!recent.length && (
            <input
              className="field"
              placeholder="按活动名查找"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          )}
        </div>
        <div className="recent">
          {recent
            .filter((v) => v.name.includes(filter))
            .map((v) => (
              <button
                key={v.id}
                disabled={busy}
                onClick={(e) =>
                  requestLeave(
                    () => runLocked(async () => open(await events.detail(v.id))),
                    e.currentTarget,
                  )
                }
              >
                <Gift />
                <span>
                  <b>{v.name}</b>
                  <small>
                    V{v.revision} · {localTime(v.updated)} {v.ends ? ' · ' + v.ends + ' 截止' : ''}
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
        </div>
        {!recent.length && <p>保存后可在这里继续排版、复审或找回交付包。</p>}
      </div>
      {picker >= 0 && (
        <ProductPicker
          options={allowed}
          run={run}
          add={add}
          chosen={d.products.filter((_, i) => i !== picker).map((p) => p.sku)}
          close={() => pick(-1)}
        />
      )}
      {pendingLeave && (
        <Modal
          heading="放弃未保存的活动？"
          hint="已修改活动需求、参与商品、档期或文字，离开后这些改动不会保留。"
          close={cancelLeave}
          footer={
            <>
              <button className="button" onClick={cancelLeave}>
                继续编辑
              </button>
              <button className="button warn" onClick={confirmLeave}>
                放弃并离开
              </button>
            </>
          }
        >
          <p>当前活动清单尚未确认保存；你可以继续编辑，或放弃本次修改。</p>
        </Modal>
      )}
      {quote && (
        <Modal
          heading="核对在线解析"
          hint="仅提交下方文字和固定分类提示，不传商品资料和图片。请移除敏感信息。"
          close={() => ask(undefined)}
          footer={
            <>
              <button className="button" onClick={() => inspect(quote.local)}>
                使用本机建议
              </button>
              <button className="button primary" disabled={!quote.available} onClick={() => online()}>
                确认发送一次
              </button>
            </>
          }
        >
          <p>{text}</p>
          <p>
            {quote.available
              ? 'DeepSeek · ' + quote.model + ' · 估算 ¥' + quote.estimate
              : '当前仅支持本机解析'}
          </p>
        </Modal>
      )}
    </div>
  )
}
