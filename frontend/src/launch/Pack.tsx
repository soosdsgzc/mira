import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Download,
  FileText,
  FolderArchive,
  History,
  Images,
  Info,
  ListChecks,
  PackageCheck,
  PackageOpen,
  ShieldCheck,
  Square,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { localTime, nextId, sizeText } from '../desk'
import { deliveryApi, jobLabel } from '../delivery'
import { errMsg } from '../studio'
import { api, type Mode, type Package, type Row } from './api'
import { Drawer, Loading, Thumb } from './Common'
import {
  active,
  complete,
  dataSrc,
  missing,
  operations,
  packageMode,
  scope,
  states,
  type Ui,
} from './model'

function ArchivesList({ ui, tab }: { ui: Ui; tab: 'packs' | 'runs' }) {
  const p = ui.plan
  const packs = useRead(tab === 'packs' ? p.id : '', () => api.history(p.id))
  const tasks = useRead(tab === 'runs' ? p.id : '', () => api.runs(p.id))
  if (tab === 'runs') {
    if (!tasks.data) return <Loading issue={tasks.issue} retry={tasks.retry} />
    if (!tasks.data.length)
      return (
        <div className="la-empty">
          <ListChecks size={25} />
          <h3>还没有补图任务</h3>
          <p>勾选检查表里的商品，输入补图要求后预览任务。</p>
        </div>
      )
    return (
      <div className="la-stack">
        {tasks.data.map((v) => (
          <button key={v.id} className="la-log" onClick={() => ui.go({ type: 'run', id: v.id })}>
            <ListChecks size={19} />
            <span>
              <strong>{v.name}</strong>
              <small>
                {localTime(v.updated)} ·{' '}
                {v.method === 'local' ? '本机' : v.mode === 'mock' ? '模拟' : 'AI'} · 通过{' '}
                {v.passed}/{v.total}
              </small>
            </span>
            <em>
              {v.cancelled
                ? '已停止'
                : complete(v)
                  ? '已完成'
                  : v.running
                    ? '查看进度'
                    : v.waiting
                      ? v.waiting + ' 张待选稿'
                      : v.failed
                        ? '需处理'
                        : '待制作'}
            </em>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    )
  }
  if (!packs.data) return <Loading issue={packs.issue} retry={packs.retry} />
  if (!packs.data.length)
    return (
      <div className="la-empty">
        <FolderArchive size={26} />
        <h3>还没有交付包</h3>
        <p>选中内容已齐的商品，点击「检查交付」开始核对。</p>
      </div>
    )
  return (
    <div className="la-stack">
      {packs.data.map((j) => (
        <div className="la-row la-log" key={j.id}>
          <button className="la-log-main" onClick={() => ui.go({ type: 'pack', id: j.id })}>
            <PackageOpen size={19} />
            <span>
              <strong>
                {j.mode === 'delta' ? '仅交变化' : j.mode === 'full' ? '完整包' : j.name}
                {j.mode ? ' · ' + j.products + ' 件' : ''}
              </strong>
              <small>
                {localTime(j.updated)} ·{' '}
                {j.file ? j.included + ' 个内容文件 · ' + sizeText(j.file.size) : j.total + ' 项'}
              </small>
            </span>
            <em>{jobLabel[j.status]}</em>
            <ChevronRight size={15} />
          </button>
          {j.file && (
            <button
              className="md-icon"
              disabled={ui.busy}
              aria-label={
                '下载' +
                (j.mode === 'delta' ? '补发' : '完整') +
                '包 ' +
                j.name +
                ' ' +
                localTime(j.updated)
              }
              onClick={() => ui.act(async () => ui.tell(await deliveryApi.save(j.file!)))}
            >
              <Download size={16} />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
export function Archives({ ui, initial }: { ui: Ui; initial: 'packs' | 'runs' }) {
  const [tab, change] = useState(initial)
  return (
    <Drawer
      section={tab}
      title="上新记录"
      overline={ui.plan.scheme.name}
      ui={ui}
      footer={
        <>
          <p className="la-foot-note">记录按店铺方案保存在本机</p>
          <span className="grow" />
          <button className="md-secondary" onClick={ui.back}>
            返回检查表
          </button>
        </>
      }
    >
      <nav className="la-tabs">
        <button aria-pressed={tab === 'packs'} onClick={() => change('packs')}>
          交付记录
        </button>
        <button aria-pressed={tab === 'runs'} onClick={() => change('runs')}>
          补图任务
        </button>
      </nav>
      <ArchivesList ui={ui} tab={tab} />
    </Drawer>
  )
}

export function Prepare({ ui, rows }: { ui: Ui; rows: Row[] }) {
  const plan = ui.plan
  const s = plan.scheme
  const done = rows.filter((r) => r.state === 'ready')
  const [request] = useState(nextId)
  const [limited, agree] = useState(false)
  const blocked = done.length < rows.length
  function begin() {
    if (blocked && !limited) return
    void ui.act(async () => {
      const job = await api.prepare(scope(plan, done), request)
      ui.go({ type: 'pack', id: job.id })
      ui.refresh()
    })
  }
  return (
    <Drawer
      ui={ui}
      title="检查交付"
      overline={s.name + '  /  ' + s.language}
      footer={
        <>
          <button className="md-secondary" onClick={ui.back}>
            返回
          </button>
          <span className="grow" />
          <button
            className="md-primary"
            onClick={begin}
            disabled={!done.length || ui.busy || (blocked && !limited)}
          >
            生成核对清单
            <ArrowRight size={15} />
          </button>
        </>
      }
    >
      <div className="la-form">
        <div className="la-impact">
          <PackageCheck size={21} />
          <span>
            已齐{' '}
            <strong>
              {done.length} / {rows.length} 件
            </strong>
          </span>
        </div>
        <div className="la-summary">
          <p>每件商品</p>
          <span>
            {s.slots.length} 个图位 × {s.sizes.targets.length} 种尺寸
            {s.sections.length ? ' · 详情页' : ''}
            {s.copy_required ? ' · 上架文案' : ''}
          </span>
          <p>输出规格</p>
          <span>
            {s.sizes.targets.map((t) => t.width + ' × ' + t.height).join('、')} ·{' '}
            {s.sizes.format.toUpperCase()}
          </span>
          <p>对比基准</p>
          <span>{done.filter((r) => r.previous).length} 件有上次交付记录</span>
        </div>
        <p>先在本机排版、检查文件并与各货号上一次成功交付对比，核对后再选择完整包或仅交变化。</p>
        <div className="la-stack">
          {[...rows]
            .sort((a, b) => Number(a.state === 'ready') - Number(b.state === 'ready'))
            .map((r) => (
              <button
                className="la-log"
                key={r.unit}
                onClick={() => ui.go({ type: 'product', unit: r.unit, tab: missing(r)[0]?.key })}
              >
                {r.cover ? (
                  <Thumb plan={plan.id} unit={r.unit} value={r.cover} />
                ) : (
                  <Images size={19} />
                )}
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {r.sku} ·{' '}
                    {missing(r).length
                      ? '缺' +
                        missing(r)
                          .map((c) => c.label)
                          .join('、')
                      : r.notices[0] || (r.previous ? '有历史版本' : '首次交付')}
                  </small>
                </span>
                <em data-state={r.state}>{states[r.state]}</em>
                <ChevronRight size={14} />
              </button>
            ))}
        </div>
        {blocked &&
          (done.length ? (
            <label className="la-box la-hint warn">
              <input type="checkbox" checked={limited} onChange={(e) => agree(e.target.checked)} />
              本次只交付已齐的 {done.length} 件，其余商品稍后处理
            </label>
          ) : (
            <p className="la-hint warn">还有缺项或待核对的内容，点商品查看并保存。</p>
          ))}
      </div>
    </Drawer>
  )
}

function FilePreview({ v, index }: { v: Package; index: number }) {
  const preview = useRef<HTMLDivElement>(null)
  const item = v.items[index]
  const hidden = item.change === 'remove'
  const reused =
    v.status === 'succeeded' && v.mode === 'delta' && ['same', 'move'].includes(item.change)
  const query = useRead(hidden ? '' : v.id + ':' + v.status + ':' + index, () =>
    api.sample(v.id, index),
  )
  function showPreview() {
    const row = preview.current?.parentElement
    const pane = row?.closest('.la-pane')
    if (!row || !pane) return
    row.scrollIntoView?.({ block: row.offsetHeight > pane.clientHeight ? 'start' : 'nearest' })
  }
  useLayoutEffect(() => {
    if (hidden || query.data?.text || query.issue) showPreview()
  }, [hidden, query.data?.text, query.issue])
  return (
    <div className="la-preview" ref={preview}>
      {reused && (
        <p className="la-hint">
          {item.change === 'move' ? '按清单调整原文件名称或顺序。' : '继续沿用这份文件。'}
          预览来自历史交付包，本次补发未重复打包。
        </p>
      )}
      {hidden ? (
        <p className="la-hint">清单建议移除旧文件，程序不会删除它。</p>
      ) : query.data?.image ? (
        <img
          src={dataSrc(query.data.image.jpeg)}
          alt={item.sku + ' ' + item.title}
          onLoad={showPreview}
        />
      ) : query.data?.text ? (
        <pre>{query.data.text}</pre>
      ) : (
        <Loading issue={query.issue} retry={query.retry}>
          正在核对文件
        </Loading>
      )}
      <small>
        {item.path} · {item.width ? item.width + ' × ' + item.height + ' · ' : ''}
        {sizeText(item.size)}
      </small>
      {item.previous_path && item.previous_path !== item.path && (
        <small>原路径 {item.previous_path}</small>
      )}
    </div>
  )
}

export function Pack({ ui, id }: { ui: Ui; id: string }) {
  const r = useRead(id, () => api.pack(id))
  return r.data ? (
    <CheckPack ui={ui} initial={r.data} />
  ) : (
    <Drawer ui={ui} title="上新交付">
      <Loading issue={r.issue} retry={r.retry} />
    </Drawer>
  )
}
type Filter = 'all' | 'change' | 'flags'
export function payloadCount(v: Package, m: Mode) {
  return v.items.filter((item) =>
    m === 'delta' ? item.change === 'replace' || item.change === 'add' : item.change !== 'remove',
  ).length
}

function CheckPack({ ui, initial }: { ui: Ui; initial: Package }) {
  const [v, set] = useState(initial)
  const [choice, choose] = useState<Mode>()
  const [ok, ack] = useState(false)
  const [issue, fail] = useState('')
  const [scope, view] = useState<Filter>('all')
  const [open, reveal] = useState(-1)
  const [stop, ask] = useState(false)
  const m = choice || packageMode(v)
  const done = v.status === 'succeeded',
    ready = v.status === 'ready'
  const n = payloadCount(v, m)
  const same = v.items.filter((x) => x.change === 'same').length
  const delta = payloadCount(v, 'delta')
  const running = active(v)
  const flagged = v.items.filter((x) => x.flags.length && x.change !== 'remove').length
  function update(j: Package) {
    set(j)
    fail('')
    if (!active(j)) ui.refresh()
  }
  useEffect(() => {
    if (!running || issue || ui.busy) return
    let live = true
    const t = window.setTimeout(
      () =>
        api.pack(v.id).then(
          (data) => {
            if (live) update(data)
          },
          (e) => {
            if (live) fail(errMsg(e))
          },
        ),
      900,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [v, issue, running, ui.busy])
  function refresh() {
    void ui.act(async () => update(await api.pack(v.id)))
  }
  function cancel() {
    void ui.act(async () => {
      await api.stopPack(v.id)
      update(await api.pack(v.id))
      ask(false)
    })
  }
  function confirm() {
    void ui.act(async () => {
      await api.confirm(v, m, ok)
      update(await api.pack(v.id))
      reveal(-1)
    })
  }
  const canSend = !ui.busy && !v.stale && (!v.warning_count || ok) && !(m === 'delta' && !v.changed)
  const archive = () => ui.go({ type: 'history', tab: 'packs' })
  const filtered = v.items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        scope === 'all' ||
        (scope === 'flags'
          ? !!item.flags.length && item.change !== 'remove'
          : item.change !== 'same'),
    )
  return (
    <Drawer
      section={v.status}
      ui={ui}
      title={done ? '交付包已生成' : ready ? '核对交付内容' : jobLabel[v.status]}
      overline={v.name + '  /  ' + localTime(v.updated)}
      wide
      notice={
        ready &&
        !!v.warning_count && (
          <label className="la-box la-hint warn la-ack">
            <input
              aria-label="已核对交付提醒"
              type="checkbox"
              checked={ok}
              onChange={(e) => ack(e.target.checked)}
            />
            我已核对价格、画面和规格提醒，确认使用这些文件
          </label>
        )
      }
      footer={
        <>
          {stop && (ready || running) ? (
            <>
              <button className="md-secondary" onClick={() => ask(false)}>
                保留任务
              </button>
              <span className="grow" />
              <button className="md-primary" onClick={cancel} disabled={ui.busy}>
                确认停止
              </button>
            </>
          ) : (
            <>
              <button className="la-link" onClick={archive}>
                <History size={14} />
                交付记录
              </button>
              <span className="grow" />
              {(running || ready) && (
                <button className="la-link" onClick={() => ask(true)}>
                  <Square size={13} />
                  停止
                </button>
              )}
              {running ? (
                <button className="md-secondary" onClick={ui.back}>
                  后台处理
                </button>
              ) : done && v.file ? (
                <button
                  className="md-primary"
                  disabled={ui.busy}
                  onClick={() => ui.act(async () => ui.tell(await deliveryApi.save(v.file!)))}
                >
                  <Download size={16} />
                  下载 ZIP · {sizeText(v.file.size)}
                </button>
              ) : ready && !v.stale ? (
                <button className="md-primary" onClick={confirm} disabled={!canSend}>
                  <FolderArchive size={16} />
                  {m === 'full' ? '生成完整包' : n ? '仅补发 ' + n + ' 项' : '仅生成调整清单'}
                </button>
              ) : (
                <button className="md-secondary" onClick={ui.back}>
                  返回检查表
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="la-form">
        {running && (
          <>
            <Loading issue={issue} retry={refresh}>
              {jobLabel[v.status]} · {v.done} / {v.total}
            </Loading>
            <progress max={Math.max(v.total, 1)} value={v.done} />
            <p>保持映造运行即可继续处理，可以从上新记录查看进度。</p>
          </>
        )}
        {v.stale && (
          <div className="la-hint warn">
            商品、方案或对比版本已变化，请从检查表重新选择商品并核对。
          </div>
        )}
        {(v.error || v.status === 'cancelled' || v.status === 'interrupted') && (
          <p className="la-hint warn">{v.error || '本次操作已停止，之前的文件仍可下载。'}</p>
        )}
        {(done || ready) && (
          <>
            {done ? (
              <div className="la-impact">
                <CircleCheck size={23} />
                <span>
                  {m === 'full' ? '完整包' : '变化包'} · <strong>{v.included} 份内容</strong> 和 2
                  份清单说明
                </span>
              </div>
            ) : (
              <div className="la-method">
                {(['full', 'delta'] as const).map((k) => (
                  <button
                    key={k}
                    disabled={!v.changed && k === 'delta'}
                    aria-pressed={m === k}
                    onClick={() => choose(k)}
                  >
                    {k === 'full' ? <FolderArchive size={21} /> : <PackageOpen size={21} />}
                    <span>
                      <strong>{k === 'full' ? '完整包' : '仅交变化'}</strong>
                      <small>
                        {k === 'full'
                          ? v.total + ' 份内容'
                          : !v.changed
                            ? '无改动'
                            : delta
                              ? delta + ' 份变化文件'
                              : '只附调整清单'}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div className="la-stats">
              <span>
                <b>{v.total}</b>项内容
              </span>
              <span>
                <b>{v.changed}</b>项变化
              </span>
              <span>
                <b>{same}</b>项沿用
              </span>
            </div>
            <p className="la-row">
              <Info size={15} />
              {m === 'full' ? '含全部当前文件。' : '只含新增、替换的文件。'}
              改名、调序和移除会列在说明中，不会自动删除旧文件。
            </p>
            {!v.changed && <p className="la-hint">与上次交付一致，可以直接从记录下载旧包。</p>}
            <nav className="la-tabs secondary">
              {(['all', 'change', 'flags'] as const).map((k, i) => (
                <button
                  key={k}
                  aria-pressed={scope === k}
                  onClick={() => {
                    view(k)
                    reveal(-1)
                  }}
                >
                  {['全部', '有变化', '需核对'][i]}
                  <small>{[v.items.length, v.changed, flagged][i]}</small>
                </button>
              ))}
            </nav>
            <div className="la-files">
              {filtered.map(({ item: x, index: i }) => (
                <div key={i} data-open={open === i}>
                  <button
                    aria-label={x.sku + ' ' + x.title + ' ' + operations[x.change]}
                    aria-expanded={open === i}
                    disabled={v.stale}
                    onClick={() => reveal(open === i ? -1 : i)}
                  >
                    {x.kind === 'copy' ? <FileText size={16} /> : <Images size={16} />}
                    <span>
                      <strong>
                        {x.sku} · {x.title}
                      </strong>
                      <small>
                        {x.width ? x.width + ' × ' + x.height + ' · ' : ''}
                        {sizeText(x.size)}
                      </small>
                    </span>
                    {!!x.flags.length && x.change !== 'remove' && (
                      <CircleAlert className="la-warn" size={15} />
                    )}
                    <em data-change={x.change}>{operations[x.change]}</em>
                    <ChevronRight size={14} />
                  </button>
                  {x.change !== 'remove' && !!x.flags.length && <p>{x.flags.join(' · ')}</p>}
                  {open === i && <FilePreview v={v} index={i} />}
                </div>
              ))}
              {!filtered.length && (
                <div className="la-empty compact">
                  <Check size={17} />
                  <p>此项没有待处理的文件</p>
                </div>
              )}
            </div>
            {done && (
              <p className="la-row">
                <ShieldCheck size={15} />
                仅生成本地文件，未向店铺自动发布。
              </p>
            )}
          </>
        )}
      </div>
    </Drawer>
  )
}
