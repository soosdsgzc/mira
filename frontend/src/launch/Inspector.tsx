import { useState } from 'react'
import {
  ArrowRightLeft,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CornerUpLeft,
  FileClock,
  ImagePlus,
  Layers3,
  Pencil,
  Plus,
  Save,
  Sparkles,
  X,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { localTime } from '../desk'
import { listing } from '../story'
import { api, type Art, type Edition, type Product, type Role } from './api'
import { Drawer, Loading, Thumb, useDirty } from './Common'
import { cover, medium, place, priorImages, refArt, roles, type Ui } from './model'
import { CopyForm, PageForm } from './Publishing'

export function Inspector({ ui, unit, tab }: { ui: Ui; unit: string; tab?: string }) {
  const { data, issue, retry } = useRead(ui.plan.id + unit, () => api.read(ui.plan.id, unit))
  return data ? (
    <Editor ui={ui} product={data} initial={tab} />
  ) : (
    <Drawer title="商品档案" ui={ui}>
      <Loading issue={issue} retry={retry} />
    </Drawer>
  )
}

export type EditProps = { ui: Ui; p: Product; d: Edition; write: (value: Partial<Edition>) => void }
function Editor({ ui, product: p, initial }: { ui: Ui; product: Product; initial?: string }) {
  const { row: r, plan, edition: base } = p
  const s = plan.scheme
  const [d, draft] = useState(base)
  const [tab, show] = useState(initial || 'info')
  const [selected, set] = useState(s.slots.find((v) => v.key === initial)?.key || 'main')
  const pane = ['info', '@copy', '@page', 'past'].includes(tab) ? tab : 'images'
  const [review, confirm] = useState(false)
  const changed = JSON.stringify(base) !== JSON.stringify(d)
  useDirty(ui, changed)
  const dirty = changed || !r.saved || !!r.notices.length
  const updated =
    !!r.saved && (['title', 'selling', 'price'] as const).some((k) => base[k] && d[k] !== base[k])
  function write(value: Partial<Edition>) {
    confirm(false)
    draft((v) => ({ ...v, ...value }))
  }
  function save() {
    if (!dirty || ui.busy) return
    void ui.act(async () => {
      if (!d.title.trim()) {
        show('info')
        throw Error('请填写本方案标题')
      }
      if (d.listing && !listing.safeParse(d.listing).success) {
        show('@copy')
        throw Error('请检查标题、描述、1–3 条卖点和 1–8 个关键词，不能为空')
      }
      if (updated && !review) {
        confirm(true)
        return
      }
      const saved = await api.save(p, d)
      ui.refresh(saved.row)
      ui.go()
      ui.tell(
        r.sku + ' 已保存至「' + s.name + '」' + (saved.row.state === 'ready' ? '，可准备交付' : ''),
      )
    })
  }
  const props = { ui, p, d, write }
  const tabs = [
    ['info', '档案'],
    ['images', '主副图'],
    ['@page', '详情页'],
    ['@copy', '文案'],
    ['past', '版本'],
  ]
  return (
    <Drawer
      title={r.name}
      ui={ui}
      section={pane}
      overline={r.sku + '  /  ' + s.name + '  ·  ' + s.language}
      wide
      save={save}
      footer={
        <>
          <span className="la-foot-note">
            {changed ? '有未保存的改动' : r.saved ? '已保存 v' + r.revision : '本方案尚未保存'}
          </span>
          <span className="grow" />
          {changed && (
            <button
              className="la-link"
              disabled={ui.busy}
              onClick={() => {
                draft(base)
                confirm(false)
              }}
            >
              <CornerUpLeft size={15} />
              还原
            </button>
          )}
          <button className="md-primary" disabled={!dirty || ui.busy} onClick={save}>
            <Save size={16} />
            {review ? '只保存当前内容' : r.notices.length ? '核对并保存' : '保存到本方案'}
          </button>
        </>
      }
    >
      <nav className="la-tabs">
        {tabs.map(([k, t]) => (
          <button key={k} onClick={() => show(k)} aria-pressed={k === pane}>
            {t}
            {k === 'past' && !!p.versions.length && <small>{p.versions.length}</small>}
          </button>
        ))}
      </nav>
      {review && (
        <p className="la-hint warn">
          这里修改的资料不会同步替换图片和文案。如果要一起调整，先还原本次修改，再点「联动改稿」。
        </p>
      )}
      {!!r.notices.length && (
        <div className="la-hint">
          {r.notices.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}
      {p.pending.map((a) => (
        <button
          key={a.id}
          className="la-next"
          onClick={() =>
            ui.guard(() =>
              a.run ? ui.go({ type: 'run', id: a.run }) : ui.go({ type: 'history', tab: 'runs' }),
            )
          }
        >
          <Sparkles size={15} />
          <span>{a.name}有新试稿</span>去选稿
          <ChevronRight size={14} />
        </button>
      ))}
      {pane === 'info' ? (
        <Info {...props} show={show} />
      ) : pane === 'images' ? (
        <Pictures {...props} current={selected} select={set} />
      ) : pane === '@copy' ? (
        <CopyForm {...props} />
      ) : pane === '@page' ? (
        <PageForm {...props} />
      ) : (
        <Versions {...props} show={show} />
      )}
    </Drawer>
  )
}

function Info({ ui, p, d, show, write }: EditProps & { show: (tab: string) => void }) {
  const {
    row: r,
    plan,
    profile: { card },
  } = p
  const { scheme: s } = plan
  return (
    <div className="la-form">
      <div className="la-row between">
        <h3>共用档案</h3>
        <button
          className="la-link"
          onClick={() => ui.guard(() => ui.go({ type: 'card', unit: r.unit }))}
        >
          <Pencil size={14} />
          编辑档案
        </button>
      </div>
      <div className="la-sheet-info">
        <button onClick={() => show('images')} aria-label="查看主副图">
          {d.images.main ? (
            <Thumb plan={plan.id} unit={r.unit} value={d.images.main} alt={r.name} />
          ) : (
            <ImagePlus size={21} />
          )}
        </button>
        <div>
          <strong>{card.name}</strong>
          <p>{card.facts || '暂未填规格'}</p>
          <p>{card.selling || '暂未填卖点'}</p>
          <small>
            参考图 {card.photos.length} · 通过稿 {p.choices.length}
          </small>
        </div>
      </div>
      <div className="la-row between">
        <h3>本方案内容</h3>
        <button
          className="la-link"
          onClick={() => ui.guard(() => ui.go({ type: 'revise', rows: [r] }))}
        >
          <Layers3 size={15} />
          联动改稿
        </button>
      </div>
      <div className="la-pair">
        <label>
          方案标题
          <input
            value={d.title}
            maxLength={120}
            onChange={(e) => write({ title: e.target.value })}
          />
        </label>
        <label>
          方案价
          <input
            placeholder={r.target || '如 ¥169'}
            value={d.price}
            maxLength={32}
            onChange={(e) => write({ price: e.target.value })}
          />
        </label>
      </div>
      <label>
        方案卖点
        <textarea
          placeholder="用一句话描述商品特点"
          rows={2}
          maxLength={300}
          value={d.selling}
          onChange={(e) => write({ selling: e.target.value })}
        />
      </label>
      <div className="la-row between wrap">
        <button
          className="la-link"
          onClick={() => write({ title: card.name, selling: card.selling })}
        >
          套用档案名称和卖点
        </button>
        <button
          className="la-link"
          onClick={() =>
            ui.open({
              view: 'pricing',
              fromLaunch: true,
              launchPlan: plan.id,
              launchUnit: r.unit,
              launchPane: 'product',
              priceQuery: r.sku,
            })
          }
        >
          核价目标 {r.target || '未设置'}
          <ChevronRight size={13} />
        </button>
      </div>
      <hr />
      <div className="la-row between">
        <h3>内容核对</h3>
        <small>
          按 {s.language} 核对 · {s.slots.length} 图位
        </small>
      </div>
      <div className="la-row wrap">
        {(['images', '@page', '@copy'] as const).map((k, i) => {
          const done =
            i === 0 ? s.slots.every((x) => d.images[x.key]) : i === 1 ? !!d.page : !!d.listing
          return (
            <button className={done ? 'md-soft' : 'md-secondary'} key={k} onClick={() => show(k)}>
              {done ? <Check size={15} /> : <Plus size={15} />}
              {i === 0
                ? '主副图 ' + Object.keys(d.images).length + '/' + s.slots.length
                : i === 1
                  ? '详情页'
                  : '上架文案'}
            </button>
          )
        })}
      </div>
      <p>保存后，主副图、文案和详情页仅用于当前方案。已有的商品定稿与旧包不受影响。</p>
      {r.previous && (
        <button
          className="la-next"
          onClick={() => ui.guard(() => ui.go({ type: 'pack', id: r.previous! }))}
        >
          <FileClock size={16} />
          <span>查看上次交付</span>
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  )
}

function Versions({ ui, p, write, show }: EditProps & { show: (tab: string) => void }) {
  return (
    <div className="la-form">
      <p>恢复时会先放进编辑区，保存后才成为本方案的新版本。</p>
      {!p.versions.length && (
        <div className="la-empty">
          <FileClock size={24} />
          <h3>还没有旧版本</h3>
          <p>下一次保存改动时，原版本会保留在这里。</p>
        </div>
      )}
      {p.versions.map((a) => (
        <button
          key={a.id}
          className="la-next"
          onClick={() =>
            ui.act(async () => {
              const prev = (await api.part(p, 'version', a)).edition
              if (prev) {
                write({
                  ...prev,
                  images: Object.fromEntries(
                    Object.entries(prev.images).filter(([k]) =>
                      p.plan.scheme.slots.some((s) => s.key === k),
                    ),
                  ),
                })
                show('info')
                ui.tell('旧版已放入编辑区，请核对后保存')
              }
            })
          }
        >
          <span>
            {a.name}
            <small>{localTime(a.updated)}</small>
          </span>
          恢复这版
          <CornerUpLeft size={14} />
        </button>
      ))}
    </div>
  )
}

function Pictures({
  ui,
  p,
  d,
  write,
  current: k,
  select,
}: EditProps & { current: string; select: (s: string) => void }) {
  const {
    row: r,
    plan,
    profile: { card },
  } = p
  const a = d.images[k]
  const s = plan.scheme
  const here = s.slots.find((v) => v.key === k)!
  const others = s.slots.filter((v) => v.key !== k && d.images[v.key])
  const set = (value?: Art) => write({ images: place(d, k, value).images })
  const original = p.choices.find((q) => q.shot.ref.candidate_id === a?.ref?.candidate_id)
  const warn = p.row.cells.find((x) => x.key === k)?.issue
  const props = { plan: plan.id, unit: r.unit }
  function adopt(candidate: Art) {
    const v = Object.values(d.images).find((x) => cover(x) === cover(candidate))
    set(v || candidate)
  }
  function option(v: Art, label: string, available = true, meta = '') {
    const used = s.slots.find((x) => d.images[x.key] && cover(d.images[x.key]) === cover(v))
    return (
      <button
        key={v.ref?.candidate_id || v.media}
        className="la-option"
        onClick={() => adopt(v)}
        disabled={!available}
        aria-label={'选用' + label + '作为' + here.label}
        title={label + (meta ? ' · ' + meta : '')}
        aria-pressed={used?.key === k}
      >
        <span className="la-art-btn">
          <Thumb {...props} value={v} alt={label} />
          {used && <small>{used.label}</small>}
        </span>
        <strong>{label}</strong>
        <small>
          {!available ? '文件不可用' : used && used.key !== k ? '与' + used.label + '互换' : meta}
        </small>
      </button>
    )
  }
  return (
    <div className="la-form">
      <nav className="la-film" aria-label="图位顺序">
        {s.slots.map((v) => (
          <button
            key={v.key}
            aria-label={'选中图位 ' + v.label}
            title={v.label}
            aria-pressed={v.key === k}
            onClick={() => select(v.key)}
          >
            {d.images[v.key] ? (
              <Thumb {...props} value={d.images[v.key]} />
            ) : (
              <span className="la-hole">
                <Plus size={18} />
              </span>
            )}
            {v.label}
          </button>
        ))}
      </nav>
      {warn && a === p.edition.images[k] && (
        <p className="la-hint warn">
          <CircleAlert size={15} />
          {warn}
        </p>
      )}
      {a ? (
        <>
          <div className="la-review-photo">
            <Thumb {...props} value={a} alt={here.label + '预览'} large />
          </div>
          <div className="la-row between wrap">
            <div className="la-row la-swap">
              <CircleCheck size={15} />
              <strong>{here.label}</strong>
              {others.length > 0 && (
                <select
                  aria-label="互换图位"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) set(d.images[e.target.value])
                  }}
                >
                  <option value="">互换图位</option>
                  {others.map((v) => (
                    <option key={v.key} value={v.key}>
                      与{v.label}互换
                    </option>
                  ))}
                </select>
              )}
            </div>
            <button className="la-link" onClick={() => set()}>
              <X size={13} />
              移出当前图位
            </button>
          </div>
          <details className="la-expand">
            <summary>
              图片文字{' '}
              <small>
                {a.mark
                  ? '已加底部文字'
                  : Object.keys(original?.layers || {}).length + ' 个可编辑图层'}
              </small>
            </summary>
            <div className="la-form">
              {original &&
                Object.entries(original.layers).map(([name, text]) => {
                  const role = name as Role
                  return (
                    <label key={role}>
                      {roles[role]}图层
                      <input
                        value={a.edits[role] ?? text}
                        onChange={(e) => {
                          const edits = { ...a.edits }
                          if (e.target.value === text) delete edits[role]
                          else edits[role] = e.target.value
                          set({ ...a, edits })
                        }}
                        maxLength={role === 'price' ? 32 : 100}
                      />
                    </label>
                  )
                })}
              <label>
                底部文字条
                <select
                  value={a.mark?.role || ''}
                  onChange={(e) => {
                    const role = e.target.value as Role
                    set({ ...a, mark: role ? { role, text: d[role].slice(0, 100) } : null })
                  }}
                >
                  <option value="">不添加</option>
                  {Object.entries(roles).map(([k, name]) => (
                    <option key={k} value={k}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {a.mark && (
                <label>
                  条内文字
                  <input
                    value={a.mark.text}
                    maxLength={100}
                    onChange={(e) =>
                      set({ ...a, mark: { role: a.mark!.role, text: e.target.value } })
                    }
                  />
                </label>
              )}
              <p>后续可联动改稿。图片和包装上已印好的文字请人工核对。</p>
            </div>
          </details>
        </>
      ) : (
        <div className="la-empty compact">
          <ImagePlus size={24} />
          <h3>为{here.label}选一张图片</h3>
          <p>
            {p.choices.length || card.photos.length
              ? '选用下方的稿件，或试做一张新图。'
              : '先添加参考图，或使用已保存的主图来补图。'}
          </p>
          <div className="la-row wrap">
            <button
              className="md-secondary"
              onClick={() => ui.guard(() => ui.go({ type: 'card', unit: r.unit }))}
            >
              <ImagePlus size={16} />
              添加参考图
            </button>
            {!p.edition.images[k] && (
              <button
                className="md-soft"
                onClick={() =>
                  ui.guard(() =>
                    ui.go({ type: 'order', rows: [r], slot: k, text: '只补' + here.label }),
                  )
                }
              >
                <Sparkles size={16} />
                试做{here.label}
              </button>
            )}
          </div>
        </div>
      )}
      {p.choices.length > 0 && (
        <>
          <div className="la-row between">
            <h3>
              同货号通过稿 <small>{p.choices.length}</small>
            </h3>
            {p.baseline.length > 0 && (
              <button
                className="la-link"
                onClick={() => write({ images: { ...priorImages(p) } })}
                title="按商品定稿重置主图和同名副图"
              >
                <ArrowRightLeft size={14} />
                恢复商品定稿
              </button>
            )}
          </div>
          <div className="la-images">
            {p.choices.map(({ shot, available }) =>
              option(
                refArt(shot.ref),
                shot.shot || shot.name,
                available,
                [shot.language, shot.price].filter(Boolean).join(' · ') || shot.batch,
              ),
            )}
          </div>
        </>
      )}
      {!!card.photos.length && (
        <>
          <div className="la-row between">
            <h3>档案参考图</h3>
            <small>保存后作为本方案确认稿</small>
          </div>
          <div className="la-images">
            {card.photos.map((ph) => option(medium(ph.key), ph.name, true, '档案素材'))}
          </div>
        </>
      )}
      <p>同一张图只能占一个位置。选中已使用的图片会移动或交换图位。</p>
    </div>
  )
}
