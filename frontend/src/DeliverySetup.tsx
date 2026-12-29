import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  LoaderCircle,
  PackageCheck,
  Search,
} from 'lucide-react'
import { nextId } from './desk'
import { StudioError } from './api'
import { roleName } from './finalOrder'
import { errMsg } from './studio'
import {
  approvedCandidates,
  templateApi,
  type SelectionCandidate,
  type SelectionDetail,
} from './templates'
import {
  deliveryApi,
  frameWarning,
  planKey,
  readDraft,
  resolution,
  settingsSchema,
  skuGroup,
  stale,
  starter,
  finalSizes,
  uncertain,
  type Delivery,
  type Settings,
  type Start,
} from './delivery'
import { FitIcon, Notice, PanelTabs, Pending, Picture, Thumb, type Pane } from './DeliveryMedia'
import { DeliveryOptions } from './DeliveryOptions'

type Props = {
  start: Start
  lock: (v: boolean) => void
  checked: (id: string, prev: Start, job?: Delivery) => void
  sources: () => void
  catalog: () => void
  finals?: () => void
  selection: (id: string, focus?: string) => void
}

export function DeliverySetup(props: Props) {
  const uid = props.start.selection
  const [loaded, load] = useState<SelectionDetail>()
  const [issue, fail] = useState('')
  const [expired, expire] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    load(undefined)
    expire(false)
    fail('')
    templateApi
      .selection(uid)
      .then((sel) => {
        if (live) load(sel)
      })
      .catch((e) => {
        if (live) {
          expire(e instanceof StudioError && e.code === 'FINAL_STALE')
          fail(errMsg(e))
        }
      })
    return () => {
      live = false
    }
  }, [uid, attempt])
  if (issue)
    return (
      <div className="dl-center">
        <Notice retry={() => retry(attempt + 1)}>{issue}</Notice>
        {expired && props.finals
          ? <button className="md-primary" onClick={props.finals}>回商品定稿复核</button>
          : <button className="md-soft" onClick={props.catalog}>回商品中心</button>}
        <button className="md-secondary" onClick={props.sources}>
          返回批次列表
        </button>
      </div>
    )
  if (!loaded) return <Pending text="正在载入通过稿" />
  if (!approvedCandidates(loaded.candidates).length)
    return (
      <div className="dl-center">
        <CheckCheck size={30} />
        <h3>这个批次还没有有效通过稿</h3>
        <p>请先核对图片并标记「通过」。改过的稿件需要重新确认。</p>
        <button className="md-primary" onClick={() => props.selection(uid)}>
          去选稿
        </button>
        <button className="md-tertiary" onClick={props.sources}>
          换个批次
        </button>
      </div>
    )
  return <EditPlan key={loaded.id + ':' + loaded.revision} {...props} batch={loaded} />
}

function EditPlan({
  batch,
  start,
  lock,
  sources,
  catalog,
  finals,
  selection,
  checked,
}: Props & { batch: SelectionDetail }) {
  const [prior] = useState(() => readDraft(batch.id, batch.revision))
  const approved = useMemo(() => approvedCandidates(batch.candidates), [batch])
  const old = start.revision !== undefined && start.revision !== batch.revision
  const order = batch.final_positions
  const role = (c:SelectionCandidate) => order ? roleName(order[c.index-1]-1) : c.shot
  const selected = order ? undefined : start.ids ?? (start.revision || start.settings ? undefined : prior?.ids)
  const [picked, pick] = useState(
    () => new Set(approved.filter((c) => (order || (selected ? selected.includes(c.id) : !old))).map((c) => c.id)),
  )
  const [plan, update] = useState<Settings>(() => start.settings || prior?.settings ||
    (order ? {...starter, targets:finalSizes.slice(0,2)} : starter))
  const [focus, view] = useState(() => {
    const initial = start.focus || prior?.focus
    return (
      approved.find((c) => c.id === initial && picked.has(c.id))?.id ??
      approved.find((c) => picked.has(c.id))?.id ??
      approved[0].id
    )
  })
  const [number, target] = useState(0)
  const [query, search] = useState('')
  const [pane, change] = useState<Pane>('preview')
  const [notice, warn] = useState(
    order ? '' : old
      ? '选稿有更新，已重新读取。请核对本次范围。'
      : start.ids && start.ids.length !== picked.size
        ? '已移除失效的通过稿，请核对剩余选择。'
        : '',
  )
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [conflict, changed] = useState(false)
  const locked = useRef(false)
  const live = useRef(true)
  const left = useRef<HTMLDivElement>(null)
  const all = useRef<HTMLInputElement>(null)
  const rows = useMemo(
    () =>
      approved.filter((c) =>
        [c.product_name, c.sku_id, c.shot, c.price, role(c)]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
    [query, approved, order],
  )
  const groups = useMemo(() => {
    const grouped = new Map<string, SelectionCandidate[]>()
    rows.forEach((c) => {
      const key = skuGroup(c)
      const group = grouped.get(key)
      if (group) group.push(c)
      else grouped.set(key, [c])
    })
    return Array.from(grouped.values())
  }, [rows])
  const selectedRows = approved.filter((c) => picked.has(c.id))
  const count = selectedRows.length
  const products = new Set(selectedRows.map(skuGroup)).size
  const total = count * plan.targets.length
  const chosen = rows.filter((c) => picked.has(c.id)).length
  const shown = rows.length ? rows : approved
  const index = Math.max(
    0,
    shown.findIndex((v) => v.id === focus),
  )
  const current = shown[index]
  const spec = plan.targets[number] ?? plan.targets[0]
  const cautions = frameWarning(current, spec, plan)
  const cropped = plan.fit === 'cover' && current.width * spec.height !== current.height * spec.width
  const problem = settingsSchema.safeParse(plan).success
    ? ''
    : '单张上限请填 1 至 20000 的整数，或留空。'
  const issue = total > 1200 ? '一次最多 1200 张，请减少规格或分批交付。' : error
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (all.current) all.current.indeterminate = chosen > 0 && chosen < rows.length
  }, [chosen, rows])
  useEffect(() => {
    if (!settingsSchema.safeParse(plan).success) return
    try {
      sessionStorage.setItem(
        planKey(batch.id),
        JSON.stringify({
          revision: batch.revision,
          ids: Array.from(picked),
          focus,
          settings: plan,
        }),
      )
    } catch {
      /* The in-window form stays usable even when storage is unavailable. */
    }
  }, [batch.id, batch.revision, picked, focus, plan])
  useEffect(() => {
    const node = left.current?.querySelector<HTMLElement>('[data-shown="true"]')
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [current.id, pane])
  function setItems(items: SelectionCandidate[], value: boolean) {
    if (order) return
    const next = new Set(picked)
    items.forEach((c) => (value ? next.add(c.id) : next.delete(c.id)))
    pick(next)
    warn('')
  }
  async function submit() {
    if (!count || busy || problem || locked.current || total > 1200 || conflict) return
    locked.current = true
    wait(true)
    lock(true)
    fail('')
    const id = nextId()
    const ids = selectedRows.map((v) => v.id)
    const previous = {
      selection: batch.id,
      revision: batch.revision,
      ids,
      settings: plan,
      focus: current.id,
    }
    try {
      const job = await deliveryApi.create(id, batch.id, batch.revision, ids, plan)
      if (live.current) checked(id, previous, job)
    } catch (e) {
      if (!live.current) return
      if (uncertain(e)) checked(id, previous)
      else {
        fail(errMsg(e))
        changed(stale(e))
      }
    } finally {
      locked.current = false
      if (live.current) {
        wait(false)
        lock(false)
      }
    }
  }
  return (
    <>
      <PanelTabs pane={pane} show={change} first={'通过稿 ' + count} last="规格设置" />
      <div className="dl-work">
        <aside className={'dl-list' + (pane === 'list' ? ' is-visible' : '')} aria-label="本次通过稿">
          <button className="dl-batch-name" disabled={busy} onClick={order ? finals : sources} title={order?'调整定稿顺序':'切换选稿批次'}>
            <span>
              <small>{order?'商品定稿':'选稿批次'}</small>
              <b>{batch.name}</b>
            </span>
            <ChevronDown size={16} />
          </button>
          {approved.length > 5 && (
            <label className="dl-search">
              <Search size={14} />
              <input
                type="search"
                aria-label="查找通过稿"
                placeholder="商品、SKU 或镜头"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          )}
          <div className="dl-all">
            {order ? <span className="dl-final-info"><CheckCheck size={15}/>按定稿顺序交付</span> :
            <label className="dl-check">
              <input
                type="checkbox"
                ref={all}
                disabled={!rows.length || busy}
                checked={!!rows.length && chosen === rows.length}
                onChange={(e) => setItems(rows, e.target.checked)}
              />
              {query ? '全选结果' : '全部通过稿'}
            </label>}
            <small>
              {chosen} / {rows.length}
            </small>
          </div>
          <div ref={left} className="dl-source-rows">
            {!rows.length && <p className="dl-no-match">没有匹配的通过稿</p>}
            {groups.map((g) => {
              const selected = g.every((c) => picked.has(c.id))
              return (
                <div key={skuGroup(g[0])} className="dl-family">
                  {!order && g.length > 1 && (
                    <button
                      className="dl-group-pick"
                      disabled={busy}
                      onClick={() => setItems(g, !selected)}
                    >
                      <span>
                        {g[0].sku_id || '同一商品'} · {g.length} 张
                      </span>
                      <b>{selected ? '取消整组' : '选择整组'}</b>
                    </button>
                  )}
                  {g.map((c) => (
                    <div key={c.id} data-shown={c.id === current.id} className="dl-source">
                      <button
                        className="dl-source-main"
                        aria-pressed={c.id === current.id}
                        title={[c.sku_id, c.product_name, role(c)].filter(Boolean).join(' · ')}
                        onClick={() => {
                          view(c.id)
                          change('preview')
                        }}
                      >
                        <Thumb item={c} />
                        <span>
                          <b>{c.product_name || c.sku_id || '成片 ' + c.index}</b>
                          <small>
                            {[c.sku_id, c.price].filter(Boolean).join(' · ') ||
                              c.width + ' × ' + c.height}
                          </small>
                          <small>{role(c) || c.media_name || '原图'}</small>
                        </span>
                      </button>
                      {!order && <input
                        type="checkbox"
                        aria-label={'交付第 ' + c.index + ' 张'}
                        checked={picked.has(c.id)}
                        disabled={busy}
                        onChange={(e) => setItems([c], e.target.checked)}
                      />}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
          <button
            className="dl-list-back"
            disabled={busy}
            onClick={() => order && finals ? finals() : batch.source_kind === 'catalog' ? catalog() : selection(batch.id, current.id)}
          >
            <ArrowLeft size={14} />
            {order?'返回商品定稿':batch.source_kind === 'catalog' ? '返回商品中心' : '返回选稿'}
          </button>
        </aside>
        <Picture
          url={current.file_url}
          rev={current.sha256}
          title={current.product_name || current.sku_id || '通过稿'}
          description={[current.sku_id, role(current), current.width + ' × ' + current.height + ' px']
            .filter(Boolean)
            .join(' · ')}
          size={spec}
          previous={() => view(shown[index - 1].id)}
          next={() => view(shown[index + 1].id)}
          index={index}
          count={shown.length}
          setting={{ image: current, options: plan }}
          mobile={pane === 'preview'}
          below={
            <>
              <div className="dl-size-tabs">
                {plan.targets.map((t, i) => (
                  <button
                    key={i}
                    title={t.name + ' · ' + resolution(t)}
                    onClick={() => target(i)}
                    aria-pressed={i === number}
                  >
                    <FitIcon target={t} />
                    <span>{t.name}</span>
                  </button>
                ))}
              </div>
              <div className="dl-help">
                {!picked.has(current.id) ? (
                  <>
                    <CircleAlert size={14} />
                    当前预览未勾选
                    <button className="dl-link" onClick={() => setItems([current], true)}>
                      加入交付
                    </button>
                  </>
                ) : cautions.length ? (
                  <>
                    <CircleAlert size={14} />
                    {cautions.join(' · ')}
                    {cropped && (
                      <button className="dl-link" onClick={() => update({ ...plan, fit: 'contain' })}>
                        恢复完整画面
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <CheckCheck size={14} />
                    保留完整画面
                  </>
                )}
              </div>
            </>
          }
        />
        <DeliveryOptions
          ordered={!!order}
          plan={plan}
          patch={(delta) => {
            update({ ...plan, ...delta })
            fail('')
          }}
          active={number}
          focus={target}
          alert={problem}
          mobile={pane === 'options'}
        />
      </div>
      {notice && (
        <div className="dl-note">
          {notice}
          <button onClick={() => warn('')}>知道了</button>
        </div>
      )}
      {(issue || problem) && (
        <Notice>
          {issue || problem}
          {conflict && (order && finals ? <button onClick={finals}>回商品定稿复核</button> : batch.source_kind === 'catalog' ? <button onClick={catalog}>返回商品中心</button> :
            <button onClick={() => selection(batch.id, current.id)}>返回选稿同步</button>)}
        </Notice>
      )}
      <footer className="dl-footer">
        <PackageCheck size={21} />
        <div>
          <strong>
            {products} 件商品 · {count} 张 × {plan.targets.length} 种尺寸
          </strong>
          <small>
            共 {total} 张 {plan.format.toUpperCase()} · 按商品分包，附 CSV 清单
          </small>
        </div>
        <div className="grow" />
        <button
          className="md-primary"
          onClick={submit}
          disabled={!total || total > 1200 || !!problem || busy || conflict}
        >
          {busy && <LoaderCircle size={15} className="spin" />}检查 {total} 张<ArrowRight size={16} />
        </button>
      </footer>
      {busy && <div className="dl-shield" aria-hidden="true" />}
    </>
  )
}
