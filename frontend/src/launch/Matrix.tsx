import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Aperture,
  FileSpreadsheet,
  BadgeJapaneseYen,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CopyPlus,
  FileText,
  ImagePlus,
  Images,
  Layers3,
  ListChecks,
  NotebookTabs,
  PackageOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PencilLine,
  Plus,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Sparkles,
  Store,
  X,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { api, type Board, type Plan, type Row, type Search as Filters } from './api'
import {
  ALL,
  amount,
  headers,
  missing,
  needImages,
  ready,
  states,
  toggle,
  unchecked,
  type Ui,
} from './model'
import { Check as Select, Loading, Thumb } from './Common'

type Controls = { ui: Ui; plans: Plan[] }
export function Rail({
  ui,
  plans,
  compact,
  fold,
  serial,
}: Controls & { compact: boolean; fold: () => void; serial: number }) {
  const { plan: p, go } = ui
  const s = p.scheme
  const tasks = useRead(p.id + 'r' + serial, () => api.runs(p.id))
  const jobs = useRead(p.id + 'd' + serial, () => api.history(p.id))
  const waiting = tasks.data?.reduce((n, x) => n + x.waiting + x.running, 0) || 0
  const packs = jobs.data?.filter((j) => j.status === 'ready').length || 0
  return (
    <aside className="la-rail" aria-label="店铺与任务">
      <div className="la-row between">
        <h3>店铺方案</h3>
        <button
          className="la-link"
          onClick={fold}
          title={compact ? '展开方案栏' : '收起方案栏'}
          aria-label={compact ? '展开方案栏' : '收起方案栏'}
        >
          {compact ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
      </div>
      <div className="la-stores">
        {plans.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={p.id === v.id}
            onClick={() => {
              if (p.id !== v.id) ui.jump(v)
              else go({ type: 'plan' })
            }}
            title={v.scheme.name}
            aria-label={v.scheme.name}
          >
            <span className="la-store-ico">
              <Store size={17} />
            </span>
            <span className="la-store-copy">
              <strong>{v.scheme.name}</strong>
              <small>
                {v.scheme.language} · {v.scheme.slots.length} 图位
              </small>
            </span>
            {p.id === v.id && <ChevronRight size={14} />}
          </button>
        ))}
      </div>
      <button
        className="la-link la-create-plan"
        onClick={() => go({ type: 'plan', duplicate: true })}
        title="新建方案"
        aria-label="新建方案"
      >
        <CopyPlus size={16} />
        <span>新建方案</span>
      </button>
      <div className="la-details">
        <div className="la-row between">
          <span>本次要求</span>
          <button className="la-link" onClick={() => go({ type: 'plan' })}>
            <SlidersHorizontal size={13} />
            调整
          </button>
        </div>
        <ul>
          <li>
            <Images size={14} />
            <span>{s.slots.map((x) => x.label).join('、')}</span>
          </li>
          <li>
            <Layers3 size={14} />
            <span>
              {s.sizes.targets.map((t) => t.width + ' × ' + t.height).join('、')} ·{' '}
              {s.sizes.format.toUpperCase()}
            </span>
          </li>
          {(s.copy_required || !!s.sections.length) && (
            <li>
              <FileText size={14} />
              <span>
                {[
                  s.sections.length ? s.sections.length + ' 个详情模块' : '',
                  s.copy_required ? '上架文案' : '',
                ]
                  .filter(Boolean)
                  .join('、')}
              </span>
            </li>
          )}
        </ul>
      </div>
      <div className="la-links">
        <button onClick={() => go({ type: 'plan' })} title="方案设置" aria-label="方案设置">
          <SlidersHorizontal size={17} />
          <span>方案设置</span>
        </button>
        <button
          onClick={() => go({ type: 'history', tab: 'runs' })}
          title="补图任务"
          aria-label="补图任务"
        >
          <ListChecks size={17} />
          <span>补图任务</span>
          {waiting > 0 && <em>{waiting}</em>}
        </button>
        <button
          onClick={() => go({ type: 'history', tab: 'packs' })}
          title="交付记录"
          aria-label="交付记录"
        >
          <PackageOpen size={17} />
          <span>交付记录</span>
          {packs > 0 && <em>{packs}</em>}
        </button>
      </div>
    </aside>
  )
}

type Props = Controls & {
  board?: Board
  issue?: string
  input: RefObject<HTMLInputElement | null>
  query: Filters
  search: (q: Filters) => void
  rows: Row[]
  select: (rows: Row[]) => void
}
export function Matrix({
  ui,
  plans,
  board: v,
  issue,
  input,
  query: q,
  search,
  rows,
  select,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null)
  const { go, plan } = ui
  const scheme = plan.scheme
  const [text, type] = useState('')
  const [show, browse] = useState(false)
  const [focus, setFocus] = useState('')
  const columns = headers(scheme)
  const list = v?.rows || []
  const onPage = list.filter((r) => rows.some((x) => x.unit === r.unit)).length
  const byPage = !!list.length && onPage === list.length
  const visible = !!rows.length
  const full = ready(rows)
  const needs = rows.reduce((n, r) => n + needImages(r).length, 0)
  const vacant = !!v && !v.total && !v.counts.all && !q.query && !q.gap
  const selected = rows.length
  const checked = rows.filter(unchecked).length
  const change = (update: Partial<Filters>) =>
    search({ ...q, focus: undefined, offset: 0, ...update })
  function multi(next: Row[]) {
    if (next.length > 30) {
      ui.fail('一次可勾选 30 件商品，请分批处理')
      return
    }
    ui.fail('')
    select(next)
  }
  function trial(copy = text) {
    if (!rows.length) {
      ui.fail('请先勾选要处理的商品。可以点击检查表左上角的方框选择本页。')
      return
    }
    go({ type: 'order', rows, text: copy.trim() })
  }
  const page = () =>
    multi(
      byPage
        ? rows.filter((r) => !list.some((x) => x.unit === r.unit))
        : [...rows, ...list.filter((r) => !rows.some((x) => x.unit === r.unit))],
    )
  const inspect = (r: Row, tab?: string) => {
    setFocus(r.unit)
    go({ type: 'product', unit: r.unit, tab })
  }
  useEffect(() => {
    if (q.focus && v?.focus) {
      setFocus(q.focus)
      scroll.current
        ?.querySelector('[data-unit="' + v.focus + '"]')
        ?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [v?.focus, q.focus])
  useEffect(() => {
    scroll.current?.scrollTo?.({ top: 0 })
  }, [q.offset, q.query, q.filter, q.gap, plan.id])
  const count = v ? amount(v) : 0
  return (
    <main className="la-main">
      <div className="la-mobile-plan">
        <Store size={16} />
        <select
          aria-label="选择店铺方案"
          value={plan.id}
          onChange={(e) => ui.jump(plans.find((p) => p.id === e.target.value)!)}
        >
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.scheme.name}
            </option>
          ))}
        </select>
        <button
          className="md-icon"
          aria-label="新增店铺方案"
          onClick={() => go({ type: 'plan', duplicate: true })}
        >
          <Plus size={16} />
        </button>
        <button className="md-icon" aria-label="调整店铺要求" onClick={() => go({ type: 'plan' })}>
          <SlidersHorizontal size={16} />
        </button>
      </div>
      <section className="la-ai">
        <div className="la-row la-ai-top">
          <span className="la-spark">
            <Sparkles size={20} />
          </span>
          <input
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) trial()
            }}
            maxLength={400}
            aria-label="补图指令"
            placeholder="试试「主图不动，补缺的场景图」"
          />
          <button
            type="button"
            className="md-primary"
            aria-label="预览补图任务"
            onClick={() => trial()}
          >
            <span>预览任务</span>
            <ArrowRight size={16} />
          </button>
        </div>
        <div className="la-chips">
          {['主图不动，只补场景图', '补齐缺少的副图', '做一组暖调细节图'].map((s, i) => (
            <button key={s} onClick={() => type(i === 1 ? '保留主图，补齐其他缺图' : s)}>
              {s}
            </button>
          ))}
          <span className="grow" />
          <div className="la-series-entry"><button className="la-link" onClick={()=>go({type:'series',mode:'import'})}><FileSpreadsheet size={15}/>导入商品</button>
          <button className="la-link" onClick={()=>go({type:'series',seed:rows})}><Aperture size={15}/>系列出图</button>
          <button className="la-link" onClick={()=>go({type:'series',mode:'history'})}>看成片</button></div>
        </div>
      </section>
      <div className="la-board">
        <header className="la-bar">
          <div className="la-row">
            <h2>上新检查表</h2>
            <span className="la-count">{v?.total ?? '–'}</span>
          </div>
          <div className="la-row la-tools">
            <div className="la-find">
              <Search size={15} />
              <input
                ref={input}
                placeholder="搜索货号、商品名"
                aria-label="搜索货号、商品名"
                value={q.query}
                maxLength={180}
                onChange={(e) => change({ query: e.target.value })}
              />
              {q.query ? (
                <button aria-label="清空搜索" onClick={() => change({ query: '' })}>
                  <X size={14} />
                </button>
              ) : (
                <kbd>⌘ K</kbd>
              )}
            </div>
            <div className="la-filter">
              <ScanSearch size={15} />
              <select
                aria-label="筛选缺项"
                value={q.gap}
                onChange={(e) => change({ gap: e.target.value, filter: 'all' })}
              >
                <option value="">所有图文</option>
                {columns.map((c) => (
                  <option key={c.key} value={c.key}>
                    缺{c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>
        <div className="la-switch">
          {(['all', 'missing', 'review', 'ready'] as const).map((k) => (
            <button key={k} aria-pressed={q.filter === k} onClick={() => change({ filter: k })}>
              {k === 'all' ? '全部' : states[k]}
              <small>{v?.counts[k] ?? '–'}</small>
            </button>
          ))}
          <span className="grow" />
          {!!count && (
            <button
              className="la-link"
              onClick={() => multi(list.filter((r) => needImages(r).length))}
            >
              勾选本页缺图商品 <ArrowUpRight size={13} />
            </button>
          )}
        </div>
        <div ref={scroll} className="la-scroll" aria-busy={!v && !issue}>
          {issue || !v ? (
            <Loading issue={issue} retry={() => ui.refresh()}>
              正在核对商品图文
            </Loading>
          ) : !list.length ? (
            <div className="la-empty">
              <span>
                <NotebookTabs size={28} />
              </span>
              <h2>{vacant ? '从第一件商品开始' : '没有符合条件的商品'}</h2>
              <p>
                {vacant
                  ? '先填货号和名称，照片、价格和文案可以稍后补齐。已有定稿会按货号出现在这里。'
                  : '换个货号，或清除当前筛选。'}
              </p>
              <div className="la-row">
                {vacant ? (
                  <>
                    <button className="md-primary" onClick={() => go({ type: 'card' })}>
                      <Plus size={15} />
                      新建档案
                    </button>
                    <button
                      className="md-secondary"
                      onClick={() => go({ type: 'card', sample: true })}
                    >
                      用示例体验
                    </button>
                  </>
                ) : (
                  <button className="md-secondary" onClick={() => search(ALL)}>
                    查看全部
                  </button>
                )}
              </div>
            </div>
          ) : (
            <table className="la-grid" aria-label="商品上新检查表">
              <thead>
                <tr>
                  <th className="la-product">
                    <div className="la-row">
                      <Select
                        label="勾选本页"
                        checked={byPage}
                        part={!byPage && !!onPage}
                        toggle={page}
                      />
                      商品 / SKU
                    </div>
                  </th>
                  <th>方案价</th>
                  {columns.map((c) => (
                    <th key={c.key}>
                      <button
                        aria-label={'筛出缺' + c.label + '的商品'}
                        title={'筛出缺' + c.label + '的商品'}
                        aria-pressed={q.gap === c.key}
                        onClick={() => change({ gap: q.gap === c.key ? '' : c.key, filter: 'all' })}
                      >
                        {c.label}
                      </button>
                    </th>
                  ))}
                  <th>上新进度</th>
                  <th>
                    <span className="la-sr">操作</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const picked = rows.some((x) => x.unit === r.unit)
                  return (
                    <tr
                      key={r.unit}
                      data-select={picked}
                      data-active={focus === r.unit}
                      data-unit={r.unit}
                    >
                      <td className="la-product">
                        <div className="la-row">
                          <Select
                            label={'勾选 ' + r.sku}
                            checked={picked}
                            toggle={() => multi(toggle(rows, r))}
                          />
                          <button
                            className="la-product-name"
                            aria-label={'商品档案 ' + r.sku}
                            onClick={() => inspect(r, 'info')}
                          >
                            <strong title={r.name}>{r.name}</strong>
                            <small>{r.sku}</small>
                          </button>
                        </div>
                      </td>
                      <td>
                        <button
                          className="la-price"
                          title={
                            '方案价 · ' + (r.target ? '核价目标 ' + r.target : '可查看图文影响')
                          }
                          onClick={() => go({ type: 'revise', rows: [r], field: 'price' })}
                          aria-label={'修改价格 ' + r.sku}
                        >
                          {r.price || '设置'}
                          {r.target && r.target !== r.price && <CircleAlert size={13} />}
                        </button>
                      </td>
                      {r.cells.map((c) => (
                        <td key={c.key}>
                          <button
                            className={
                              'la-cell ' +
                              (c.picture ? 'with-image' : c.key.startsWith('@') ? 'text' : 'photo')
                            }
                            data-state={c.state}
                            title={c.issue || c.label + ' · ' + states[c.state]}
                            aria-label={r.sku + ' ' + c.label + ' ' + states[c.state]}
                            onClick={() => inspect(r, c.key)}
                          >
                            {c.picture ? (
                              <Thumb
                                plan={plan.id}
                                unit={r.unit}
                                value={c.picture}
                                alt={r.name + ' ' + c.label}
                              />
                            ) : c.state === 'review' ? (
                              <>
                                <CircleAlert size={16} />
                                核对
                              </>
                            ) : c.state === 'ready' ? (
                              <>
                                <Check size={14} />
                                已备
                              </>
                            ) : c.key.startsWith('@') ? (
                              <>
                                <Plus size={14} />
                                补充
                              </>
                            ) : (
                              <>
                                <ImagePlus size={16} />
                                补图
                              </>
                            )}
                          </button>
                        </td>
                      ))}
                      <td>
                        <button
                          className="la-progress"
                          data-state={r.state}
                          onClick={() => inspect(r, missing(r)[0]?.key)}
                          title={
                            r.notices.join(' · ') ||
                            missing(r)
                              .map((c) => c.label)
                              .join('、') ||
                            '全部已齐'
                          }
                        >
                          <span>
                            {r.state === 'ready' ? (
                              <>
                                <CircleCheck size={14} />
                                已齐
                              </>
                            ) : r.state === 'review' ? (
                              <>
                                <CircleAlert size={14} />
                                待核对
                              </>
                            ) : (
                              <>缺 {missing(r).length} 项</>
                            )}
                          </span>
                          <span className="la-bars">
                            {r.cells.map((c) => (
                              <i key={c.key} data-state={c.state} />
                            ))}
                          </span>
                        </button>
                      </td>
                      <td>
                        <button
                          className="la-open"
                          aria-label={'打开 ' + r.sku}
                          onClick={() => inspect(r)}
                        >
                          <ChevronRight size={17} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        {v && v.total > 30 && (
          <nav className="la-pages">
            <button
              aria-label="上一页"
              disabled={!v.offset}
              onClick={() => change({ offset: v.offset - 30 })}
            >
              <ChevronLeft size={15} />
            </button>
            {v.offset + 1} – {v.offset + v.rows.length} / {v.total}{' '}
            <button
              aria-label="下一页"
              disabled={v.offset + v.rows.length >= v.total}
              onClick={() => change({ offset: v.offset + 30 })}
            >
              <ChevronRight size={15} />
            </button>
          </nav>
        )}
      </div>
      {show && visible && (
        <div className="la-selection">
          <div className="la-row between">
            <h3>已选商品</h3>
            <button onClick={() => browse(false)} aria-label="收起已选商品">
              <X size={16} />
            </button>
          </div>
          {rows.map((r) => (
            <div className="la-row" key={r.unit}>
              <button className="la-link" onClick={() => inspect(r)}>
                {r.sku} · {r.name}
              </button>
              <small>{states[r.state]}</small>
              <button aria-label={'移除 ' + r.sku} onClick={() => multi(toggle(rows, r))}>
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      <footer className="la-actions">
        {visible ? (
          <>
            <button className="la-selected" onClick={() => browse(!show)}>
              已选 {selected} 件 <ArrowUp size={13} />
            </button>
            <button className="la-link la-clear" onClick={() => multi([])}>
              清空
            </button>
            <span className="la-foot-note">
              {selected > onPage ? `含 ${selected - onPage} 件不在本页 · ` : ''}
              {needs
                ? '缺 ' + needs + ' 张图'
                : checked
                  ? checked + ' 件待核对'
                  : full
                    ? '已满足方案要求'
                    : '还有图文缺项'}
            </span>
          </>
        ) : (
          <p className="la-foot-note">勾选商品后，可批量补图、改稿或交付</p>
        )}
        <span className="grow" />
        <button
          className="md-secondary la-book"
          aria-label="商品核价"
          title="查看核价目标"
          onClick={() =>
            ui.open({
              view: 'pricing',
              fromLaunch: true,
              launchPlan: plan.id,
              priceQuery: selected === 1 ? rows[0].sku : undefined,
            })
          }
        >
          <BadgeJapaneseYen size={16} />
          <span>商品核价</span>
        </button>
        <button
          className="md-secondary"
          aria-label="联动改稿"
          disabled={!visible}
          onClick={() => go({ type: 'revise', rows })}
        >
          <PencilLine size={15} />
          联动改稿
        </button>
        <button
          className={needs ? 'md-primary' : 'md-soft'}
          aria-label="批量补图"
          disabled={!needs}
          onClick={() => trial()}
        >
          <Sparkles size={16} />
          批量补图
        </button>
        <button
          className={needs ? 'md-secondary' : 'md-primary'}
          aria-label="检查交付"
          disabled={!visible}
          onClick={() => go({ type: 'prepare', rows })}
        >
          <PackageOpen size={16} />
          检查交付
        </button>
      </footer>
    </main>
  )
}
