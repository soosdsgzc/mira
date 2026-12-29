import { useState } from 'react'
import { ArrowRight, Check, CircleAlert, Eye, FilePenLine, Layers3, ScanSearch } from 'lucide-react'
import { nextId } from '../desk'
import { api, type Change, type Diff, type Role, type Row } from './api'
import { Check as Pick, Drawer, Thumb, useDirty } from './Common'
import { SheetPreview } from './Publishing'
import { roles, scope, type Ui } from './model'

type Mutation = Diff['lines'][number]
type Revision = Diff['proposals'][number]
type Review = { request: string; body: Change; preview: Diff }
function Compare({ line: l, item, plan }: { line: Mutation; item: Revision; plan: string }) {
  const key = l.key.split('#')[0]
  const img = item.original.images[key]
  if (img)
    return (
      <div className="la-compare">
        <figure>
          <Thumb plan={plan} unit={item.unit} value={img} large alt={l.label + '原稿'} />
          <figcaption>原稿</figcaption>
        </figure>
        {!l.issue && (
          <figure>
            <Thumb
              plan={plan}
              unit={item.unit}
              value={item.edition.images[key]}
              large
              alt={l.label + '改稿'}
            />
            <figcaption>{l.selected ? '改稿' : '本项沿用'}</figcaption>
          </figure>
        )}
      </div>
    )
  const old = item.original.page,
    next = item.edition.page
  if (old && next) {
    const visible = old.blocks.filter((b) => !b.hidden)
    const block = visible.find((b) => l.key.includes(b.id)) || visible.find((b) => b.price)
    const changed = next.blocks.find((b) => b.id === block?.id)
    if (block && changed)
      return (
        <div className="la-compare">
          <figure>
            <SheetPreview page={old} b={block} />
            <figcaption>原稿</figcaption>
          </figure>
          {!l.issue && (
            <figure>
              <SheetPreview page={next} b={changed} />
              <figcaption>改稿</figcaption>
            </figure>
          )}
        </div>
      )
  }
  return null
}

export function Revise({ ui, rows, field: original }: { ui: Ui; rows: Row[]; field?: Role }) {
  const [field, pick] = useState<Role>(original || 'price')
  const [value, fill] = useState('')
  const [proof, apply] = useState<Review>()
  const [ok, acknowledge] = useState(false)
  const [zoom, open] = useState<string>()
  const [kept, keep] = useState(rows.map((r) => r.unit))
  const targets = rows.filter((r) => kept.includes(r.unit))
  const single = targets.length === 1 ? targets[0] : undefined
  const { plan } = ui
  const report = proof?.preview
  const manual = report?.lines.filter((x) => x.issue).length || 0
  const edits = report?.lines.filter((l) => l.selected).length || 0
  const skipped = proof?.body.exclude.length || 0
  const needsAck = !!(manual || skipped)
  const unchanged = !!report && report.proposals.every((p) => p.before === p.after) && !edits
  useDirty(ui, !!value.trim() || !!proof)
  function reset() {
    apply(undefined)
    acknowledge(false)
    open(undefined)
  }
  function preview(exclude: string[] = []) {
    if (!value.trim() || !targets.length) return
    void ui.act(async () => {
      const body = { ...scope(plan, targets), field, value, exclude }
      const r = await api.diff(body)
      apply({ body, preview: r, request: nextId() })
      acknowledge(false)
    })
  }
  function toggle(line: Mutation) {
    if (!proof) return
    const skip = proof.body.exclude
    preview(line.selected ? [...skip, line.id] : skip.filter((s) => s !== line.id))
  }
  function commit() {
    if (!proof || ui.busy || unchanged || (needsAck && !ok)) return
    void ui.act(async () => {
      await api.apply(proof.body, proof.preview.proof, proof.request)
      ui.refresh()
      ui.go()
      ui.tell('已另存 ' + targets.length + ' 件商品，联动修改 ' + edits + ' 处。可在版本中找回原稿')
    })
  }
  return (
    <Drawer
      section={!!proof}
      title="图文联动改稿"
      ui={ui}
      wide
      overline={plan.scheme.name + '  /  ' + targets.length + ' 件商品'}
      notice={
        needsAck && (
          <label className="la-box la-hint warn la-ack">
            <input
              aria-label="已核对保留项"
              type="checkbox"
              checked={ok}
              onChange={(e) => acknowledge(e.target.checked)}
            />
            已核对保留项和图片，未勾选的内容保持原样
          </label>
        )
      }
      footer={
        <>
          <button
            disabled={ui.busy}
            className="md-secondary"
            onClick={() => (proof ? reset() : ui.back())}
          >
            {proof ? '返回修改' : '取消'}
          </button>
          <span className="grow" />
          {proof ? (
            <button
              className="md-primary"
              onClick={commit}
              disabled={ui.busy || (needsAck && !ok) || unchanged}
            >
              <Check size={16} />
              确认另存副本
            </button>
          ) : (
            <button
              className="md-primary"
              disabled={ui.busy || !value.trim() || !targets.length}
              onClick={() => preview()}
            >
              <ScanSearch size={16} />
              {ui.busy ? '正在核对' : '查看影响'}
            </button>
          )}
        </>
      }
    >
      <div className="la-form">
        {!report ? (
          <>
            <h3>需要改什么</h3>
            <nav className="la-tabs secondary">
              {(Object.keys(roles) as Role[]).map((k) => (
                <button
                  key={k}
                  aria-pressed={field === k}
                  onClick={() => {
                    pick(k)
                    fill('')
                  }}
                >
                  {roles[k]}
                </button>
              ))}
            </nav>
            <div className="la-hint">
              在「{plan.scheme.name}
              」内另存新版本，保留原稿、其他店铺和已交付的文件。核价目标单独维护。
            </div>
            <label>
              新{roles[field]}
              <input
                value={value}
                maxLength={field === 'price' ? 32 : field === 'title' ? 120 : 300}
                onChange={(e) => fill(e.target.value)}
                placeholder={field === 'price' ? '如 149.00' : '输入新的' + roles[field]}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) preview()
                }}
              />
            </label>
            {single?.target && field === 'price' && (
              <button className="la-next" onClick={() => fill(single.target)}>
                <span>套用核价目标</span>
                {single.target}
                <ArrowRight size={15} />
              </button>
            )}
            <div className="la-row between">
              <h3>修改范围</h3>
              <small>将按同一新值修改</small>
            </div>
            <div className="la-sublist">
              {rows.map((r) => (
                <label className="la-row la-subitem" key={r.unit}>
                  <Pick
                    label={'修改 ' + r.sku}
                    checked={kept.includes(r.unit)}
                    toggle={() =>
                      keep(
                        kept.includes(r.unit)
                          ? kept.filter((x) => x !== r.unit)
                          : [...kept, r.unit],
                      )
                    }
                  />
                  {r.cover && <Thumb plan={plan.id} unit={r.unit} value={r.cover} />}
                  <span>
                    <strong>{r.name}</strong>
                    <small>{r.sku}</small>
                  </span>
                  {field === 'price' && <b>{r.price || '未设价'}</b>}
                </label>
              ))}
            </div>
            <p>只改能明确对应旧值的内容。已印在包装或图片上的数字需要逐张看图确认。</p>
          </>
        ) : (
          <>
            <div className="la-impact">
              <FilePenLine size={19} />
              <span>
                {roles[field]}改为 <strong>{report.proposals[0].after}</strong>
              </span>
            </div>
            <div className="la-stats">
              <span>
                <b>{edits}</b>处联动
              </span>
              <span>
                <b>{skipped}</b>处沿用
              </span>
              <span>
                <b>{manual}</b>处人工核对
              </span>
            </div>
            {unchanged && <p className="la-hint">内容与当前方案一致，无需保存副本。</p>}
            {report.proposals.map((p) => {
              const lines = report.lines.filter((x) => x.unit === p.unit)
              return (
                <section key={p.unit} className="la-revise-group">
                  <div className="la-row between wrap">
                    <strong>{p.sku}</strong>
                    <span className="la-row">
                      <small>{p.before || '未设置'}</small>
                      <ArrowRight size={13} />
                      {p.after}
                    </span>
                  </div>
                  {lines.length === 0 && <p>只修改方案{roles[field]}，未找到关联内容。</p>}
                  {lines.map((l) => (
                    <div
                      key={l.id}
                      className="la-diff"
                      data-state={l.issue ? 'review' : l.selected ? 'active' : 'skipped'}
                    >
                      <div className="la-row">
                        {l.issue ? (
                          <CircleAlert size={16} />
                        ) : (
                          <Pick
                            label={l.label + ' ' + l.sku}
                            checked={l.selected}
                            disabled={ui.busy}
                            toggle={() => toggle(l)}
                          />
                        )}
                        <strong>{l.label}</strong>
                        <span className="grow" />
                        {l.section !== 'copy' && (
                          <button
                            className="la-link"
                            onClick={() => open(l.id === zoom ? undefined : l.id)}
                          >
                            <Eye size={14} />
                            {l.id === zoom ? '收起' : l.issue ? '看图' : '对照'}
                          </button>
                        )}
                      </div>
                      {l.issue ? (
                        <p>
                          {l.issue}
                          {l.before ? ' · ' + l.before : ''}
                        </p>
                      ) : (
                        <div className="la-row wrap">
                          <span>{l.before}</span>
                          <ArrowRight size={14} />
                          <strong>{l.selected ? l.after : '沿用原值'}</strong>
                        </div>
                      )}
                      {l.id === zoom && <Compare line={l} item={p} plan={plan.id} />}
                    </div>
                  ))}
                </section>
              )
            })}
            {!needsAck && !unchanged && (
              <p className="la-row">
                <Layers3 size={15} />
                保存后可以返回商品档案查看原版本。
              </p>
            )}
          </>
        )}
      </div>
    </Drawer>
  )
}
