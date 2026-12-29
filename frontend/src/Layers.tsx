import { useEffect, useRef, useState, type PointerEvent as PE } from 'react'
import {
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignHorizontalSpaceAround,
  AlignVerticalSpaceAround,
  Check,
  Eye,
  EyeOff,
  LockKeyhole,
  UnlockKeyhole,
  Copy,
  Group,
  Tags,
  ShieldCheck,
  Type,
  Trash2,
  Columns2,
  GalleryHorizontalEnd,
  ChevronDown,
} from 'lucide-react'
import {
  type Item,
  type Align,
  bounds,
  expand,
  translated,
  transform,
  families,
  price,
  type Ratio,
} from './layout'
import { type Side, ratios } from './design'
import type { Studio } from './studio'
import { Button, Select } from './ui'
import { bound } from './recipe'
const pct = (n: number) => n * 100 + '%'
const boxStyle = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({
  left: pct(x),
  top: pct(y),
  width: pct(w),
  height: pct(h),
})
const actions = [
  ['left', '左对齐', AlignHorizontalJustifyStart],
  ['middle', '水平居中', AlignHorizontalJustifyCenter],
  ['right', '右对齐', AlignHorizontalJustifyEnd],
  ['top', '顶部对齐', AlignVerticalJustifyStart],
  ['center', '垂直居中', AlignVerticalJustifyCenter],
  ['bottom', '底部对齐', AlignVerticalJustifyEnd],
  ['spaceX', '水平分布', AlignHorizontalSpaceAround],
  ['spaceY', '垂直分布', AlignVerticalSpaceAround],
] as const
export function Overlay({ s, side, items }: { s: Studio; side: Side; items: Item[] }) {
  const d = s.design,
    active = side === d.side
  const [rubber, setBox] = useState<ReturnType<typeof bounds>>()
  const [lines, show] = useState<(number | undefined)[]>([])
  const [menu, open] = useState<{ x: number; y: number }>()
  useEffect(() => {
    if (!menu) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.isComposing) return
      ev.preventDefault()
      ev.stopPropagation()
      open(undefined)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [menu])
  const drag = useRef<{
    x: number
    y: number
    start: Item[]
    type: string
    add: boolean
    uid: string
  } | null>(null)
  function coords(e: PE) {
    const b = e.currentTarget.getBoundingClientRect()
    return {
      x: (e.clientX - b.left) / b.width,
      y: (e.clientY - b.top) / b.height,
      px: b.width,
      py: b.height,
    }
  }
  function start(e: PE) {
    if (s.tool === 'hand' || e.button !== 0 || menu) return
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-hit]')
    if (!el && !d.marquee) {
      if (d.ids.length) d.finish()
      return
    }
    e.stopPropagation()
    const key = el?.dataset.hit,
      type = el?.dataset.kind || 'move'
    const add = e.shiftKey || e.metaKey || e.ctrlKey
    const original = active ? d.ids : []
    let selected = original
    if (key) {
      const same = original.includes(key)
      const group = expand(items, [key])
      selected = add
        ? same
          ? original.filter((v) => !group.includes(v))
          : [...original, ...group]
        : same
          ? original
          : group
      d.select(selected, side, same || add)
      d.point(key)
    }
    drag.current = {
      ...coords(e),
      type: key ? type : 'box',
      start: items.filter((l) => selected.includes(l.id)),
      add,
      uid: 'move-' + e.pointerId + '-' + e.timeStamp,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: PE) {
    const m = drag.current
    if (!m) return
    const { x, y, px, py } = coords(e),
      dx = x - m.x,
      dy = y - m.y
    if (m.type === 'box') {
      setBox({ x: Math.min(x, m.x), y: Math.min(y, m.y), w: Math.abs(dx), h: Math.abs(dy) })
      return
    }
    if (!m.start.length || !active) return
    if (m.type === 'move') {
      const result = translated(
        m.start,
        items.filter((l) => !d.ids.includes(l.id)),
        dx,
        dy,
        s.doc.snap ? 6 / px : 0,
        s.doc.snap ? 6 / py : 0,
      )
      show(result.guides)
      d.replace(result.items, m.uid)
    } else {
      const b = bounds(m.start),
        cx = b.x + b.w / 2,
        cy = b.y + b.h / 2
      const r = (a: number, b: number) => Math.hypot((a - cx) * px, (b - cy) * py)
      const theta = (a: number, b: number) => Math.atan2((b - cy) * py, (a - cx) * px)
      const factor = m.type === 'resize' ? bound(r(x, y) / Math.max(1, r(m.x, m.y)), 0.15, 3) : 1
      const angle = m.type === 'turn' ? Math.round(((theta(x, y) - theta(m.x, m.y)) * 180) / Math.PI) : 0
      const out = transform(m.start, factor, angle, px / py)
      if (
        out.every((l) => l.w <= 2 && l.h <= 2 && l.size <= 1 && Math.abs(l.x) <= 2 && Math.abs(l.y) <= 2)
      )
        d.replace(out, m.uid)
    }
  }
  function end() {
    if (rubber) {
      const b = rubber
      const hits = items
        .filter((l) => l.x < b.x + b.w && l.y < b.y + b.h && l.x + l.w > b.x && l.y + l.h > b.y)
        .map((l) => l.id)
      d.select([...new Set([...(drag.current?.add ? d.ids : []), ...hits])], side)
      d.box(false)
    }
    drag.current = null
    show([])
    setBox(undefined)
  }
  const frame = active && d.chosen.length ? bounds(d.chosen) : undefined
  const near = frame
    ? items
        .filter(
          (l) =>
            !l.hidden &&
            !d.ids.includes(l.id) &&
            l.y + l.h < frame.y &&
            l.x < frame.x + frame.w &&
            l.x + l.w > frame.x,
        )
        .sort((a, b) => b.y + b.h - a.y - a.h)[0]
    : undefined
  return (
    <div
      className={'hit-plane ' + (d.marquee ? 'marquee' : '')}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('[data-hit]')) {
          e.stopPropagation()
          s.inspect(1)
          requestAnimationFrame(() =>
            document.querySelector<HTMLTextAreaElement>('.properties textarea')?.select(),
          )
        }
      }}
      onContextMenu={(e) => {
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-hit]')?.dataset.hit
        if (!key) return
        e.preventDefault()
        e.stopPropagation()
        if (!active || !d.ids.includes(key)) d.select([key], side)
        const rect = e.currentTarget.getBoundingClientRect()
        open({
          x: Math.max(0, Math.min(e.clientX - rect.x, rect.width - 190)),
          y: Math.max(0, Math.min(e.clientY - rect.y, rect.height - 222)),
        })
      }}
    >
      {items
        .filter((l) => !l.hidden && !l.locked)
        .map((l) => (
          <span
            key={l.id}
            data-hit={l.id}
            title={l.text}
            style={{ ...boxStyle(l), transform: 'rotate(' + l.angle + 'deg)' }}
          />
        ))}
      {frame && (
        <div
          className="selection"
          style={{
            ...boxStyle(frame),
            transform: d.chosen.length === 1 ? 'rotate(' + d.chosen[0].angle + 'deg)' : undefined,
          }}
        >
          {[0, 1, 2, 3].map((k) => (
            <i key={k} data-hit={d.ids[0]} data-kind="resize" />
          ))}
          <b title="拖动旋转" data-hit={d.ids[0]} data-kind="turn">
            ↻
          </b>
        </div>
      )}
      {frame && near && lines.length > 0 && d.side === side && (
        <small
          className="distance"
          style={{ top: pct((frame.y + near.y + near.h) / 2), left: pct(frame.x) }}
        >
          {Math.round((frame.y - near.y - near.h) * d.channel.height)} px
        </small>
      )}
      {lines[0] !== undefined && <i className="snap-x" style={{ left: pct(lines[0]) }} />}
      {lines[1] !== undefined && <i className="snap-y" style={{ top: pct(lines[1]) }} />}
      {rubber && <div className="selection" style={{ ...boxStyle(rubber), background: '#98c8f82b' }} />}
      {menu && (
        <div
          className="layer-popover"
          onPointerDown={(e) => {
            e.stopPropagation()
            if (e.target === e.currentTarget) open(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') open(undefined)
          }}
        >
          <div
            className="glass"
            style={{ left: menu.x, top: menu.y }}
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest('select')) open(undefined)
            }}
          >
            <button onClick={() => d.group(!!d.current?.group)}>
              {d.current?.group ? '取消编组' : '编组'}　⌘G
            </button>
            <button onClick={() => d.clone()}>制作副本　⌘D</button>
            <CopyMenu s={s} done={() => open(undefined)} />
            <button onClick={() => d.replace(d.chosen.map((l) => ({ ...l, locked: true })))}>
              锁定选择
            </button>
            <button onClick={d.drop}>移除所选图层</button>
            <button onClick={() => open(undefined)}>关闭菜单</button>
          </div>
        </div>
      )}
    </div>
  )
}
function CopyMenu({ s, done }: { s: Studio; done?: () => void }) {
  const d = s.design,
    other = d.side === 'a' ? 'b' : 'a'
  const pic = other === 'a' ? s.a : s.b
  return (
    <Select
      label="复制到画板"
      value=""
      items={[
        ['', '复制到画板'],
        ...(pic ? [[other, pic.name + ' · ' + ratios(s.doc)[other]] as [string, string]] : []),
        ...s.service.channels
          .filter((c) => c.key !== d.ratio)
          .map((c) => [c.key, '本图 · ' + c.key] as [string, string]),
      ]}
      change={(v) => {
        if (v === other) d.clone(other)
        else if (v) d.clone(d.side, v as Ratio)
        done?.()
      }}
    />
  )
}
export function ActionDock({ s }: { s: Studio }) {
  const d = s.design
  return (
    <div className="edit-dock glass row">
      <small className="selected-count">{d.ids.length} 层</small>
      <Button
        icon={Group}
        active={!!d.current?.group}
        label={d.current?.group ? '取消编组' : '编组'}
        onClick={() => d.group(!!d.current?.group)}
      >
        {d.current?.group ? '解组' : '编组'}
      </Button>
      <Select
        label="对齐方式"
        value=""
        items={[['', '对齐'], ...actions.map(([k, v]) => [k, v] as [string, string])]}
        change={(v) => {
          if (v) d.align(v as Align)
        }}
      />
      <CopyMenu s={s} />
      <Button label="编辑属性" icon={Type} onClick={() => s.inspect(1)} />
      <Button label="取消编辑" onClick={() => d.finish(true)}>
        取消
      </Button>
      <Button
        label="完成编辑"
        icon={Check}
        className="primary"
        onClick={() => {
          d.finish()
          s.inspect(0)
          if (innerWidth <= 900) s.showInspector(false)
        }}
      >
        完成
      </Button>
    </div>
  )
}
export function Shortcuts({ s }: { s: Studio }) {
  const d = s.design
  return (
    <div className="layout-actions row">
      <Button label="添加标题" icon={Type} onClick={() => d.create('title')}>
        标题
      </Button>
      <Button label="添加价格角标" icon={Tags} onClick={() => d.create('price')}>
        价格
      </Button>
      <Button label="三种排版选稿" icon={GalleryHorizontalEnd} onClick={() => s.setPage('gallery')}>
        选稿
      </Button>
    </div>
  )
}
export function ObjectList({ s }: { s: Studio }) {
  const d = s.design
  return (
    <>
      {d.board.items
        .slice()
        .reverse()
        .map((l) => (
          <div key={l.id} className={'layer row ' + (d.ids.includes(l.id) ? 'focus' : '')}>
            <Button
              small
              label={(l.hidden ? '显示' : '隐藏') + l.name}
              icon={l.hidden ? EyeOff : Eye}
              onClick={() => d.replace([{ ...l, hidden: !l.hidden }])}
            />
            <button
              className="row grow min-w-0"
              onClick={(ev) => {
                if (l.locked || l.hidden) {
                  s.toastFor('先显示并解锁图层')
                  return
                }
                d.select(ev.shiftKey ? [...d.ids, l.id] : [l.id], d.side, ev.shiftKey)
                s.inspect(1)
              }}
            >
              <Type size={15} />
              <span className="truncate">{l.text || l.name}</span>
            </button>
            <Button
              small
              label={(l.locked ? '解锁' : '锁定') + l.name}
              icon={l.locked ? LockKeyhole : UnlockKeyhole}
              onClick={() => d.replace([{ ...l, locked: !l.locked }])}
            />
          </div>
        ))}
    </>
  )
}
export function Properties({ s }: { s: Studio }) {
  const d = s.design,
    l = d.current
  if (!l) return null
  const patch = (v: Partial<Item>, tag = '') => d.replace([{ ...l, ...v }], tag)
  const { width: W, height: H } = d.channel,
    small = Math.min(W, H)
  const rotate = (value: number) => {
    const out = transform(d.chosen, 1, value - l.angle, W / H)
    if (out.every((i) => Math.abs(i.x) <= 2 && Math.abs(i.y) <= 2)) d.replace(out, 'turn')
  }
  function input(label: string, n: number, fn: (v: number) => void, min: number, max: number) {
    return (
      <label className="row">
        {label}
        <input
          aria-label={label}
          type="number"
          min={min}
          max={max}
          value={Math.round(n)}
          onChange={(e) => fn(bound(+e.target.value, min, max))}
        />
      </label>
    )
  }
  return (
    <div className="properties">
      <div className="row">
        <strong className="grow">{l.group ? '组合 · ' + d.chosen.length + ' 层' : l.name}</strong>
        <Button icon={Copy} label="制作副本" onClick={() => d.clone()} />
        <Button icon={Trash2} label="移除选择" onClick={d.drop} />
      </div>
      {d.chosen.length > 1 && (
        <div className="selected-list">
          {d.chosen.map((o) => (
            <Button small key={o.id} label={o.name} active={o.id === l.id} onClick={() => d.point(o.id)}>
              {o.name}
            </Button>
          ))}
        </div>
      )}
      <textarea
        aria-label="图层文字"
        maxLength={200}
        value={l.text}
        rows={2}
        onKeyDown={(ev) => {
          if (ev.nativeEvent.isComposing) return
          if (ev.key === 'Escape') {
            ev.preventDefault()
            ev.stopPropagation()
            d.finish(true)
          }
          if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
            ev.preventDefault()
            ev.stopPropagation()
            d.finish()
          }
        }}
        onChange={(e) => {
          const text = e.target.value
          patch(
            {
              text,
              h: Math.min(
                2,
                ((l.size * small) / H) * (1.36 + (text.split('\n').length - 1) * l.leading),
              ),
            },
            'content',
          )
        }}
      />
      {l.name === '价格' && !l.group && (
        <button
          className="btn bevel"
          onClick={() => {
            const p = price(crypto.randomUUID(), l.x, l.y, l.color)
            p[2].text = l.text
            d.add(
              p,
              d.board.items.filter((o) => o.id !== l.id),
            )
          }}
        >
          组合为新品价角标
        </button>
      )}
      <div className="fields">
        <Select
          label="文字字体"
          items={families.map((f) => [f, f])}
          value={l.font}
          change={(v) => patch({ font: v as Item['font'] })}
        />
        {input(
          '字号',
          l.size * small,
          (n) =>
            patch(
              {
                size: n / small,
                h: Math.min(2, (n / H) * (1.36 + (l.text.split('\n').length - 1) * l.leading)),
              },
              'size',
            ),
          6,
          small * 0.6,
        )}
        {input('字距 %', l.tracking * 100, (n) => patch({ tracking: n / 100 }, 'kern'), -10, 100)}
        {input('行距 %', l.leading * 100, (n) => patch({ leading: n / 100 }, 'lead'), 80, 200)}
        {input('X', l.x * W, (n) => patch({ x: n / W }, 'tx'), -W, W)}
        {input('Y', l.y * H, (n) => patch({ y: n / H }, 'ty'), -H, H)}
        {input('宽度', l.w * W, (n) => patch({ w: n / W }, 'width'), 4, W * 2)}
        {input('高度', l.h * H, (n) => patch({ h: n / H }, 'ty-size'), 4, H * 2)}
        {input('旋转 °', l.angle, rotate, -360, 360)}
      </div>
      <div className="row">
        <input
          type="color"
          aria-label="图层字色"
          value={l.color}
          onChange={(e) => patch({ color: e.target.value }, 'ink')}
        />
        <Select
          label="文字对齐"
          value={l.align}
          items={[
            ['left', '左对齐'],
            ['center', '居中'],
            ['right', '右对齐'],
          ]}
          change={(v) => patch({ align: v as Item['align'] })}
        />
        {(['bold', 'outline', 'shadow'] as const).map((k, i) => (
          <Button
            key={k}
            small
            label={['粗体', '描边', '阴影'][i]}
            active={l[k]}
            onClick={() => patch({ [k]: !l[k] })}
          >
            {['粗体', '描边', '阴影'][i]}
          </Button>
        ))}
      </div>
      <div className="section-name row">
        <ChevronDown />
        对齐与分布
      </div>
      <div className="row justify-between gap-0">
        {actions.map(([k, v, I]) => (
          <Button key={k} small icon={I} label={v} onClick={() => d.align(k)} />
        ))}
      </div>
      <label className="row">
        <input type="checkbox" checked={s.doc.snap} onChange={() => s.edit({ snap: !s.doc.snap })} />
        智能吸附
      </label>
      <div className="row">
        <ShieldCheck size={17} />
        {d.edition.protect ? '商品已锁定' : '商品未锁定'}
        <div className="grow" />
        <Button label="选稿" icon={Columns2} onClick={() => s.setPage('gallery')}>
          选稿
        </Button>
      </div>
    </div>
  )
}
