import { useState } from 'react'
import {
  ArrowRight,
  Bookmark,
  Check as Tick,
  ChevronDown,
  LockKeyhole,
  LoaderCircle,
  Plus,
  SlidersHorizontal,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import type { Plan, Row } from '../launch/api'
import { money, type Ui } from '../launch/model'
import { nextId } from '../desk'
import { series, type Style, type Cut, type Outline, type Preset } from './api'
import { ErrorLine, Loading, Modal, Picture, sections, short, type Space } from './shared'
import { styleName } from './StyleTools'
import { makeDesign, toggle } from './model'

type SelectProps = { plan: Plan; targets: string[]; set: (keys: string[]) => void }
export function Targets({ plan, targets, set }: SelectProps) {
  const all = sections(plan)
  return (
    <>
      <div className="sr-split">
        <strong>仅补空位</strong>
        <button
          className="la-link"
          onClick={() => set(targets.length === all.length ? [] : all.map((t) => t.key))}
        >
          {targets.length === all.length ? '清空选择' : '全部选择'}
        </button>
      </div>
      <div className="sr-tags">
        {all.map(({ key, label }) => (
          <button
            aria-pressed={targets.includes(key)}
            onClick={() => set(toggle(targets, key))}
            key={key}
          >
            {targets.includes(key) ? <Tick size={13} /> : <Plus size={13} />}
            {key.startsWith('@') && key !== '@copy' ? '详情 · ' : ''}
            {label}
          </button>
        ))}
      </div>
    </>
  )
}
type PresetProps = {
  ui: Ui
  name: string
  style: Style
  targets: string[]
  close: () => void
  apply: (p: Preset) => void
  saving: boolean
}
export function Presets({ ui, name, style, targets, close, apply, saving }: PresetProps) {
  const [title, rename] = useState(name)
  const [keys, choose] = useState(targets)
  const [creating, create] = useState(saving)
  const list = useRead(creating ? '' : 'list', () => series.listPresets())
  const available = sections(ui.plan)
  return (
    <Modal
      title={creating ? '存为整套样板' : '我的整套样板'}
      close={close}
      blocked={ui.busy}
      footer={
        <>
          <button disabled={ui.busy} className="md-secondary" onClick={close}>
            取消
          </button>
          {creating ? (
            <button
              className="md-primary"
              disabled={ui.busy || !title.trim() || !keys.length}
              onClick={() =>
                void ui.act(async () => {
                  const p = await series.preset(title.trim(), style, keys)
                  apply(p)
                  ui.tell('已存为整套样板')
                })
              }
            >
              确认保存
            </button>
          ) : (
            <button className="md-primary" onClick={() => create(true)}>
              <Bookmark size={14} />
              保存当前样式
            </button>
          )}
        </>
      }
    >
      <ErrorLine message={ui.error || list.issue} retry={list.issue ? list.retry : undefined} />
      {creating ? (
        <>
          <label className="sr-input">
            样板名称
            <input value={title} onChange={(e) => rename(e.target.value)} maxLength={50} />
          </label>
          <Targets plan={ui.plan} targets={keys} set={choose} />
          <p>
            保留构图、光影、字体、详情布局和文案顺序。各款单独取图、取价和读取商品文字，修边笔画只跟随原图。
          </p>
        </>
      ) : !list.data ? (
        !list.issue && <Loading>正在读取样板</Loading>
      ) : !list.data.length ? (
        <p>还没有样板。选好一版后可保存，下次换货号也能沿用。</p>
      ) : (
        <div className="sr-presets">
          {list.data.map((p) => {
            const valid = p.targets.filter((k) => available.some((a) => a.key === k))
            return (
              <button
                key={p.id}
                disabled={!valid.length}
                onClick={() => apply({ ...p, targets: valid })}
              >
                <i
                  style={{
                    background: 'linear-gradient(145deg,' + p.style.paper + ',' + p.style.accent + ')',
                  }}
                />
                <span>
                  <b>{p.name}</b>
                  <small>
                    {styleName(p.style)} · {short(p.updated)} · 匹配 {valid.length} / {p.targets.length}{' '}
                    项
                  </small>
                  <small>
                    {available
                      .filter((v) => valid.includes(v.key))
                      .map((v) => v.label)
                      .join('、') || '当前方案无对应图位'}
                  </small>
                </span>
                <ArrowRight size={15} />
              </button>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
type PreviewProps = {
  space: Space
  items: Row[]
  name: string
  style: Style
  targets: string[]
  cuts: Record<string, Cut>
  close: () => void
  edit: (name: string, targets: string[], rows: Row[]) => void
}
const pill = { make: '补做', keep: '沿用', missing: '缺资料', review: '需核对' }
function Counts({ lines, price }: { lines: Outline['lines']; price: number }) {
  const all = lines.flatMap((l) => l.changes.filter((c) => c.note !== '未选择'))
  return (
    <div className="sr-counts">
      {(Object.keys(pill) as (keyof typeof pill)[]).map((k) => (
        <span key={k} data-kind={k}>
          {pill[k]}
          <b>{all.filter((c) => c.status === k).length}</b>
        </span>
      ))}
      <span>
        本机制作<b>{money(price)}</b>
      </span>
    </div>
  )
}
export function Preview({ space, items, name, style, targets, cuts, close, edit }: PreviewProps) {
  const { ui } = space
  const [title, rename] = useState(name)
  const [keys, choose] = useState(targets)
  const [omit, exclude] = useState<string[]>([])
  const [known, remember] = useState<{ proof: string; id: string }>()
  const rows = items.filter((x) => !omit.includes(x.unit))
  const design = makeDesign(ui.plan, rows, title, style, keys, cuts)
  const result = useRead(
    rows.length && keys.length && title.trim() ? JSON.stringify(design) : '',
    () => series.outline(design),
    140,
  )
  const data = result.data
  const start = () =>
    void ui.act(async () => {
      if (!data) return
      const id = data.proof === known?.proof ? known.id : nextId()
      remember({ proof: data.proof, id })
      const project = await series.create(design, data.proof, id)
      edit(title, keys, rows)
      // Open a durable project even if the local service stops between creation and trial.
      try {
        if (project.status !== 'running' && !project.made)
          await series.start(project, [project.lines[0].unit])
      } finally {
        space.open(project.id)
        space.sync()
      }
    })
  const trial = data?.lines[0]
  return (
    <Modal
      title="确认整套制作清单"
      wide
      blocked={ui.busy}
      close={close}
      footer={
        <>
          <button
            className="md-secondary"
            disabled={ui.busy}
            onClick={() => {
              if (rows.length && keys.length && title.trim()) edit(title, keys, rows)
              close()
            }}
          >
            返回试样
          </button>
          <button
            className="md-primary"
            disabled={
              !data ||
              ui.busy ||
              !trial?.changes.some((c) => c.status === 'make' || c.note === '保留原稿')
            }
            onClick={start}
          >
            {ui.busy ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={15} />}
            确认并试做第 1 款
          </button>
        </>
      }
    >
      <div className="sr-split sr-name">
        <label>
          批次名称
          <input
            aria-label="批次名称"
            value={title}
            maxLength={50}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        <span className="sr-lock">
          <LockKeyhole size={13} />
          原稿保留 · {rows.length} 款
        </span>
      </div>
      <Targets plan={ui.plan} targets={keys} set={choose} />
      {style.scene_backdrop !== 'match' &&
        ui.plan.scheme.slots.some((s) => keys.includes(s.key) && s.kind === 'scene') && (
          <small>
            场景图单独使用{styleName({ ...style, set: style.scene_backdrop })}背景，沿用各款商品原图。
          </small>
        )}
      {omit.length > 0 && (
        <button className="la-link" onClick={() => exclude([])}>
          放回排除的 {omit.length} 款
        </button>
      )}
      <ErrorLine
        message={
          ui.error ||
          result.issue ||
          (!title.trim()
            ? '请填写批次名称'
            : !keys.length
              ? '请选择要补的内容'
              : !rows.length
                ? '请放回至少一款商品'
                : '')
        }
        retry={result.issue ? result.retry : undefined}
      />
      {data ? (
        <>
          <Counts lines={data.lines} price={data.estimate} />
          <div className="sr-list">
            {data.lines.map((l, i) => (
              <div key={l.unit} className="sr-proofrow">
                <div>
                  <b>{l.sku}</b>
                  <small>{l.name}</small>
                  {!i && <span className="sr-pill">先试这款</span>}
                </div>
                <div>
                  <div className="sr-matches">
                    {l.changes
                      .filter((c) => c.note !== '未选择')
                      .map((c) => (
                        <div key={c.key}>
                          {c.source && <Picture media={c.source} />}
                          <span>
                            {c.label}
                            <small data-kind={c.status}>
                              {pill[c.status]}
                              {c.note && c.note !== '保留原稿' ? ' · ' + c.note : ''}
                            </small>
                          </span>
                        </div>
                      ))}
                  </div>
                  <details>
                    <summary>
                      引用的商品资料 <ChevronDown size={13} />
                    </summary>
                    <p>
                      {l.fields.title || '未填标题'} · {l.fields.price || '未填售价'} ·{' '}
                      {l.fields.selling || '未填卖点'} · {l.fields.facts || '未填规格'}
                    </p>
                  </details>
                </div>
                <button
                  className="la-link"
                  disabled={ui.busy}
                  onClick={() => exclude([...omit, l.unit])}
                >
                  排除
                </button>
              </div>
            ))}
          </div>
          <p className="sr-hint">
            <SlidersHorizontal size={15} />
            只先试做 {trial?.sku}，确认效果再制作其余商品。缺资料的项目将留空。多尺寸会沿用同一稿件。
          </p>
        </>
      ) : (
        !!keys.length &&
        !!rows.length &&
        !!title.trim() &&
        !result.issue && <Loading>正在逐款核对原图和资料</Loading>
      )}
    </Modal>
  )
}
