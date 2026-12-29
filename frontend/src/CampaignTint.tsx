import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ImagePlus,
  Minus,
  Pipette,
  Plus,
  RotateCcw,
  ShieldPlus,
  SquareDashed,
  Trash2,
  X,
} from 'lucide-react'
import { validateImage } from './api'
import { types } from './desk'
import { errMsg } from './studio'
import { ColorField, Message, RangeField, RectField } from './CampaignControls'
import type { Swatch, Tint } from './campaign'
import { clamp, full, shades, type Gesture } from './campaignDraft'

export function samplePixel(image: HTMLImageElement, x: number, y: number) {
  if (!image.complete || !image.naturalWidth) throw Error('图片尚未载入，请稍后再试')
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('取色不可用，请手动输入色值')
  ctx.drawImage(
    image,
    clamp(Math.floor(x * image.naturalWidth), 0, image.naturalWidth - 1),
    clamp(Math.floor(y * image.naturalHeight), 0, image.naturalHeight - 1),
    1,
    1,
    0,
    0,
    1,
    1,
  )
  const rgba = ctx.getImageData(0, 0, 1, 1).data
  if (rgba[3] < 12) throw Error('这里是透明区域，请在商品上取色')
  return '#' + Array.from(rgba.slice(0, 3), (n) => n.toString(16).padStart(2, '0')).join('')
}

export function CampaignTint({
  tint: t,
  change,
  gesture,
  draw,
}: {
  tint: Tint
  change: (patch: Partial<Tint>) => void
  gesture: Gesture
  draw: (g: Gesture) => void
}) {
  const active = t.colors[t.active] ?? t.colors[0]
  const upload = useRef<HTMLInputElement>(null)
  const [card, setCard] = useState('')
  const [error, fail] = useState('')
  const [editing, setEditing] = useState(-1)
  useEffect(
    () => () => {
      if (card) URL.revokeObjectURL(card)
    },
    [card],
  )
  async function read(file?: File) {
    if (!file) return
    fail('')
    try {
      await validateImage(file)
      setCard(URL.createObjectURL(file))
    } catch (e) {
      fail(errMsg(e))
    }
  }
  function toggle(g: Gesture) {
    draw(gesture === g ? 'idle' : g)
  }
  function modify(p: Partial<Swatch>) {
    change({ colors: t.colors.map((s, i) => (i === t.active ? { ...s, ...p } : s)) })
  }
  function choose(color: string, name?: string) {
    fail('')
    const ix = t.colors.findIndex((s) => s.color.toLowerCase() === color.toLowerCase())
    if (ix !== -1) change({ active: ix })
    else modify({ color, name: name || '配色 ' + (t.active + 1) })
  }
  function add() {
    const colors = new Set(t.colors.map((c) => c.color.toLowerCase()))
    const [name, color] = shades.find(([, c]) => !colors.has(c.toLowerCase()))!
    change({ colors: [...t.colors, { name, color }], active: t.colors.length })
  }
  function remove() {
    if (t.colors.length < 2) return
    const colors = t.colors.filter((_, i) => i !== t.active)
    change({ colors, active: Math.min(t.active, colors.length - 1) })
  }
  const section = t.protect[editing]
  return (
    <>
      <section className="cp-block">
        <div className="cp-row">
          <h4>商品原色</h4>
          <small>只处理当前图</small>
        </div>
        <button className="cp-action" aria-pressed={gesture === 'sample'} onClick={() => toggle('sample')}>
          <Pipette size={15} />
          {gesture === 'sample' ? '点击图上要替换的颜色' : '从原图吸色'}
        </button>
        <ColorField
          label="原色"
          color={t.origin}
          set={(origin) => {
            change({ origin })
            draw('idle')
          }}
        />
        <RangeField label="容差" min={1} value={t.tolerance} set={(tolerance) => change({ tolerance })} />
        <RangeField label="强度" min={1} value={t.strength} set={(strength) => change({ strength })} />
      </section>
      <section className="cp-block">
        <div className="cp-row">
          <h4>新增色款</h4>
          <small>保留原款 · {t.colors.length}/8</small>
        </div>
        <div className="cp-swatches">
          {t.colors.map((s, i) => (
            <button
              key={i}
              title={s.name}
              aria-pressed={t.active === i}
              aria-label={'预览色款 ' + (i + 1) + ' ' + s.name}
              onClick={() => {
                change({ active: i })
                if (gesture === 'sample' && t.origin) draw('idle')
              }}
            >
              <i style={{ backgroundColor: s.color }} />
              {i + 1}
            </button>
          ))}
          {t.colors.length < 8 && (
            <button aria-label="添加色款" title="添加色款" onClick={add}>
              <Plus size={16} />
            </button>
          )}
        </div>
        <div className="cp-row">
          <input
            aria-label="色款名称"
            placeholder="色款名称"
            maxLength={24}
            value={active.name}
            onChange={(e) => modify({ name: e.target.value })}
          />
          <button
            className="cp-plain"
            aria-label="移除当前色款"
            disabled={t.colors.length < 2}
            onClick={remove}
          >
            <Trash2 size={15} />
          </button>
        </div>
        <ColorField
          label="目标色"
          color={active.color}
          set={(color) => modify({ color })}
          picking={gesture === 'swatch'}
          sample={() => toggle('swatch')}
        />
        <div className="cp-palette" role="group" aria-label="推荐色卡">
          {shades.map(([name, color]) => (
            <button
              key={color}
              title={name}
              aria-label={'使用' + name}
              aria-pressed={color.toLowerCase() === active.color.toLowerCase()}
              style={{ backgroundColor: color }}
              onClick={() => choose(color, name)}
            >
              {color.toLowerCase() === active.color.toLowerCase() && <Check size={13} />}
            </button>
          ))}
        </div>
        <input
          type="file"
          hidden
          ref={upload}
          accept={types}
          aria-label="选择色卡图片"
          onChange={(e) => {
            void read(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <div className="cp-row">
          <button className="cp-link" onClick={() => upload.current?.click()}>
            <ImagePlus size={15} />
            {card ? '更换参考色卡' : '从色卡图片取色'}
          </button>
          {card ? (
            <button className="cp-subtle" onClick={() => setCard('')}>
              <X size={13} />
              移除色卡
            </button>
          ) : (
            <button className="cp-link" disabled={t.colors.length === 8} onClick={add}>
              <Plus size={14} />
              再加一款
            </button>
          )}
        </div>
        {card && (
          <>
            <img
              className="cp-sample-card"
              src={card}
              alt="点击色卡，取样当前色款"
              draggable={false}
              onClick={(e) => {
                const image = e.currentTarget,
                  b = image.getBoundingClientRect()
                try {
                  choose(samplePixel(image, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height))
                } catch (e) {
                  fail(errMsg(e))
                }
              }}
            />
            <p>在色卡上点击取色。图片仅供当前窗口使用。</p>
          </>
        )}
        {error && <Message close={() => fail('')}>{error}</Message>}
      </section>
      <section className="cp-block">
        <div className="cp-row">
          <h4>限制换色范围</h4>
          <button
            className="cp-subtle"
            onClick={() => {
              change({ box: full, protect: [] })
              draw('idle')
            }}
          >
            <RotateCcw size={13} />
            重置
          </button>
        </div>
        <div className="cp-two">
          <button className="cp-action" aria-pressed={gesture === 'area'} onClick={() => toggle('area')}>
            <SquareDashed size={15} />
            换色区
          </button>
          <button
            className="cp-action"
            aria-pressed={gesture === 'protect'}
            disabled={t.protect.length >= 12}
            onClick={() => toggle('protect')}
          >
            <ShieldPlus size={15} />
            保护区
          </button>
        </div>
        <p>
          {gesture === 'area'
            ? '在图上拖出范围，仅替换框内匹配的颜色。'
            : gesture === 'protect'
              ? '圈住商标、瓶盖或需要保留的背景，可画多个保护区。'
              : '可框选商品，并在商标、配件等位置添加保护区。'}
        </p>
        <RectField label="换色区" value={t.box} set={(box) => change({ box })} />
        {!!t.protect.length && (
          <div className="cp-protections">
            {t.protect.map((_, i) => (
              <span key={i}>
                <button aria-pressed={editing === i} onClick={() => setEditing(i === editing ? -1 : i)}>
                  保护 {i + 1}
                </button>
                <button
                  aria-label={'移除保护区 ' + (i + 1)}
                  onClick={() => {
                    setEditing(-1)
                    change({ protect: t.protect.filter((_, k) => k !== i) })
                  }}
                >
                  <Minus size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {section && (
          <RectField
            label={'保护区 ' + (editing + 1)}
            value={section}
            set={(value) => change({ protect: t.protect.map((p, i) => (i === editing ? value : p)) })}
          />
        )}
        <p>换色保留原图明暗。请和实物对照，反光与同色背景可能受影响。</p>
      </section>
    </>
  )
}
