import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
  type ReactNode,
  type CSSProperties,
} from 'react'
import { Eraser, Paintbrush, Trash2, Undo2, Scan, ZoomIn, ZoomOut, Move } from 'lucide-react'
import { useBlobImage } from '../TemplateMedia'
import { useCatalogRead as useRead } from '../catalogState'
import { dataSrc, source } from '../launch/model'
import { series, type Box, type Stroke, type Cut, type Proof } from './api'
import { Modal, Icon, Loading, ErrorLine } from './shared'

type Point = { x: number; y: number }
export const limit = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v))
export function measure(a: Point, b: Point): Box {
  const w = Math.max(0.025, Math.abs(b.x - a.x)),
    h = Math.max(0.025, Math.abs(b.y - a.y))
  return { x: limit(Math.min(a.x, b.x), 0, 1 - w), y: limit(Math.min(a.y, b.y), 0, 1 - h), w, h }
}
function point(e: PointerEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect()
  return { x: limit((e.clientX - rect.x) / rect.width), y: limit((e.clientY - rect.y) / rect.height) }
}
export function toCss(box: Box): CSSProperties {
  return {
    left: box.x * 100 + '%',
    top: box.y * 100 + '%',
    width: box.w * 100 + '%',
    height: box.h * 100 + '%',
  }
}
export const centerBox = { x: 0.28, y: 0.31, w: 0.44, h: 0.38 }
export function moveBox(box: Box, key: string, grow = false, step = 0.015): Box {
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
  return grow
    ? { ...box, w: limit(box.w + dx, 0.025, 1 - box.x), h: limit(box.h + dy, 0.025, 1 - box.y) }
    : { ...box, x: limit(box.x + dx, 0, 1 - box.w), y: limit(box.y + dy, 0, 1 - box.h) }
}
export function Board({
  url,
  alt,
  box,
  mark,
  overlay,
  zoom = 1,
  strokes,
  brush,
  stroke,
  onSize,
  children,
  previous,
  slide = 50,
  move,
  compare,
}: {
  url: string
  alt: string
  box?: Box
  mark?: (b: Box) => void
  overlay?: Box
  zoom?: number
  strokes?: Stroke[]
  brush?: Omit<Stroke, 'dots'>
  stroke?: (v: Stroke) => void
  onSize?: (w: number, h: number) => void
  children?: ReactNode
  previous?: string
  slide?: number
  compare?: (pct: number) => void
  move?: (x: number, y: number) => void
}) {
  const holder = useRef<HTMLDivElement>(null)
  const touch = useRef<{ id: number; from: Point; points: Point[] } | undefined>(undefined)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [dim, fit] = useState({ w: 1, h: 1 })
  const [drag, temp] = useState<Box>()
  const [delta, setDelta] = useState<Point>()
  const [paint, ink] = useState<Stroke>()
  const [cursor, at] = useState<Point>()
  useLayoutEffect(() => {
    const el = holder.current!
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    read()
    if (typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(read)
    o.observe(el)
    return () => o.disconnect()
  }, [])
  const w = Math.max(1, Math.min(size.w, (size.h * dim.w) / dim.h) * zoom),
    h = (w * dim.h) / dim.w
  const selected = drag || box
  useLayoutEffect(() => {
    if (!holder.current) return
    const target = overlay || box
    const p = holder.current
    if (zoom > 1 && target) {
      p.scrollLeft = (target.x + target.w / 2) * w - p.clientWidth / 2
      p.scrollTop = (target.y + target.h / 2) * h - p.clientHeight / 2
    } else if (zoom > 1) {
      p.scrollLeft = (p.scrollWidth - p.clientWidth) / 2
      p.scrollTop = (p.scrollHeight - p.clientHeight) / 2
    }
  }, [zoom, overlay, box, w, h])
  const comparison = previous && compare ? compare : undefined
  const canDraw = !!(brush || mark || move || comparison)
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!canDraw || !e.isPrimary || e.button !== 0 || touch.current) return
    e.preventDefault()
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    const from = point(e)
    touch.current = { id: e.pointerId, from, points: [from] }
    if (comparison) comparison(Math.round(from.x * 100))
    else if (brush) ink({ ...brush, dots: [from] })
    else if (mark) temp(measure(from, from))
  }
  function motion(e: PointerEvent<HTMLDivElement>) {
    const t = touch.current
    if (brush) at(point(e))
    if (!t || t.id !== e.pointerId) return
    const p = point(e)
    if (comparison) comparison(Math.round(p.x * 100))
    else if (brush) {
      if (t.points.length >= 255) t.points = t.points.filter((_, i) => i % 2 === 0)
      t.points.push(p)
      ink({ ...brush, dots: [...t.points] })
    } else if (mark) temp(measure(t.from, p))
    else if (move) setDelta({ x: p.x - t.from.x, y: p.y - t.from.y })
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const t = touch.current
    if (!t || t.id !== e.pointerId) return
    const p = point(e)
    if (comparison) comparison(Math.round(p.x * 100))
    else if (brush && stroke) stroke({ ...brush, dots: [...t.points, p].slice(0, 256) })
    else if (mark) mark(measure(t.from, p))
    else if (move) move(p.x - t.from.x, p.y - t.from.y)
    cancel()
  }
  function cancel() {
    touch.current = undefined
    temp(undefined)
    ink(undefined)
    setDelta(undefined)
  }
  function keys(e: KeyboardEvent) {
    if (comparison) {
      if (e.key === 'Home' || e.key === 'End' || e.key.startsWith('Arrow')) {
        e.preventDefault()
        const step = e.shiftKey ? 10 : 1
        comparison(
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? 100
              : limit(slide + (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : -step), 0, 100),
        )
      }
      return
    }
    if (!e.key.startsWith('Arrow')) return
    if (mark) {
      e.preventDefault()
      mark(moveBox(box || centerBox, e.key, e.shiftKey))
    } else if (move) {
      e.preventDefault()
      move(
        e.key === 'ArrowLeft' ? -0.01 : e.key === 'ArrowRight' ? 0.01 : 0,
        e.key === 'ArrowUp' ? -0.01 : e.key === 'ArrowDown' ? 0.01 : 0,
      )
    }
  }
  return (
    <div className="sr-fit" ref={holder} data-zoom={zoom > 1}>
      <div
        style={{ width: w, height: h, margin: 'auto' }}
        className="sr-plane"
        data-active={
          comparison ? 'compare' : brush ? 'brush' : mark ? 'mark' : move ? 'move' : undefined
        }
        tabIndex={canDraw ? 0 : undefined}
        role={comparison ? 'slider' : canDraw ? 'group' : undefined}
        aria-valuenow={comparison ? slide : undefined}
        aria-valuetext={comparison ? '旧版显示 ' + slide + '%' : undefined}
        aria-label={
          comparison
            ? '在画面上拖动对比新旧版本'
            : brush
              ? '修边画布'
              : mark
                ? '框选区域，方向键移动，按住 Shift 调整大小'
                : move
                  ? '拖动主体或按方向键移动'
                  : undefined
        }
        onKeyDown={keys}
        onPointerDown={start}
        onPointerMove={motion}
        onPointerUp={release}
        onPointerLeave={() => at(undefined)}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        <img
          src={url}
          alt={alt}
          draggable={false}
          onLoad={(e) => {
            const i = e.currentTarget
            fit({ w: i.naturalWidth, h: i.naturalHeight })
            onSize?.(i.naturalWidth, i.naturalHeight)
          }}
        />
        {previous && (
          <img
            className="sr-under"
            alt="调整前"
            draggable={false}
            src={previous}
            style={{ clipPath: 'inset(0 ' + (100 - slide) + '% 0 0)' }}
          />
        )}
        {previous && slide > 0 && slide < 100 && (
          <span className="sr-divider" style={{ left: slide + '%' }} />
        )}
        {overlay && <span className="sr-box sr-focus" style={toCss(overlay)} />}
        {selected && (
          <span className="sr-box" style={toCss(selected)}>
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
        {delta && (
          <div
            className="sr-moving"
            style={{ left: limit(0.5 + delta.x) * 100 + '%', top: limit(0.5 + delta.y) * 100 + '%' }}
          >
            <Move size={14} />
            {Math.round(delta.x * 100)}% / {Math.round(delta.y * 100)}%
          </div>
        )}
        {brush && (
          <svg className="sr-strokes" width={w} height={h} viewBox={'0 0 ' + w + ' ' + h}>
            {[...(strokes || []), ...(paint ? [paint] : [])].map((s, i) => (
              <polyline
                key={i}
                points={[s.dots[0], ...s.dots].map((p) => [p.x * w, p.y * h].join(',')).join(' ')}
                strokeWidth={2 * s.radius * Math.min(w, h)}
                fill="none"
                opacity=".52"
                strokeLinecap="round"
                strokeLinejoin="round"
                stroke={s.tool === 'erase' ? '#ed6551' : '#14bda0'}
              />
            ))}
            {cursor && (
              <circle
                cx={cursor.x * w}
                cy={cursor.y * h}
                r={brush.radius * Math.min(w, h)}
                stroke="#266bef"
                fill="#edf4ff4d"
              />
            )}
          </svg>
        )}
        {children}
      </div>
    </div>
  )
}

export function Zoom({ zoom, set }: { zoom: number; set: (z: number) => void }) {
  return (
    <div className="sr-zoom">
      <Icon label="缩小画面" click={() => set(Math.max(1, zoom - 0.5))} disabled={zoom <= 1}>
        <ZoomOut size={15} />
      </Icon>
      <button title="适合画面" onClick={() => set(1)}>
        {zoom === 1 ? '适应' : Math.round(zoom * 100) + '%'}
      </button>
      <Icon label="放大画面" click={() => set(Math.min(4, zoom + 0.5))} disabled={zoom >= 4}>
        <ZoomIn size={15} />
      </Icon>
    </div>
  )
}

export function RegionPick({
  media,
  value,
  close,
  save,
}: {
  media: string
  value?: Box
  close: () => void
  save: (v: Box) => void
}) {
  const [box, pick] = useState(value || centerBox)
  const img = useBlobImage(source(media))
  return (
    <Modal
      title="标出参考图中的商品"
      wide
      close={close}
      footer={
        <>
          <button className="md-secondary" onClick={() => pick(centerBox)}>
            重置选框
          </button>
          <button disabled={!img?.url} className="md-primary" onClick={() => save(box)}>
            使用这块构图
          </button>
        </>
      }
    >
      <p>拖出商品所在区域，系统会按周围的留白安排标题。方向键可移动，按住 Shift 可调整大小。</p>
      <div className="sr-region">
        {img?.url ? (
          <Board url={img.url} alt="构图参考" box={box} mark={pick} />
        ) : img?.error ? (
          '请重新选择参考图'
        ) : (
          <Loading>正在读取</Loading>
        )}
      </div>
    </Modal>
  )
}
export function MaskEditor({
  proof,
  save,
  close,
}: {
  proof: Proof
  save: (cut: Cut) => void
  close: () => void
}) {
  const [cut, set] = useState<Cut>(proof.cut!)
  const [tool, change] = useState<Stroke['tool']>('erase')
  const [radius, size] = useState(0.036)
  const img = useBlobImage(source(cut.source!))
  const [warn, setWarn] = useState('')
  const [zoom, z] = useState(1)
  const p = useRead(JSON.stringify(cut), () => series.proof({ ...proof, cut }), 260)
  const [saved, keep] = useState<string>()
  useEffect(() => {
    if (p.data) keep(dataSrc(p.data.variants[0].picture.jpeg))
  }, [p.data])
  function add(s: Stroke) {
    if (
      cut.strokes.length >= 60 ||
      cut.strokes.reduce((n, v) => n + v.dots.length, 0) + s.dots.length > 4000
    ) {
      setWarn('笔画过多，请撤销后分段精简')
      return
    }
    set({ ...cut, strokes: [...cut.strokes, s] })
  }
  return (
    <Modal
      title="主体保护 · 修边"
      close={close}
      wide
      footer={
        <>
          <button className="md-secondary" onClick={close}>
            取消
          </button>
          <button className="md-primary" disabled={!p.data || !!img?.error} onClick={() => save(cut)}>
            应用到这款商品
          </button>
        </>
      }
    >
      <div className="sr-split sr-brushes">
        <div className="sr-group">
          <button aria-pressed={tool === 'erase'} onClick={() => change('erase')}>
            <Eraser size={15} />
            擦除
          </button>
          <button aria-pressed={tool === 'keep'} onClick={() => change('keep')}>
            <Paintbrush size={15} />
            还原
          </button>
        </div>
        <label>
          笔刷
          <input
            type="range"
            aria-label="笔刷半径"
            min={0.003}
            max={0.13}
            step={0.001}
            value={radius}
            onChange={(e) => size(+e.target.value)}
          />
        </label>
        <div className="sr-inline">
          <Icon
            disabled={!cut.strokes.length}
            label="撤销修边"
            click={() => {
              setWarn('')
              set({ ...cut, strokes: cut.strokes.slice(0, -1) })
            }}
          >
            <Undo2 size={16} />
          </Icon>
          <Icon
            disabled={!cut.strokes.length}
            label="清除修边笔画"
            click={() => {
              setWarn('')
              set({ ...cut, strokes: [] })
            }}
          >
            <Trash2 size={16} />
          </Icon>
          <Zoom zoom={zoom} set={z} />
        </div>
      </div>
      <div className="sr-mask">
        <div>
          {img?.url ? (
            <Board
              url={img.url}
              alt="修边原图"
              zoom={zoom}
              brush={{ tool, radius }}
              strokes={cut.strokes}
              stroke={add}
            />
          ) : img?.error ? (
            '原图不可用'
          ) : (
            <Loading>正在读取原图</Loading>
          )}
        </div>
        <div>{saved ? <Board url={saved} alt="修边后合成" /> : <Loading>正在合成试样</Loading>}</div>
      </div>
      <div className="sr-split">
        <div className="sr-group">
          {(['auto', 'whole'] as const).map((k) => (
            <button key={k} onClick={() => set({ ...cut, mode: k })} aria-pressed={cut.mode === k}>
              <Scan size={14} />
              {k === 'auto' ? '自动分离' : '保留整图'}
            </button>
          ))}
        </div>
        <small>
          {p.data ? '左边修边，右边看合成效果。原图只读。' : p.issue ? '请调整笔画' : '正在更新合成…'}
        </small>
      </div>
      <ErrorLine message={p.issue || warn} />
    </Modal>
  )
}
