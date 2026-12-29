import { useState, useLayoutEffect, useRef, useEffect } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  PanelLeft,
  PanelRight,
  SlidersHorizontal,
  ArrowLeftRight,
  Maximize2,
  Copy,
  Undo2,
  Redo2,
  GalleryHorizontal,
  LayoutGrid,
  LayoutTemplate,
  Check,
  Download,
  Type,
  Tag,
  MessageSquare,
  ArrowUp,
  Sparkles,
  Move,
  LockKeyhole,
  Unlock,
  History,
  Palette,
  PanelLeftClose,
  Layers,
  ChevronRight,
  Scissors,
  FilePlus2,
} from 'lucide-react'
import {
  events,
  initialPage,
  load,
  cash,
  amount,
  slots,
  title,
  label,
  cost,
  standard,
  phases,
  layouts,
  scenes,
  formats,
  sizes,
  type Page,
  type State,
  type Design,
  type Art,
  type Kit,
  type Option,
  type Pack,
  type Product,
} from './api'
import { paint, adjust, type Rect, issues } from './render'
import { interpret, affected, modify } from './command'
import { Modal, Poster, Proposal, BrandShelf, Trim, ProductPicker, Pic, type Run } from './Parts'
import { LoftPicker } from './LoftPicker'
import { removeLoft } from './loft'
import { Members, Settings, validate } from './Setup'
import { Ship, CheckPages, Annotate, Grid } from './Review'
type Props = {
  s: State
  set: (s: State) => void
  art: Art
  images: (a: Art) => void
  kits: Kit[]
  options: Option[]
  run: Run
  reload: () => Promise<void>
  exit: () => void
  create: (d: Design) => Promise<void>
}
type Change = { next: Design; art: Art; keys: string[]; heading: string }
export function Editor({ s, set, art, images, kits, options, run, reload, exit, create }: Props) {
  const d = s.design,
    all = slots(d),
    first = '10' + d.formats[0]
  const [current, select] = useState(first),
    k = all.includes(current) ? current : first
  const [p, i, r] = [...k].map(Number),
    pg = d.pages[k] || initialPage(),
    money = cost(d, k)
  const [grid, view] = useState(false),
    [filter, choose] = useState('all'),
    y = useRef(0)
  const [modal, show] = useState(''),
    [target, sel] = useState(''),
    [proposal, preview] = useState<Change>(),
    [draft, form] = useState(d),
    [price, typePrice] = useState(''),
    [oldPrice, compare] = useState(false),
    [copy, duplicate] = useState(false)
  const [focus, layer] = useState(0),
    [picks, group] = useState<string[]>([]),
    [archives, history] = useState<Pack[]>([]),
    [version, versionOf] = useState(s.revision),
    [revision, read] = useState<State>()
  const [command, type] = useState(''),
    [scope, scopeOf] = useState('one'),
    [selected, choosePages] = useState<string[]>([]),
    [left, L] = useState(false),
    [right, R] = useState(false),
    [rail, A] = useState(false),
    [settings, B] = useState(false),
    [before, see] = useState(false)
  const [rects, boxes] = useState<Record<string, Rect>>({}),
    [trial, change] = useState<Design>(),
    [hint, tell] = useState(''),
    [hover, highlight] = useState('')
  const cv = useRef<HTMLCanvasElement>(null),
    area = useRef<HTMLDivElement>(null),
    wrap = useRef<HTMLDivElement>(null),
    undo = useRef<Design[]>([]),
    redo = useRef<Design[]>([])
  const drag = useRef<{ x: number; y: number; id: string; draft?: Design } | null>(null)
  const itemIndex = /^p\d/.test(target) ? +target[1] - 1 : -1
  const priceKeys = all.filter((v) => v.startsWith('10')),
    reviewKeys = all.filter((id) => !s.approved[id]),
    slide = trial ?? d
  const nameOf = (id: string) =>
    id === 'price' ? '价格' : id === 'title' ? '主标题' : d.products[+id[1] - 1]?.name
  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => tell(''), 3500)
    return () => clearTimeout(timer)
  }, [hint])
  useLayoutEffect(() => {
    if (grid || !area.current) return
    const e = area.current,
      [w, h] = sizes[r]
    function fit() {
      const f = Math.min(e.clientWidth / w, e.clientHeight / h, 1.2)
      if (wrap.current) {
        wrap.current.style.width = Math.floor(w * f) + 'px'
        wrap.current.style.height = Math.floor(h * f) + 'px'
      }
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(e)
    return () => observer.disconnect()
  }, [grid, r])
  useLayoutEffect(() => {
    if (cv.current && !grid) {
      boxes(paint(cv.current, slide, k, art))
      highlight('')
    }
  }, [slide, k, art, grid])
  function collapse() {
    A(false)
    B(false)
  }
  function jump(id: string) {
    select(id)
    sel('')
    see(false)
    view(false)
    show('')
    collapse()
    change(undefined)
  }
  function openGrid(f = filter) {
    if (f !== filter) y.current = 0
    choose(f)
    view(true)
    show('')
    collapse()
    see(false)
  }
  function close() {
    show('')
    preview(undefined)
    read(undefined)
    change(undefined)
  }
  function commit(next: Design, assets = art, mode = 'edit', to?: string) {
    if (JSON.stringify(next) === JSON.stringify(d)) {
      close()
      tell('当前已经是这个效果')
      return
    }
    run(async () => {
      validate(next)
      const loaded = await load(next, assets)
      const saved = await events.save(next, s)
      if (mode === 'undo') {
        undo.current.pop()
        redo.current.push(d)
      } else if (mode === 'redo') {
        redo.current.pop()
        undo.current.push(d)
      } else {
        undo.current.push(d)
        if (undo.current.length > 35) undo.current.shift()
        redo.current = []
      }
      const n = Object.keys(saved.signatures).filter((v) => saved.signatures[v] !== s.signatures[v]).length
      set(saved)
      images(loaded)
      close()
      see(false)
      if (to) jump(to)
      if (n)
        tell('已保存 · 更新 ' + n + ' 张，另外 ' + (Object.keys(saved.signatures).length - n) + ' 张保持原样')
      else tell('已保存 · 画面与审批保持原样，无需重新复审')
    }, '保存画面')
  }
  function back(forward = false) {
    const next = (forward ? redo : undo).current.at(-1)
    if (next) commit(next, art, forward ? 'redo' : 'undo')
  }
  function alter(fn: (page: Page, id: string) => void, keys = [k]) {
    return modify(d, keys, fn)
  }
  function propose(next: Design, keys: string[], heading: string) {
    run(async () => {
      validate(next)
      if (!keys.length) throw Error('没有符合条件的画幅，请检查锁定和联动设置')
      preview({ next, art: await load(next, art), keys, heading })
      show('proposal')
    }, '计算本次修改范围')
  }
  function editDetails(duplicateMode = false) {
    const next = structuredClone(d)
    if (duplicateMode) {
      next.name = d.name.slice(0, 37) + ' 副本'
      next.ends = ''
      next.phases.forEach((g) => {
        g.starts = ''
        g.price = null
        g.show = false
        g.singles = false
      })
      next.products.forEach((m) => (m.price = null))
    }
    duplicate(duplicateMode)
    form(next)
    show('plan')
  }
  function applyPlan() {
    if (copy) {
      run(async () => {
        validate(draft)
        await create(draft)
      })
      return
    }
    const keys = affected(d, draft)
    if (!keys.length) {
      commit(draft)
      return
    }
    propose(draft, keys, '核对活动清单变更')
  }
  function pricing(value = '') {
    typePrice(value || cash(d.phases[1].price))
    compare(false)
    show('price')
  }
  const cents = amount(price),
    priced = structuredClone(d)
  priced.phases[1].show = true
  priced.phases[1].price = cents
  function commandRun(raw: string) {
    try {
      const action = interpret(d, k, scope, target, rects, raw, selected)
      if (action.price) pricing(action.price)
      else if (action.next) propose(action.next, action.keys, action.heading)
    } catch (e) {
      tell((e as Error).message)
    }
  }
  function removeLoftScene() {
    if (!pg.loft) return
    propose(
      removeLoft(d, [k]),
      [k],
      '移除摄影棚 ' + pg.loft.name + ' · V' + pg.loft.revision,
    )
  }
  function sync() {
    const keys = all.filter((id) => k !== id && id.slice(0, 2) === k.slice(0, 2) && !d.pages[id]?.detached)
    propose(
      alter((q) => {
        if (!q.locked.includes('title')) q.title = pg.title
        q.scene = pg.scene
        if (!q.locked.length) q.layout = pg.layout
      }, keys),
      keys,
      '同步同组画幅 · 保留手调位置',
    )
  }
  function switchLayout(j: number) {
    if (j === pg.layout) return
    if (pg.locked.length) return tell('更换构图前请先解锁图层')
    const next = alter((q) => {
      q.layout = j
      q.moves = {}
      q.front = 0
    })
    if (Object.keys(pg.moves).length) propose(next, [k], '重排本张并复位位置')
    else commit(next)
  }
  function point(e: React.MouseEvent<HTMLCanvasElement>) {
    const b = e.currentTarget.getBoundingClientRect(),
      [w, h] = sizes[r],
      x = (e.clientX - b.x) / b.width,
      y = (e.clientY - b.y) / b.height
    return {
      x,
      y,
      id:
        Object.keys(rects)
          .reverse()
          .find((id) => {
            const a = rects[id]
            return a.x <= x * w && a.x + a.w >= x * w && a.y <= y * h && a.y + a.h >= y * h
          }) || '',
    }
  }
  function slideLayer(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = point(e),
      a = drag.current
    if (!a) {
      highlight(pos.id)
      return
    }
    if (!a.draft && Math.hypot(pos.x - a.x, pos.y - a.y) < 0.003) return
    const prev = pg.moves[a.id] || standard
    a.draft = alter((q) =>
      adjust(q, a.id, {
        x: Math.min(0.98, Math.max(-0.98, prev.x + pos.x - a.x)),
        y: Math.min(0.98, Math.max(-0.98, prev.y + pos.y - a.y)),
      }),
    )
    change(a.draft)
  }
  function finishDrag() {
    const a = drag.current
    drag.current = null
    change(undefined)
    if (a?.draft) commit(a.draft)
  }
  function outline(id: string) {
    const b = rects[id],
      [w, h] = sizes[r]
    if (!b || before) return
    return (
      <div
        id={id === target ? 'outline' : 'hoverline'}
        style={{
          left: (b.x / w) * 100 + '%',
          top: (b.y / h) * 100 + '%',
          width: (b.w / w) * 100 + '%',
          height: (b.h / h) * 100 + '%',
        }}
      />
    )
  }
  function review(ids: string[]) {
    group(ids)
    show('review')
  }
  function ship() {
    run(async () => {
      history(await events.packs(s.id))
      show('ship')
    }, '核对交付记录')
  }
  const ctrl = { s, set, run, close, art },
    dots = issues(d, k, rects),
    locked = pg.locked.includes(target)
  function toggle(side: 'left' | 'right', visible?: boolean) {
    if (side === 'left') {
      B(false)
      if (matchMedia('(max-width:1000px)').matches) A(!rail)
      else L(!left)
    } else {
      A(false)
      if (matchMedia('(max-width:760px)').matches) B(!!visible)
      else R(!visible)
    }
  }
  function keydown(e: React.KeyboardEvent) {
    if (modal || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    const el = e.target instanceof HTMLElement ? e.target : null
    const editableHost = el?.closest<HTMLElement>('[contenteditable], [role="textbox"]') || null
    const editableAttr = editableHost?.getAttribute('contenteditable')
    const editable =
      !!el &&
      (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable ||
        el.contentEditable === 'true' ||
        editableHost?.getAttribute('role') === 'textbox' ||
        editableAttr === '' ||
        editableAttr === 'true' ||
        editableAttr === 'plaintext-only')
    const editor = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
    const rootNode = editor?.getRootNode()
    const anyOpenDialog =
      rootNode && typeof (rootNode as Document | ShadowRoot).querySelector === 'function'
        ? (rootNode as Document | ShadowRoot).querySelector('dialog[open]')
        : null
    const inDialog =
      !!el?.closest('dialog[open]') ||
      !!editor?.querySelector('dialog[open]') ||
      !!anyOpenDialog
    if (editable || inDialog) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      back(e.shiftKey)
      return
    }
    if (e.key === 'Escape') {
      collapse()
      sel('')
      see(false)
    }
    if (target && !locked && e.key.startsWith('Arrow') && !before && !grid) {
      e.preventDefault()
      const [w, h] = sizes[r],
        n = e.shiftKey ? 10 : 1,
        m = pg.moves[target] || standard
      commit(
        alter((q) =>
          adjust(q, target, {
            x: m.x + (e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0) / w,
            y: m.y + (e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0) / h,
          }),
        ),
      )
    }
  }
  return (
    <div className="editor" onKeyDown={keydown}>
      <header id="top">
        <div className="brandBlock">
          <button className="brand" aria-label="活动列表" title="返回活动列表" onClick={exit}>
            <ArrowLeft />
            <img alt="" className="mark" src="/mark.svg" />
            <span>映造</span>
            <img className="word" alt="mira" src="/mira.svg" />
          </button>
          <i className="rule" />
          <button className="project" onClick={() => editDetails()}>
            <h1>{d.name}</h1>
            <ChevronDown />
          </button>
          <span className="demoTag">V{s.revision}</span>
        </div>
        <nav className="navigation">
          <button aria-pressed={!grid} onClick={() => jump(k)}>
            <LayoutTemplate />
            画布编辑
          </button>
          <button aria-pressed={grid} onClick={() => openGrid()}>
            <LayoutGrid />
            全套预览<span className="bubble">{all.length}</span>
          </button>
        </nav>
        <div className="topRight">
          <button
            className="icon"
            title="历史版本"
            aria-label="历史版本"
            onClick={() => {
              versionOf(s.revision)
              show('version')
            }}
          >
            <History />
          </button>
          <button className="icon" title="复制活动" aria-label="复制活动" onClick={() => editDetails(true)}>
            <FilePlus2 />
          </button>
          <i className="rule" />
          <button className="button primary" id="exportBtn" onClick={ship}>
            <Download />
            导出
          </button>
        </div>
      </header>
      {grid ? (
        <Grid
          {...ctrl}
          filter={filter}
          choose={choose}
          jump={jump}
          review={review}
          price={() => pricing()}
          y={y}
        />
      ) : (
        <main
          id="workspace"
          className={
            'workspace' +
            (left ? ' noLeft' : '') +
            (right ? ' noRight' : '') +
            (rail ? ' railOpen' : '') +
            (settings ? ' propsOpen' : '')
          }
          onPointerMove={(e) => {
            if (!drag.current) {
              const style = e.currentTarget.style
              style.setProperty('--px', e.clientX + 'px')
              style.setProperty('--py', e.clientY - e.currentTarget.offsetTop + 'px')
            }
          }}
        >
          <aside id="rail">
            <div className="railTop">
              <div className="between">
                <h2>活动画面</h2>
                <button className="icon mini" aria-label="收起左栏" onClick={() => toggle('left')}>
                  <PanelLeftClose />
                </button>
              </div>
              <div id="stages" className="segments">
                {phases.map((v, n) => (
                  <button key={n} aria-pressed={p === n} onClick={() => jump(n + k.slice(1))}>
                    {v}
                  </button>
                ))}
              </div>
              <div id="items">
                {['组合海报', ...d.products.map((m) => m.name)].map((v, n) => (
                  <button
                    className="itemRow"
                    key={n}
                    aria-pressed={i === n}
                    onClick={() => jump('' + p + n + r)}
                  >
                    <Poster d={d} k={'' + p + n + d.formats[0]} art={art} size={148} />
                    <span>
                      <strong>{v}</strong>
                      <small>
                        {n ? d.products[n - 1].sku : d.products.length + ' 款组合'}　/　{d.formats.length} 张
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div id="railLower">
              <div className="between">
                <h3>画布图层</h3>
                <small>{Object.keys(rects).length} 层</small>
              </div>
              <div id="layers">
                {Object.keys(rects)
                  .reverse()
                  .map((id) => (
                    <button
                      className="layer"
                      key={id}
                      aria-label={'选择' + nameOf(id) + '图层'}
                      aria-pressed={target === id}
                      onClick={() => {
                        sel(id)
                        collapse()
                        see(false)
                        cv.current?.focus()
                      }}
                    >
                      <span className="smlPic">
                        {id === 'price' ? (
                          <Tag />
                        ) : id === 'title' ? (
                          <Type />
                        ) : (
                          <Pic hash={d.products[+id[1] - 1].image} />
                        )}
                      </span>
                      <span>{nameOf(id)}</span>
                      <span className="hint">
                        {pg.locked.includes(id)
                          ? '锁定'
                          : id === 'price'
                            ? '¥' + cash(money)
                            : id === 'title'
                              ? title(d, k)
                              : d.products[+id[1] - 1].role}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
            <div className="railFoot">
              <button className="footTile" onClick={() => show('brand')}>
                <Palette />
                品牌素材库<span className="dim">{d.brand.name.slice(0, 9)}</span>
                <ChevronRight />
              </button>
              <button className="footTile" onClick={() => show('loft')}>
                <Layers />
                摄影棚场景
                <span className="dim">
                  {pg.loft ? pg.loft.name + ' · V' + pg.loft.revision : '未使用'}
                </span>
                <ChevronRight />
              </button>
              <button className="footTile" onClick={() => editDetails()}>
                <Layers />
                活动清单<span className="dim">{all.length} 张</span>
                <ChevronRight />
              </button>
            </div>
          </aside>
          <section id="stage">
            <div className="tools">
              <div className="toolgroup toolHistory">
                <button className="icon toggleLeft" aria-label="展开左栏" onClick={() => toggle('left')}>
                  <PanelLeft />
                </button>
                <button
                  className="icon"
                  title="撤销"
                  aria-label="撤销"
                  disabled={!undo.current.length}
                  onClick={() => back()}
                >
                  <Undo2 />
                </button>
                <button
                  className="icon"
                  data-act="redo"
                  title="重做"
                  aria-label="重做"
                  disabled={!redo.current.length}
                  onClick={() => back(true)}
                >
                  <Redo2 />
                </button>
              </div>
              <div className="toolgroup" id="ratios">
                {d.formats.map((v) => (
                  <button key={v} aria-pressed={r === v} onClick={() => jump(k.slice(0, 2) + v)}>
                    <b className={'ratioIcon r' + v} />
                    {formats[v]}
                  </button>
                ))}
              </div>
              <div className="toolgroup toolEnd">
                <button
                  className="icon"
                  aria-label="对比上次交付"
                  title="对比上次交付"
                  aria-pressed={before}
                  onClick={() => (s.last?.files[k] ? see(!before) : tell('首次交付后可在这里对比'))}
                >
                  <ArrowLeftRight />
                </button>
                <button className="icon" aria-label="放大预览" title="放大预览" onClick={() => show('zoom')}>
                  <Maximize2 />
                </button>
                <button
                  className="icon toggleRight"
                  aria-label="画面设置"
                  onClick={() => toggle('right', true)}
                >
                  <SlidersHorizontal />
                </button>
              </div>
            </div>
            <div className="workarea" ref={area}>
              <div className="canvaswrap" ref={wrap}>
                <canvas
                  id="poster"
                  aria-label={label(d, k)}
                  ref={cv}
                  tabIndex={0}
                  style={{ cursor: hover ? 'grab' : 'default' }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || before) return
                    const a = point(e)
                    sel(a.id)
                    if (!a.id || pg.locked.includes(a.id)) return
                    drag.current = a
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }}
                  onPointerMove={slideLayer}
                  onPointerUp={finishDrag}
                  onPointerCancel={() => {
                    drag.current = null
                    change(undefined)
                  }}
                  onPointerLeave={() => highlight('')}
                  onDoubleClick={(e) => {
                    const hit = point(e).id
                    if (hit === 'price') {
                      if (i || !p) editDetails()
                      else pricing()
                    } else toggle('right', true)
                  }}
                />
                {outline(target)}
                {hover !== target && outline(hover)}
                {before && s.last?.files[k] && (
                  <button className="compareImage" onClick={() => see(false)}>
                    <Pic hash={s.last.files[k]} />
                    <span id="compareTag">上次交付 · 返回当前</span>
                  </button>
                )}
              </div>
            </div>
            <div className="statusLine">
              <span>{sizes[r].join(' × ')} px</span>
              {pg.loft && (
                <span>
                  摄影棚 {pg.loft.name} · V{pg.loft.revision}
                </span>
              )}
              <span>{s.expired ? '已过期' : s.approved[k] ? '已通过' : '本机已保存'}</span>
              <button className="quiet" onClick={() => show('note')}>
                <MessageSquare />
                {s.notes[k] && !s.notes[k].resolved ? '待处理' : '批注'}
              </button>
              {s.last && (
                <button className="quiet" onClick={() => openGrid('diff')}>
                  {s.changed.length} 张有改动
                </button>
              )}
            </div>
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault()
                commandRun(command)
              }}
            >
              <div className="write">
                <span className="spark">
                  <Sparkles />
                </span>
                <input
                  placeholder={!i && p ? '试试「把开售礼盒价改成 279 元」' : '试试「标题上移」或「放大主瓶」'}
                  aria-label="本机修改指令"
                  maxLength={120}
                  value={command}
                  onChange={(e) => type(e.target.value)}
                />
                <button type="submit" className="send" aria-label="预览修改">
                  <ArrowUp />
                </button>
              </div>
              <div className="chips">
                {['换冰川蓝', '标题上移', '放大主瓶'].map((c) => (
                  <button type="button" onClick={() => commandRun(c)} key={c}>
                    {c}
                  </button>
                ))}
                {scope === 'selected' && (
                  <button type="button" onClick={() => show('selectPages')}>
                    重选
                  </button>
                )}
                <select
                  aria-label="指令作用范围"
                  value={scope}
                  onChange={(e) => {
                    if (e.target.value === 'selected') show('selectPages')
                    else scopeOf(e.target.value)
                  }}
                >
                  <option value="one">本画幅</option>
                  <option value="group">同组画幅</option>
                  <option value="selected">
                    所选稿件
                    {scope === 'selected' ? ' · ' + selected.filter((id) => all.includes(id)).length : ''}
                  </option>
                  <option value="all">整场活动</option>
                </select>
              </div>
            </form>
          </section>
          <aside id="inspector">
            <div className="insHead between">
              <h2>画面设置</h2>
              <button
                className="icon mini"
                title="收起画面设置"
                aria-label="收起画面设置"
                onClick={() => toggle('right', false)}
              >
                <PanelRight />
              </button>
            </div>
            <div id="settings">
              {(s.expired || s.warnings.length > 0 || dots.length > 0) && (
                <button className="msg" onClick={() => editDetails()}>
                  {s.expired ? '活动已结束，请重新核价' : s.warnings[0] || dots.join(' · ')}
                </button>
              )}
              <section id="priceblock">
                {!i && p === 1 ? (
                  <div className="priceBox">
                    <h3>开售组合价</h3>
                    <button
                      className={'value ' + (cash(money).length > 5 ? 'long' : '')}
                      onClick={() => pricing()}
                      aria-label="编辑开售组合价"
                    >
                      {money ? (
                        <>
                          <span className="yen">¥</span>
                          {cash(money)}
                        </>
                      ) : (
                        '待填写'
                      )}
                    </button>
                    <button className="quick" onClick={() => pricing(money === 29900 ? '279' : '')}>
                      {money === 29900 ? '试改 ¥279' : '调整价格'}
                    </button>
                    <small>只关联开售期的 {priceKeys.length} 张组合图</small>
                  </div>
                ) : (
                  <div className="between">
                    <h3>{money ? '¥' + cash(money) : i ? '单品未标价' : '预热不标价'}</h3>
                    <button className="quiet" onClick={() => editDetails()}>
                      调整规则
                    </button>
                  </div>
                )}
              </section>
              {target ? (
                <section id="object">
                  <div className="between">
                    <h3>{nameOf(target)}</h3>
                    <button
                      className="quiet"
                      onClick={() =>
                        commit(
                          alter(
                            (q) =>
                              (q.locked = locked
                                ? q.locked.filter((a) => a !== target)
                                : [...q.locked, target]),
                          ),
                        )
                      }
                    >
                      {locked ? <Unlock /> : <LockKeyhole />}
                      {locked ? '解锁' : '锁定'}
                    </button>
                  </div>
                  {(['s', ...(itemIndex >= 0 ? ['shadow'] : [])] as ('s' | 'shadow')[]).map((prop) => {
                    const min = prop === 's' ? 25 : 0
                    const value = Math.round(
                      (slide.pages[k]?.moves[target]?.[prop] ?? 1) * 100,
                    )
                    const fill = Math.max(0, Math.min(100, ((value - min) / (180 - min)) * 100))
                    return (
                      <label key={prop} className="adj">
                        <div className="between">
                          <span>{prop === 's' ? '缩放' : '阴影'}</span>
                          <small>{value}%</small>
                        </div>
                        <input
                          type="range"
                          style={{ ['--range-fill' as string]: fill + '%' }}
                          min={min}
                          max={180}
                          value={value}
                          disabled={locked}
                          onChange={(e) =>
                            change(
                              alter((q) => adjust(q, target, { [prop]: +e.target.value / 100 })),
                            )
                          }
                          onPointerUp={() => trial && commit(trial)}
                          onKeyUp={() => trial && commit(trial)}
                          onBlur={() => trial && commit(trial)}
                        />
                      </label>
                    )
                  })}
                  {itemIndex >= 0 && (
                    <div className="strip">
                      <button
                        className="quiet"
                        disabled={locked}
                        onClick={() => commit(alter((q) => (q.front = itemIndex + 1)))}
                      >
                        移到最前
                      </button>
                      <button
                        className="quiet"
                        disabled={locked}
                        onClick={() => {
                          layer(itemIndex)
                          show('trim')
                        }}
                      >
                        <Scissors />
                        修边
                      </button>
                      <button
                        className="quiet"
                        disabled={locked}
                        onClick={() => {
                          layer(itemIndex)
                          form(d)
                          show('swap')
                        }}
                      >
                        换商品
                      </button>
                    </div>
                  )}
                  <div className="adjustbar">
                    <button className="quiet" onClick={() => sel('')}>
                      完成调整
                    </button>
                    <button
                      className="quiet"
                      disabled={locked}
                      onClick={() =>
                        commit(
                          alter((q) => {
                            delete q.moves[target]
                            if (q.front === itemIndex + 1) q.front = 0
                          }),
                        )
                      }
                    >
                      复位本层
                    </button>
                  </div>
                </section>
              ) : (
                <>
                  <section id="layouts">
                    <div className="between">
                      <h3>创意构图</h3>
                      <button className="quiet" onClick={() => show('compare')}>
                        <GalleryHorizontal />
                        对比
                      </button>
                    </div>
                    <div id="variants">
                      {layouts.map((v, j) => (
                        <button
                          key={v}
                          className="variant"
                          aria-pressed={pg.layout === j}
                          onClick={() => switchLayout(j)}
                        >
                          <span className="vbox">
                            <Poster
                              d={alter((q) => {
                                q.layout = j
                                q.moves = {}
                                q.front = 0
                              })}
                              k={k}
                              art={art}
                              size={210}
                            />
                            <span className="tick">
                              <Check />
                            </span>
                          </span>
                          {v}
                        </button>
                      ))}
                    </div>
                  </section>
                  <section id="themeblock">
                    <div className="between">
                      <h3>场景</h3>
                      <small>
                        {pg.loft
                          ? '摄影棚 ' + pg.loft.name + ' · V' + pg.loft.revision
                          : d.brand.background
                            ? '品牌背景'
                            : scenes[pg.scene]}
                      </small>
                    </div>
                    {pg.loft && (
                      <div className="strip">
                        <button
                          type="button"
                          className="button soft"
                          onClick={() => show('loft')}
                        >
                          更换摄影棚版本
                        </button>
                        <button type="button" className="quiet" onClick={removeLoftScene}>
                          移除摄影棚
                        </button>
                      </div>
                    )}
                    <div id="themes">
                      {scenes.map((v, j) => (
                        <button
                          className="theme"
                          aria-label={v}
                          title={v}
                          key={v}
                          aria-pressed={!pg.loft && !d.brand.background && j === pg.scene}
                          onClick={() =>
                            pg.loft
                              ? show('loft')
                              : d.brand.background
                                ? show('brand')
                                : commit(alter((q) => (q.scene = j)))
                          }
                        >
                          <span
                            className="vbox"
                            style={{
                              backgroundImage: 'url(/atelier/sets.png)',
                              backgroundSize: '200% 200%',
                              backgroundPosition:
                                (j === 0 || j === 3 ? '100%' : '0') + ' ' + (j > 1 ? '100%' : '0'),
                            }}
                          >
                            <span className="tick">
                              <Check />
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                    {!pg.loft && (
                      <div className="strip">
                        <button
                          type="button"
                          className="button soft"
                          onClick={() => show('loft')}
                        >
                          <Layers />
                          选用摄影棚场景
                        </button>
                      </div>
                    )}
                  </section>
                </>
              )}
              <section id="detail">
                <label className="captionLabel">
                  海报标题
                  <input
                    key={k + s.revision}
                    className="field"
                    maxLength={40}
                    disabled={pg.locked.includes('title')}
                    defaultValue={title(d, k)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
                    }}
                    onBlur={(e) => {
                      const t = e.target.value.trim()
                      if (!t) {
                        e.target.value = title(d, k)
                        return
                      }
                      if (t !== title(d, k)) commit(alter((q) => (q.title = t)))
                    }}
                  />
                </label>
                <label className="detach">
                  <input
                    type="checkbox"
                    checked={pg.detached}
                    onChange={(e) => commit(alter((q) => (q.detached = e.target.checked)))}
                  />
                  独立排版，跳过同步
                </label>
                <p className="empty">
                  <Move />
                  拖动商品或文字，方向键微调
                </p>
              </section>
              <div className="insFooter">
                <button className="button soft" onClick={sync}>
                  <Copy />
                  同步至同组其他画幅
                </button>
                <button className="button primary" onClick={() => (s.approved[k] ? openGrid() : review([k]))}>
                  {s.approved[k] ? '已通过 · 查看全套' : '复审这张'}
                  <ChevronRight />
                </button>
              </div>
            </div>
          </aside>
          <button className="icon propsTab" onClick={() => toggle('right', true)}>
            <PanelRight />
          </button>
          <div id="shade" onClick={collapse} />
        </main>
      )}
      {hint && !modal && (
        <div id="toast" className="visible" role="status">
          {hint}
        </div>
      )}
      {modal === 'price' && (
        <Modal
          heading="预览改价范围"
          hint="只更新开售组合图，不改商品档案与单品价格。"
          kind="pricing"
          close={close}
          footer={
            <>
              <button className="button" onClick={close}>
                取消
              </button>
              <button
                className="button primary"
                disabled={!cents || cents === cost(d, priceKeys[0])}
                onClick={() => {
                  commit(
                    priced,
                    art,
                    'edit',
                    priceKeys.find((v) => v[2] === k[2]),
                  )
                  type('')
                }}
              >
                确认修改 {priceKeys.length} 张
              </button>
            </>
          }
        >
          <div className="priceChange">
            <div>
              <small>当前组合价</small>
              <div className="fromPrice">
                {cost(d, priceKeys[0]) ? '¥' + cash(cost(d, priceKeys[0])) : '未标价'}
              </div>
            </div>
            <ChevronRight />
            <div>
              <small>新的组合价</small>
              <label className="moneyInput">
                ¥
                <input
                  aria-label="新的组合价"
                  inputMode="decimal"
                  autoFocus
                  maxLength={8}
                  value={price}
                  onChange={(e) => {
                    typePrice(e.target.value)
                    compare(false)
                  }}
                />
              </label>
            </div>
            {!cents && <span className="msg">请输入 0.01 至 99999 元，最多两位小数</span>}
          </div>
          <div className="between impactLine">
            <h3>开售组合 · {priceKeys.length} 张</h3>
            <div id="priceViews">
              <button aria-pressed={oldPrice} onClick={() => compare(true)}>
                改价前
              </button>
              <button aria-pressed={!oldPrice} onClick={() => compare(false)}>
                改价后
              </button>
            </div>
          </div>
          <div className="quad">
            {priceKeys.map((id) => (
              <div className="tile" key={id}>
                <div className="tileImg">
                  <Poster d={oldPrice || !cents ? d : priced} k={id} art={art} />
                </div>
                <div className="tileLabel">
                  {formats[+id[2]]}
                  <small>{sizes[+id[2]].join(' × ')}</small>
                </div>
              </div>
            ))}
          </div>
          <div className="scopeLine">
            <LockKeyhole />
            <span>
              <b>另外 {all.length - priceKeys.length} 张不受这次改价影响</b>
              <br />
              预热图和开售单品图都保持原样，已交付的文件仍可找回。
            </span>
          </div>
        </Modal>
      )}
      {modal === 'selectPages' && (
        <ScopePicker
          d={d}
          current={k}
          selected={selected}
          close={close}
          apply={(ids) => {
            choosePages(ids)
            scopeOf('selected')
            close()
          }}
        />
      )}
      {modal === 'compare' && (
        <Modal
          heading="对比三种构图"
          hint={label(d, k) + ' · 点选一种排版，再同步至其他画幅'}
          kind="layoutReview"
          close={close}
        >
          <div className="trio">
            {layouts.map((v, j) => (
              <button
                className="tryLayout"
                key={v}
                aria-pressed={j === pg.layout}
                onClick={() => {
                  close()
                  switchLayout(j)
                }}
              >
                <div className="trioArt">
                  <Poster
                    k={k}
                    d={
                      j === pg.layout
                        ? d
                        : alter((q) => {
                            q.layout = j
                            q.moves = {}
                            q.front = 0
                          })
                    }
                    art={art}
                    size={820}
                  />
                </div>
                {v}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {modal === 'zoom' && (
        <Modal
          heading={label(d, k)}
          hint={dots.join(' · ') || '按成片像素渲染'}
          close={close}
          kind="enlarge"
          footer={
            <>
              <button className="button" onClick={() => show('note')}>
                批注
              </button>
              {s.approved[k] ? (
                <button
                  className="button"
                  onClick={() =>
                    run(async () => {
                      set(await events.review(s, {}, {}, [k]))
                      close()
                    })
                  }
                >
                  撤回通过
                </button>
              ) : (
                <button className="button primary" onClick={() => review([k])}>
                  复审这张
                </button>
              )}
            </>
          }
        >
          <div className="largePhoto">
            {before && s.last?.files[k] ? (
              <Pic hash={s.last.files[k]} />
            ) : (
              <Poster d={d} k={k} art={art} size={1920} />
            )}
          </div>
        </Modal>
      )}
      {modal === 'proposal' && proposal && (
        <Proposal
          old={d}
          after={proposal.next}
          prev={art}
          art={proposal.art}
          keys={proposal.keys}
          heading={proposal.heading}
          cancel={close}
          confirm={() => {
            commit(proposal.next, proposal.art)
            type('')
          }}
        />
      )}
      {modal === 'plan' && (
        <Modal
          heading={copy ? '复制排版为新活动' : '活动清单'}
          hint={
            copy
              ? '请重新填写日期、核对商品、赠品与价格。历史审批不会复制。'
              : '调整商品与档期后先预览。单独改过的标题仍然保留。'
          }
          kind="pricing"
          close={close}
          footer={
            <>
              <button className="button" onClick={close}>
                取消
              </button>
              <button className="button primary" onClick={applyPlan}>
                {copy ? '保存副本' : '核对并更新'}
              </button>
            </>
          }
        >
          <div className="builder">
            <div>
              <Members
                d={draft}
                change={form}
                pick={(n) => {
                  layer(n)
                  show('swapPlan')
                }}
              />
              <p>先选择新的主推，再设置原主推的角色。商品位置、图层缩放和标志均按当前活动保存。</p>
              <button className="quiet" onClick={() => show('brand')}>
                <Palette />
                品牌素材库
              </button>
            </div>
            <Settings d={draft} change={form} />
          </div>
        </Modal>
      )}
      {(modal === 'swap' || modal === 'swapPlan') && (
        <ProductPicker
          chosen={draft.products.filter((_, idx) => idx !== focus).map((m) => m.sku)}
          options={options}
          run={run}
          close={close}
          add={(m: Product) => {
            const next = structuredClone(draft)
            next.products[focus] = { ...m, role: draft.products[focus].role }
            form(next)
            show('plan')
          }}
        />
      )}
      {modal === 'trim' && (
        <Trim
          item={d.products[focus]}
          run={run}
          done={(key) => {
            const next = structuredClone(d)
            next.products[focus].image = key
            form(next)
            show('plan')
          }}
          close={close}
        />
      )}
      {modal === 'brand' && (
        <BrandShelf
          kits={kits}
          d={d}
          run={run}
          close={close}
          done={(v) => {
            const next = { ...d, brand: v.data, brandId: v.id, brandVersion: v.revision }
            form(next)
            show('brandPreview')
          }}
        />
      )}
      {modal === 'brandPreview' && (
        <Modal
          heading="品牌已存入素材库"
          hint="选择预览，再决定是否更新整场活动。关闭时保留当前稿。"
          close={() => {
            close()
            run(reload)
          }}
          footer={
            <button
              className="button primary"
              onClick={() =>
                run(async () => {
                  await reload()
                  preview({ next: draft, art: await load(draft, art), keys: all, heading: '预览品牌更新' })
                  show('proposal')
                })
              }
            >
              预览整场
            </button>
          }
        >
          <h3>
            {draft.brand.name} · V{draft.brandVersion}
          </h3>
        </Modal>
      )}
      {modal === 'version' && (
        <Modal
          heading="历史版本"
          hint="选择版本查看这一画幅。恢复会另存新版本，原包与历史版本不变。"
          close={close}
          footer={
            <>
              <button className="button" onClick={() => editDetails(true)}>
                复制当前活动
              </button>
              <button
                className="button primary"
                disabled={!revision || revision.revision === s.revision}
                onClick={() => revision && propose(revision.design, slots(revision.design), '恢复历史排版')}
              >
                预览恢复
              </button>
            </>
          }
        >
          <div className="strip">
            <select
              aria-label="历史版本"
              className="field"
              value={version}
              onChange={(e) => {
                const n = +e.target.value
                versionOf(n)
                run(async () => read(await events.detail(s.id, n)))
              }}
            >
              {Array.from({ length: s.revision }, (_, n) => (
                <option value={s.revision - n} key={n}>
                  V{s.revision - n}
                  {!n ? '　当前版本' : ''}
                </option>
              ))}
            </select>
          </div>
          <h3>{(revision || s).design.name}</h3>
          <p>
            {(revision || s).design.brand.name} · 开售组合价{' '}
            {cash((revision || s).design.phases[1].price) || '未填'} ·{' '}
            {Object.keys((revision || s).approved).length} 张通过
          </p>
          <button className="quiet" onClick={ship}>
            查看历次交付包
          </button>
        </Modal>
      )}
      {modal === 'loft' && (
        <LoftPicker
          d={d}
          k={k}
          selected={selected}
          art={art}
          run={run}
          close={close}
          confirm={(next, nextArt) => commit(next, nextArt)}
        />
      )}
      {modal === 'note' && <Annotate {...ctrl} k={k} />}
      {modal === 'review' && <CheckPages {...ctrl} keys={picks} edit={jump} />}
      {modal === 'ship' && (
        <Ship {...ctrl} k={k} history={archives} grid={() => openGrid(reviewKeys.length ? 'todo' : 'all')} />
      )}
    </div>
  )
}
function ScopePicker({
  d,
  current,
  selected,
  close,
  apply,
}: {
  d: Design
  current: string
  selected: string[]
  close: () => void
  apply: (ids: string[]) => void
}) {
  const all = slots(d)
  const [chosen, choose] = useState(() =>
    selected.length ? selected.filter((id) => all.includes(id)) : [current],
  )
  return (
    <Modal
      heading="选择要一起修改的稿件"
      hint="仅应用于勾选稿件中的对应图层，跳过已锁定对象。组合价按档期统一核对。"
      close={close}
      footer={
        <button className="button primary" disabled={!chosen.length} onClick={() => apply(chosen)}>
          选定 {chosen.length} 张
        </button>
      }
    >
      {phases.map((phase, j) => (
        <section key={phase} className="scopePicker">
          <h3>{phase}</h3>
          {['组合海报', ...d.products.map((m) => m.name)].map((name, i) => (
            <div key={i}>
              <span>{name}</span>
              {all
                .filter((id) => +id[0] === j && +id[1] === i)
                .map((id) => (
                  <button
                    key={id}
                    aria-label={label(d, id)}
                    aria-pressed={chosen.includes(id)}
                    onClick={() =>
                      choose(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])
                    }
                  >
                    {formats[+id[2]]}
                  </button>
                ))}
            </div>
          ))}
        </section>
      ))}
    </Modal>
  )
}
