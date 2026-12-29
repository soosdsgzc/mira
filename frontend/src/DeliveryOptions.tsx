import { useState } from 'react'
import {
  AlignCenter,
  Bookmark,
  BookmarkPlus,
  Check,
  CircleAlert,
  Crop,
  Edit3,
  Frame,
  Maximize2,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import {
  presets,
  resolution,
  sameSize,
  savePresets,
  sizeProblem,
  sizes as ordinarySizes,
  finalSizes,
  type Preset,
  type Settings,
  type Size,
} from './delivery'
import { FitIcon, SmallForm } from './DeliveryMedia'
import { errMsg } from './studio'

const anchorNames = ['左上', '上方', '右上', '左侧', '居中', '右侧', '左下', '下方', '右下']
type Props = {
  plan: Settings
  patch: (update: Partial<Settings>) => void
  active: number
  focus: (n: number) => void
  alert: string
  mobile: boolean
  ordered?: boolean
}

function SizesForm({
  sizes,
  plan,
  index,
  close,
  save,
}: {
  sizes: Size[]
  plan: Settings
  index: number
  close: () => void
  save: (target: Size) => void
}) {
  const editing = index >= 0
  const initial =
    plan.targets[index] || sizes.find((s) => !plan.targets.some((t) => sameSize(s, t))) || sizes[0]
  const [input, change] = useState({
    name: initial.name,
    width: String(initial.width),
    height: String(initial.height),
  })
  const [custom, write] = useState(
    editing && !sizes.some((t) => sameSize(t, initial) && initial.name === t.name),
  )
  const [error, warn] = useState('')
  function submit() {
    const value = { name: input.name.trim(), width: Number(input.width), height: Number(input.height) }
    const problem = sizeProblem(
      value,
      plan.targets.filter((_, i) => i !== index),
    )
    if (problem) return warn(problem)
    save(value)
  }
  return (
    <SmallForm
      title={editing ? '编辑尺寸' : '添加输出尺寸'}
      action={editing ? '保存尺寸' : '添加尺寸'}
      close={close}
      submit={submit}
      error={error}
    >
      <div className="dl-size-choices">
        {sizes.map((t) => {
          const off = plan.targets.some((s, i) => i !== index && sameSize(t, s))
          return (
            <button
              key={t.name}
              type="button"
              disabled={off}
              className="dl-choice"
              aria-pressed={!custom && t.name === input.name}
              onClick={() => {
                write(false)
                warn('')
                change({ name: t.name, width: String(t.width), height: String(t.height) })
              }}
            >
              <FitIcon target={t} />
              <span>
                {t.name}
                <small>{resolution(t)}</small>
              </span>
              {off && <Check size={14} />}
            </button>
          )
        })}
      </div>
      <div className="dl-choice-fields">
        <label>
          名称
          <input
            value={input.name}
            maxLength={24}
            onChange={(e) => {
              write(true)
              warn('')
              change({ ...input, name: e.target.value })
            }}
            placeholder="如店铺封面"
          />
        </label>
        {(['width', 'height'] as const).map((k) => (
          <label key={k}>
            {k === 'width' ? '宽度' : '高度'} px
            <input
              inputMode="numeric"
              value={input[k]}
              maxLength={4}
              onChange={(e) => {
                write(true)
                warn('')
                change({ ...input, [k]: e.target.value, name: custom ? input.name : '自定义' })
              }}
            />
          </label>
        ))}
      </div>
      <p>选择常用尺寸，或填写 64 至 4096 之间的整数。每次最多 6 种尺寸。</p>
    </SmallForm>
  )
}

export function DeliveryOptions({ plan, patch, active, focus, alert, mobile, ordered }: Props) {
  const [edit, open] = useState<number>()
  const [profiles, update] = useState(presets)
  const [saving, ask] = useState(false)
  const [name, type] = useState('')
  const [issue, notice] = useState('')
  const [savedName, choose] = useState('')
  const profile = profiles.some(
    (p) => p.name === savedName && JSON.stringify(p.settings) === JSON.stringify(plan),
  )
    ? savedName
    : ''
  const [custom, color] = useState(false)
  const [remove, drop] = useState<string>()
  function setProfiles(list: Preset[]) {
    try {
      savePresets(list)
      update(list)
      notice('')
      return true
    } catch (e) {
      notice(e instanceof DOMException ? '当前窗口无法保存常用规格' : errMsg(e))
      return false
    }
  }
  function saveProfile() {
    const title = name.trim()
    if (!title) return notice('请给这组规格取一个名字')
    if (profiles.some((p) => p.name === title)) return notice('名称已使用，请换一个名字')
    if (setProfiles([{ name: title, settings: plan }, ...profiles])) {
      type('')
      choose(title)
      ask(false)
    }
  }
  function set(delta: Partial<Settings>) {
    choose('')
    patch(delta)
  }
  return (
    <aside className={'dl-inspector' + (mobile ? ' is-visible' : '')} aria-label="输出设置">
      <section>
        <div className="dl-section-top">
          <h3>
            <Frame size={16} />
            输出尺寸 <span>{plan.targets.length} / 6</span>
          </h3>
          <button
            className="dl-link"
            title="保存当前尺寸、格式与构图"
            onClick={() => {
              notice('')
              ask(true)
            }}
            disabled={!!alert}
          >
            <BookmarkPlus size={15} />
            存为常用
          </button>
        </div>
        {!!profiles.length && (
          <div className="dl-profiles">
            <Bookmark size={14} />
            <select
              value={profile}
              aria-label="使用常用规格"
              onChange={(e) => {
                const found = profiles.find((p) => p.name === e.target.value)
                choose(e.target.value)
                if (found) {
                  patch(found.settings)
                  focus(0)
                }
              }}
            >
              <option value="">选择常用规格</option>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            {profile && (
              <button
                className="dl-icon"
                aria-label="移除常用规格"
                title="移除常用规格"
                onClick={() => {
                  notice('')
                  drop(profile)
                }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        )}
        <div className="dl-size-list">
          {plan.targets.map((t, i) => (
            <div key={resolution(t)} className={i === active ? 'selected' : ''}>
              <button className="dl-spec-main" onClick={() => focus(i)} aria-pressed={i === active}>
                <FitIcon target={t} />
                <span>{t.name}</span>
                <small>{resolution(t)}</small>
              </button>
              <button
                className="dl-icon"
                onClick={() => open(i)}
                title="编辑尺寸"
                aria-label={'编辑' + t.name}
              >
                <Edit3 size={13} />
              </button>
              <button
                className="dl-icon"
                disabled={plan.targets.length === 1}
                title="移除尺寸"
                aria-label={'移除' + t.name}
                onClick={() => {
                  set({ targets: plan.targets.filter((_, j) => j !== i) })
                  focus(i < active ? active - 1 : Math.min(active, plan.targets.length - 2))
                }}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
        <button className="dl-add" disabled={plan.targets.length >= 6} onClick={() => open(-1)}>
          <Plus size={15} />
          添加尺寸
        </button>
      </section>
      <section>
        <div className="dl-section-top">
          <h3>
            <Maximize2 size={16} />
            画面适配
          </h3>
        </div>
        <div className="dl-segment" role="group" aria-label="画面适配">
          <button aria-pressed={plan.fit === 'contain'} onClick={() => set({ fit: 'contain' })}>
            <AlignCenter size={15} />
            完整显示
          </button>
          <button aria-pressed={plan.fit === 'cover'} onClick={() => set({ fit: 'cover' })}>
            <Crop size={14} />
            裁剪铺满
          </button>
        </div>
        <div className="dl-fit">
          <div className="dl-background">
            <span>背景</span>
            <div className="dl-colors">
              {['#ffffff', '#f5f4f1', '#e5edf7', '#202631'].map((hex, i) => {
                const name = ['纯白', '暖白', '雾蓝', '墨蓝'][i]
                return (
                  <button
                    title={name}
                    key={hex}
                    className="dl-sample"
                    style={{ background: hex }}
                    aria-pressed={!plan.transparent && plan.paper === hex}
                    aria-label={name}
                    onClick={() => set({ paper: hex, transparent: false })}
                  />
                )
              })}
              <label className="dl-color-input" title="自定义背景色">
                <Plus size={13} />
                <input
                  type="color"
                  value={plan.paper}
                  aria-label="自定义背景色"
                  onChange={(e) => {
                    set({ paper: e.target.value, transparent: false })
                    color(true)
                  }}
                />
              </label>
            </div>
            {custom && !plan.transparent && <small>{plan.paper.toUpperCase()}</small>}
            {plan.format !== 'jpg' && (
              <label className="dl-check">
                <input
                  type="checkbox"
                  checked={plan.transparent}
                  onChange={(e) => set({ transparent: e.target.checked })}
                />
                保留透明
              </label>
            )}
          </div>
          <div className="dl-alignment" role="group" aria-label="图片位置">
            {anchorNames.map((label, i) => {
              const x = (i % 3) * 0.5,
                y = Math.floor(i / 3) * 0.5
              return (
                <button
                  key={label}
                  title={label}
                  aria-label={'图片位置 · ' + label}
                  aria-pressed={plan.x === x && plan.y === y}
                  onClick={() => set({ x, y })}
                >
                  <i />
                </button>
              )
            })}
          </div>
        </div>
        {plan.fit === 'cover' && (
          <p className="dl-warn">
            <CircleAlert size={14} />
            比例不同时会裁切，请核对边缘文字。
          </p>
        )}
      </section>
      <section>
        <div className="dl-section-top">
          <h3>
            <SlidersHorizontal size={16} />
            文件设置
          </h3>
        </div>
        <div className="dl-segment" role="group" aria-label="文件格式">
          {(['jpg', 'png', 'webp'] as const).map((format) => (
            <button
              key={format}
              aria-pressed={plan.format === format}
              onClick={() => set({ format, transparent: format === 'jpg' ? false : plan.transparent })}
            >
              {format === 'webp' ? 'WebP' : format.toUpperCase()}
            </button>
          ))}
        </div>
        {plan.format !== 'png' && (
          <label className="dl-quality">
            质量
            <input
              type="range"
              min={60}
              max={100}
              step={1}
              value={plan.quality}
              onChange={(e) => set({ quality: Number(e.target.value) })}
            />
            <b>{plan.quality}</b>
          </label>
        )}
        <label className="dl-cap">
          单张上限
          <input
            type="number"
            min="0"
            max="20000"
            step="1"
            placeholder="不限"
            value={plan.limit_kb || ''}
            onChange={(e) => set({ limit_kb: Number(e.target.value) })}
          />
          KB
        </label>
        {alert ? (
          <p role="alert" className="dl-warn">
            {alert}
          </p>
        ) : (
          plan.limit_kb > 0 && (
            <p className="dl-tip">
              {plan.format === 'png' ? 'PNG 保持无损，只检查大小。' : '超限时自动调整质量，最低 60。'}
              不会缩小尺寸。
            </p>
          )
        )}
      </section>
      {edit !== undefined && (
        <SizesForm
          sizes={ordered?finalSizes:ordinarySizes}
          index={edit}
          plan={plan}
          close={() => open(undefined)}
          save={(t) => {
            const targets =
              edit < 0 ? [...plan.targets, t] : plan.targets.map((old, i) => (i === edit ? t : old))
            set({ targets })
            focus(edit < 0 ? targets.length - 1 : edit)
            open(undefined)
          }}
        />
      )}
      {saving && (
        <SmallForm
          title="保存常用规格"
          submit={saveProfile}
          error={issue}
          close={() => ask(false)}
          action="保存规格"
        >
          <label>
            名称
            <input
              autoFocus
              maxLength={32}
              value={name}
              onChange={(e) => type(e.target.value)}
              placeholder="如 香氛旗舰店 · 双尺寸"
            />
          </label>
          <p>在当前窗口保存 {plan.targets.length} 种尺寸、背景、适配和文件设置。不会保存商品图。</p>
        </SmallForm>
      )}
      {remove && (
        <SmallForm
          title="移除常用规格"
          submit={() => {
            if (setProfiles(profiles.filter((p) => p.name !== remove))) {
              choose('')
              drop(undefined)
            }
          }}
          error={issue}
          close={() => drop(undefined)}
          action="确认移除"
        >
          <p>移除「{remove}」后，本次设置、历史记录和已下载的文件都会保留。</p>
        </SmallForm>
      )}
    </aside>
  )
}
