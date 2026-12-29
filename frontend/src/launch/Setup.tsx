import { useState } from 'react'
import {
  Check,
  ChevronRight,
  CopyPlus,
  ImagePlus,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { ChooseButton } from '../DeskUI'
import { DeliveryOptions } from '../DeliveryOptions'
import { inGroups, nextId, sourceOf } from '../desk'
import { names, kinds as sections, type Sheet } from '../detail'
import { kinds } from '../story'
import '../delivery.css'
import { api, type Card, type Product, type Plan, type Slot, type PhotoKind } from './api'
import { Drawer, Loading, Move, Thumb, useDirty } from './Common'
import { medium, reorder, unitPrice, type Ui } from './model'

type Load = { product?: Product; example?: Sheet }
export function Profile({ ui, unit, sample }: { ui: Ui; unit?: string; sample?: boolean }) {
  const initial = useRead<Load>([ui.plan.id, unit, sample].join('-'), async () =>
    unit
      ? { product: await api.read(ui.plan.id, unit) }
      : sample
        ? { example: await (await import('../detailSample')).sampleSheet() }
        : {},
  )
  return initial.data ? (
    <CardForm ui={ui} {...initial.data} />
  ) : (
    <Drawer ui={ui} title={unit ? '商品档案' : '新建商品档案'}>
      <Loading issue={initial.issue} retry={initial.retry} />
    </Drawer>
  )
}

function CardForm({ ui, product: p, example }: { ui: Ui } & Load) {
  const [base] = useState<Card>(
    () =>
      p?.profile.card ??
      (example
        ? {
            sku: 'MIRA-' + nextId().slice(0, 5).toUpperCase(),
            name: '冰川之息香水',
            selling: '清透冰蓝瓶身，银色拉丝瓶盖',
            facts: '50 ml',
            photos: example.photos,
          }
        : { sku: '', name: '', facts: '', selling: '', photos: [] }),
  )
  const [card, set] = useState(base)
  const [price, charge] = useState(example ? '169' : '')
  const update = (v: Partial<Card>) => set({ ...card, ...v })
  const changed = JSON.stringify(base) !== JSON.stringify(card) || (!p && !!price && !example)
  useDirty(ui, changed)
  const add = (files: File[]) =>
    ui.act(async () => {
      if (card.photos.length + files.length > 6) throw Error('最多保留 6 张参考图')
      const photos = [...card.photos, ...(await inGroups(files, sourceOf))]
      if (new Set(photos.map((x) => x.key)).size !== photos.length)
        throw Error('已选过相同图片，请换一张')
      update({ photos })
    })
  function save() {
    void ui.act(async () => {
      if (!card.name.trim() || !card.sku.trim()) throw Error('请填写货号和商品名')
      const amount = unitPrice(price)
      const entry = await api.saveCard(
        { ...card, sku: card.sku.trim(), name: card.name.trim() },
        p?.profile.revision ?? 0,
      )
      const product = await api.read(ui.plan.id, entry.id)
      const fresh = !p && !product.row.saved && !product.row.approved
      const init = fresh && (amount || example)
      let updated = product
      if (init) {
        const next = { ...product.edition, price: amount }
        if (example) {
          const photo = card.photos[0]
          if (photo)
            next.images.main = {
              ...medium(photo.key),
              mark: amount ? { role: 'price', text: amount } : null,
            }
          next.page = {
            ...example,
            sku: product.row.sku,
            price: next.images.main?.mark?.text || '',
            blocks: example.blocks.map((b, i) => ({ ...b, price: i === 0 && !!amount })),
          }
          next.listing = {
            title: card.name,
            points: [card.selling || card.name],
            description:
              [card.facts, next.images.main?.mark?.text].filter(Boolean).join(' · ') || card.name,
            keywords: ['香水'],
          }
        }
        try {
          updated = await api.save(product, next)
        } catch (err) {
          ui.refresh(product.row)
          ui.go({ type: 'product', unit: entry.id, tab: 'info' })
          throw Error('档案已保存，请重新核对本方案。' + (err instanceof Error ? err.message : ''))
        }
      }
      ui.refresh(updated.row)
      ui.go({
        type: 'product',
        unit: entry.id,
        tab: example ? ui.plan.scheme.slots[1]?.key || 'info' : 'info',
      })
      ui.tell(p ? '档案已更新，请确认本店铺内容' : '已保存商品档案')
    })
  }
  const back = () =>
    ui.guard(() => ui.go(p ? { type: 'product', unit: p.row.unit, tab: 'info' } : undefined))
  return (
    <Drawer
      ui={ui}
      title={p ? '编辑商品档案' : example ? '预览示例商品' : '新建商品档案'}
      overline="各店铺共用"
      back={back}
      save={save}
      footer={
        <>
          <button className="md-secondary" onClick={back}>
            取消
          </button>
          <span className="grow" />
          <button className="md-primary" disabled={ui.busy} onClick={save}>
            <Save size={16} />
            {ui.busy ? '正在保存' : '保存档案'}
          </button>
        </>
      }
    >
      <div className="la-form">
        {example && (
          <p className="la-hint">
            保存后会在本机新增这件示例商品，带一张主图、文案和详情页。可以试着补一张场景图。
          </p>
        )}
        <div className="la-pair">
          <label>
            货号 SKU
            <input
              placeholder="如 LN-01"
              value={card.sku}
              disabled={!!p}
              maxLength={64}
              onChange={(e) => update({ sku: e.target.value })}
            />
          </label>
          {!p ? (
            <label>
              本方案售价
              <input
                placeholder="选填，如 169"
                value={price}
                maxLength={32}
                onChange={(e) => charge(e.target.value)}
              />
            </label>
          ) : (
            <label>
              核价目标
              <input readOnly value={p.row.target || '尚未设置'} />
            </label>
          )}
        </div>
        <label>
          商品名称
          <input
            placeholder="货号相同的资料会归入同一档案"
            value={card.name}
            maxLength={120}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        <label>
          规格与材质
          <textarea
            placeholder="如 50 ml，玻璃瓶"
            rows={2}
            maxLength={300}
            value={card.facts}
            onChange={(e) => update({ facts: e.target.value })}
          />
        </label>
        <label>
          商品卖点
          <textarea
            rows={2}
            placeholder="填入核实过的特点，供文案和详情页使用"
            maxLength={300}
            value={card.selling}
            onChange={(e) => update({ selling: e.target.value })}
          />
        </label>
        <div className="la-row between">
          <h3>
            参考图 <small>{card.photos.length} / 6</small>
          </h3>
          <ChooseButton
            label="上传参考图"
            select={add}
            multiple
            disabled={ui.busy || card.photos.length >= 6}
          >
            <ImagePlus size={15} />
            添加照片
          </ChooseButton>
        </div>
        <div
          className="la-images la-references"
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void add(Array.from(e.dataTransfer.files))
          }}
        >
          {card.photos.map((ph, i) => (
            <div key={ph.key}>
              <button
                className="la-art-btn"
                title={ph.name}
                onClick={() => update({ photos: reorder(card.photos, i, 0) })}
                aria-label={'优先使用 ' + ph.name}
                aria-pressed={i === 0}
              >
                <Thumb
                  value={medium(ph.key)}
                  plan={ui.plan.id}
                  unit={p?.row.unit || ''}
                  alt={ph.name}
                />
                {i === 0 && <small>首选</small>}
              </button>
              <button
                className="la-remove"
                aria-label={'移除参考图 ' + ph.name}
                onClick={() => update({ photos: card.photos.filter((x) => x.key !== ph.key) })}
              >
                <X size={13} />
              </button>
            </div>
          ))}
          {!card.photos.length && (
            <span className="la-drop">
              <Upload size={20} />
              拖入 JPG、PNG 或 WebP 照片
            </span>
          )}
        </div>
        <p>点击照片设为首选。补图时优先用第一张，已确认的主副图不会被自动替换。</p>
      </div>
    </Drawer>
  )
}

const modes = { sections: '逐屏切片', long: '详情长图', both: '长图和切片' }
const slotChoices = (Object.keys(kinds) as PhotoKind[]).filter((k) => k !== 'hero')
export function PlanEditor({ ui, duplicate }: { ui: Ui; duplicate: boolean }) {
  const [base] = useState<Plan>(() =>
    duplicate ? { id: nextId(), revision: 0, scheme: { ...ui.plan.scheme, name: '' } } : ui.plan,
  )
  const [s, set] = useState(base.scheme)
  const [tab, choose] = useState(0)
  const [size, focus] = useState(0)
  const [type, chooseType] = useState<PhotoKind>('detail')
  const [open, reveal] = useState('')
  const [confirm, ask] = useState(false)
  const changed = JSON.stringify(base.scheme) !== JSON.stringify(s)
  useDirty(ui, changed)
  function patch(delta: Partial<typeof s>) {
    ask(false)
    set((prev) => ({ ...prev, ...delta }))
  }
  function swap(i: number, next: Partial<Slot>) {
    patch({ slots: s.slots.map((v, j) => (j === i ? { ...v, ...next } : v)) })
  }
  function add() {
    const label = type === 'custom' ? '副图' : kinds[type]
    const base = { key: 's' + nextId().slice(0, 12), label, kind: type, scene: '' }
    let i = 1
    while (s.slots.some((v) => v.label === base.label)) base.label = label + ' ' + ++i
    patch({ slots: [...s.slots, base] })
  }
  function save() {
    if (!changed || ui.busy) return
    void ui.act(async () => {
      if (!s.name.trim() || !s.language.trim()) {
        choose(0)
        throw Error('请填写方案名称和上架语言')
      }
      if (
        s.slots.some((x) => !x.label.trim()) ||
        new Set(s.slots.map((x) => x.label.trim())).size !== s.slots.length
      ) {
        choose(0)
        throw Error('请为每个图位填写不同的名称')
      }
      if (!duplicate && !confirm) {
        ask(true)
        return
      }
      const plan = await api.savePlan({
        ...base,
        scheme: { ...s, name: s.name.trim(), language: s.language.trim() },
      })
      ui.jump(plan)
      ui.tell(duplicate ? '已切换到新方案' : '方案已保存，请核对受影响的商品')
    })
  }
  return (
    <Drawer
      section={tab}
      ui={ui}
      title={duplicate ? '新建店铺方案' : '方案设置'}
      overline={duplicate ? '沿用「' + ui.plan.scheme.name + '」的要求' : base.scheme.name}
      save={save}
      footer={
        <>
          <button className="md-secondary" disabled={ui.busy} onClick={ui.back}>
            取消
          </button>
          <span className="grow" />
          {!duplicate && (
            <button
              className="la-link"
              onClick={() => ui.guard(() => ui.go({ type: 'plan', duplicate: true }))}
            >
              <CopyPlus size={15} />
              复制为新方案
            </button>
          )}
          <button className="md-primary" disabled={!changed || ui.busy} onClick={save}>
            <Check size={16} />
            {confirm ? '确认修改' : '保存方案'}
          </button>
        </>
      }
    >
      <nav className="la-tabs">
        {['基本要求', '交付规格'].map((v, i) => (
          <button key={v} aria-pressed={tab === i} onClick={() => choose(i)}>
            {v}
          </button>
        ))}
      </nav>
      {confirm && (
        <p className="la-hint warn">
          此方案已保存的商品会标为待核对。移除的图位不会出现在新交付中，历史包保持原样。再次点击确认修改。
        </p>
      )}
      {tab === 0 ? (
        <div className="la-form">
          <div className="la-pair">
            <label>
              方案名称
              <input
                value={s.name}
                maxLength={120}
                placeholder="如 夏日活动"
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label>
              上架语言
              <input
                list="la-languages"
                value={s.language}
                maxLength={24}
                onChange={(e) => patch({ language: e.target.value })}
              />
              <datalist id="la-languages">
                {['简体中文', '繁體中文', 'English', '日本語', '한국어', 'Français', 'Español'].map(
                  (l) => (
                    <option key={l}>{l}</option>
                  ),
                )}
              </datalist>
            </label>
          </div>
          <p>每套方案独立定稿。上架语言用于人工核对，不会自动翻译商品内容。</p>
          <label>
            整套风格
            <textarea
              rows={2}
              value={s.style}
              maxLength={240}
              placeholder="如 柔光白底，暖色自然光，保留材质"
              onChange={(e) => patch({ style: e.target.value })}
            />
          </label>
          <div className="la-row between">
            <h3>
              主副图要求 <small>{s.slots.length} / 12</small>
            </h3>
            <small>一行对应一张图片</small>
          </div>
          <ul className="la-slots">
            {s.slots.map((v, i) => (
              <li key={v.key}>
                <div className="la-row">
                  <button
                    title="设置镜头要求"
                    aria-label={'镜头要求 ' + v.label}
                    aria-expanded={open === v.key}
                    onClick={() => reveal(open === v.key ? '' : v.key)}
                  >
                    <ChevronRight size={15} />
                  </button>
                  <small>{String(i + 1).padStart(2, '0')}</small>
                  <input
                    value={v.label}
                    aria-label={'图位名称 ' + (i + 1)}
                    maxLength={24}
                    onChange={(e) => swap(i, { label: e.target.value })}
                  />
                  {i ? (
                    <>
                      <select
                        aria-label={'图位类型 ' + (i + 1)}
                        value={v.kind}
                        onChange={(e) => swap(i, { kind: e.target.value as PhotoKind })}
                      >
                        {slotChoices.map((k) => (
                          <option key={k} value={k}>
                            {kinds[k]}
                          </option>
                        ))}
                      </select>
                      <Move
                        label={v.label}
                        index={i - 1}
                        count={s.slots.length - 1}
                        onChange={(j) => patch({ slots: reorder(s.slots, i, j + 1) })}
                      />
                      <button
                        className="la-icon"
                        aria-label={'移除图位 ' + v.label}
                        onClick={() => patch({ slots: s.slots.filter((x) => x !== v) })}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  ) : (
                    <span className="la-fixed">固定主图</span>
                  )}
                </div>
                {open === v.key && (
                  <textarea
                    rows={2}
                    value={v.scene}
                    maxLength={260}
                    placeholder="可选，填写这张图的 AI 拍摄要求"
                    aria-label={v.label + '拍摄要求'}
                    onChange={(e) => swap(i, { scene: e.target.value })}
                  />
                )}
              </li>
            ))}
          </ul>
          <div className="la-row">
            <select
              aria-label="新增图位类型"
              value={type}
              onChange={(e) => chooseType(e.target.value as PhotoKind)}
            >
              {slotChoices.map((k) => (
                <option key={k} value={k}>
                  {kinds[k]}
                </option>
              ))}
            </select>
            <button className="md-soft" disabled={s.slots.length >= 12} onClick={add}>
              <Plus size={15} />
              添加图位
            </button>
          </div>
          <hr />
          <div className="la-row between">
            <h3>图文要求</h3>
            <label className="la-box">
              <input
                type="checkbox"
                checked={s.copy_required}
                onChange={(e) => patch({ copy_required: e.target.checked })}
              />
              包含上架文案
            </label>
          </div>
          <div className="la-tags">
            {sections.map((k) => (
              <button
                key={k}
                aria-pressed={s.sections.includes(k)}
                onClick={() =>
                  patch({
                    sections: s.sections.includes(k)
                      ? s.sections.filter((x) => x !== k)
                      : [...s.sections, k],
                  })
                }
              >
                {s.sections.includes(k) ? <Check size={13} /> : <Plus size={13} />}
                {names[k]}
              </button>
            ))}
          </div>
          {s.sections.length ? (
            <label>
              详情输出
              <select
                value={s.mode}
                onChange={(e) => patch({ mode: e.target.value as typeof s.mode })}
              >
                {Object.entries(modes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>没有必选详情模块，交付时略过详情页。</p>
          )}
          <button className="la-next" onClick={() => choose(1)}>
            <span>交付规格</span>
            {s.sizes.targets.length} 种尺寸 · {s.sizes.format.toUpperCase()}
            <ChevronRight size={15} />
          </button>
        </div>
      ) : (
        <div className="dl-dialog la-sizes">
          <DeliveryOptions
            plan={s.sizes}
            patch={(d) => patch({ sizes: { ...s.sizes, ...d } })}
            active={size}
            focus={focus}
            alert=""
            mobile
            ordered
          />
        </div>
      )}
    </Drawer>
  )
}
