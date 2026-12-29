import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eye,
  GripVertical,
  LoaderCircle,
  Minus,
  Plus,
  Scan,
  SquareDashed,
  X,
} from 'lucide-react'
import { errMsg } from './studio'
import { useBlobImage } from './TemplateMedia'
import {
  frameImage,
  type Campaign,
  type Comparison,
  type Frame,
  type Line,
  type Rect,
  type Workspace,
} from './campaign'
import {
  bounded,
  clamp,
  fromLine,
  patchFor,
  protectedText,
  region,
  round,
  stampBox,
  type Gesture,
} from './campaignDraft'
import { samplePixel } from './CampaignTint'
import { Busy, Message } from './CampaignControls'

type Point = { x: number; y: number }
type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'resize' | 'sticker'
type Drag = { start: Point; action: Handle; from: Rect; pid: number }
const boxStyle = ({ x, y, w, h }: Rect): CSSProperties => ({
  left: x * 100 + '%',
  top: y * 100 + '%',
  width: w * 100 + '%',
  height: h * 100 + '%',
})

export function dragged(drag: Drag, p: Point) {
  const { start, from: b, action } = drag
  if (action === 'move' || action === 'sticker')
    return {
      ...b,
      x: clamp(b.x + p.x - start.x, 0, 1 - b.w),
      y: clamp(b.y + p.y - start.y, 0, 1 - b.h),
    }
  if (action === 'resize') return region(start, p)
  return region({ x: action.includes('w') ? b.x + b.w : b.x, y: action.includes('n') ? b.y + b.h : b.y }, p)
}

const gestureTip: Record<Gesture, string> = {
  idle: '',
  stamp: '拖动贴纸调整位置',
  area: '拖出换色范围',
  protect: '框住要保护的细节',
  patch: '拖动框选文字，拉动角点调整',
  sample: '点选原图中的商品颜色',
  swatch: '点选原图中的目标色',
  ink: '点击原图取文字颜色',
  paper: '点击原图取背景颜色',
}

export function CampaignCanvas({
  item,
  frame,
  comparison,
  loading,
  w,
  update,
  draw,
  gesture,
  pickLine,
  go,
  review,
}: {
  item: Campaign
  frame: Frame
  comparison?: Comparison
  loading: boolean
  w: Workspace
  update: (patch: Partial<Workspace>) => void
  draw: (g: Gesture) => void
  gesture: Gesture
  pickLine: (line: Line) => void
  go: (id: string) => void
  review?: string
}) {
  const [zoom, enlarge] = useState(1)
  const [split, divide] = useState(false)
  const [hold, show] = useState(false)
  const [ratio, slide] = useState(45)
  const [extent, measure] = useState({ width: 0, height: 0 })
  const [guide, trace] = useState<Rect>()
  const [error, fail] = useState('')
  const [bump, reload] = useState(0)
  const [clean, hide] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const pan = useRef<Drag>(null)
  const index = item.frames.findIndex((f) => f.id === frame.id)
  const visible = useBlobImage(frameImage(item.id, frame), bump)
  const match = !!comparison && comparison.target === frame.id
  const candidate = comparison?.image
  const sampling = ['ink', 'paper', 'sample', 'swatch'].includes(gesture)
  const compare = !!comparison && match && split && !hold && !sampling
  const control = !review && !compare && !hold && !clean && !sampling
  const isMark = gesture === 'stamp' && w.sale.mark === 'add'
  const base = isMark
    ? stampBox(w.sale.sticker, frame)
    : w.tool === 'retouch' && !w.remove
      ? w.patch?.box
      : undefined
  const selected = guide ?? base
  const detected = ((w.tool === 'retouch' && !w.patch) || w.tool === 'translate') && w.scan.completed
  const cw = review && comparison ? comparison.width : frame.width
  const ch = review && comparison ? comparison.height : frame.height
  const pad = extent.width < 540 && !compare ? 14 : 28
  const size =
    Math.max(0.001, Math.min((extent.width - pad * 2) / cw, (extent.height - pad * 2) / ch)) * zoom
  const width = Math.max(1, Math.round(cw * size)),
    height = Math.max(1, Math.round(ch * size))
  const label = review || (w.tool === 'variant' ? w.tint.colors[w.tint.active]?.name : '修改后')
  useLayoutEffect(() => {
    const el = root.current!
    const resize = () => measure({ width: el.clientWidth, height: el.clientHeight })
    resize()
    if (!('ResizeObserver' in window)) return
    const watcher = new ResizeObserver(resize)
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = root.current!
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
  }, [width, height, frame.id])
  useEffect(() => {
    divide(false)
    show(false)
    hide(false)
    fail('')
    trace(undefined)
    pan.current = null
  }, [w.tool, frame.id, gesture, review])
  useEffect(() => {
    if (!comparison && !loading) divide(false)
  }, [!!comparison, loading])
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (
        e.code === 'Space' &&
        !e.repeat &&
        !(e.target instanceof Element && e.target.closest('textarea,input,select,button,[contenteditable]'))
      ) {
        e.preventDefault()
        show(true)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') show(false)
    }
    const unhold = () => show(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', unhold)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', unhold)
    }
  }, [])
  function point(e: PointerEvent): Point {
    const b = surface.current!.getBoundingClientRect()
    return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }
  }
  function tone(p: Point) {
    if (!image.current) return
    try {
      const color = samplePixel(image.current, p.x, p.y)
      if (gesture === 'ink' || gesture === 'paper') {
        if (w.patch) update({ patch: { ...w.patch, [gesture]: color } })
        draw('patch')
      } else {
        update({
          tint:
            gesture === 'sample'
              ? { ...w.tint, origin: color }
              : {
                  ...w.tint,
                  colors: w.tint.colors.map((s, i) =>
                    i === w.tint.active ? { name: '配色 ' + (i + 1), color } : s,
                  ),
                },
        })
        draw('idle')
      }
    } catch (e) {
      fail(errMsg(e))
    }
  }
  function pointerDown(e: PointerEvent<HTMLDivElement>) {
    if (review || compare || hold || !e.isPrimary || e.button !== 0 || !visible?.url) return
    if ((e.target as Element).closest('button,input')) return
    fail('')
    const p = point(e)
    if (sampling) {
      e.preventDefault()
      tone(p)
      return
    }
    if (!control) return
    let action = (e.target as HTMLElement).dataset.handle as Handle | undefined
    if (!action && ['area', 'protect', 'patch'].includes(gesture)) action = 'resize'
    if (!action) return
    surface.current?.setPointerCapture?.(e.pointerId)
    pan.current = { pid: e.pointerId, start: p, action, from: base ?? region(p, p) }
    e.preventDefault()
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = pan.current
    if (!d || d.pid !== e.pointerId) return
    trace(dragged(d, point(e)))
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = pan.current
    if (!d || d.pid !== e.pointerId) return
    pan.current = null
    trace(undefined)
    const b = dragged(d, point(e))
    if (d.action === 'sticker') {
      const sticker = {
        ...w.sale.sticker,
        x: clamp(round(b.x / (1 - b.w))),
        y: clamp(round(b.y / (1 - b.h))),
      }
      update({ sale: { ...w.sale, sticker } })
      return
    }
    if (b.w * width < 3 || b.h * height < 3) return
    const box = bounded(b)
    if (gesture === 'area') {
      update({ tint: { ...w.tint, box } })
      draw('idle')
    } else if (gesture === 'protect') {
      const protect = [...w.tint.protect, box].slice(0, 12)
      update({ tint: { ...w.tint, protect } })
      if (protect.length >= 12) draw('idle')
    } else if (gesture === 'patch') {
      update({ patch: w.patch ? { ...w.patch, box } : patchFor(box), remove: false })
    }
  }
  const detail = frame.sku || frame.label
  const previewOnly = !match && !!review && !!comparison
  return (
    <section className="cp-stage" aria-label="图片预览">
      <div className="cp-stage-head">
        <button
          className="cp-plain"
          aria-label="上一张"
          disabled={index <= 0 || (!!review && previewOnly)}
          onClick={() => go(item.frames[index - 1].id)}
        >
          <ChevronLeft size={16} />
        </button>
        <span className="cp-counter">
          {index + 1} / {item.count}
        </span>
        <button
          className="cp-plain"
          aria-label="下一张"
          disabled={index >= item.count - 1}
          onClick={() => go(item.frames[index + 1].id)}
        >
          <ChevronRight size={16} />
        </button>
        <strong title={detail}>{detail}</strong>
        <div className="grow" />
        {loading && <LoaderCircle size={15} className="spin" />}
        {w.tool !== 'batch' && !review && (
          <button
            className="cp-text-button"
            title="隐藏选区与识字框"
            aria-label="隐藏标注"
            aria-pressed={clean}
            onClick={() => hide(!clean)}
          >
            <SquareDashed size={15} />
            <span>{clean ? '显示标注' : '隐藏标注'}</span>
          </button>
        )}
        <button
          className="cp-text-button"
          aria-pressed={compare}
          disabled={!match || sampling}
          onClick={() => divide(!split)}
        >
          <Columns2 size={15} />
          前后对比
        </button>
      </div>
      <div className="cp-viewport" ref={root}>
        <div
          style={{
            width: Math.max(width + 2 * pad, extent.width),
            height: Math.max(height + 2 * pad, extent.height),
          }}
          className="cp-mat"
        >
          <div
            ref={surface}
            className={
              'cp-art' +
              (sampling
                ? ' picking'
                : control && ['patch', 'area', 'protect'].includes(gesture)
                  ? ' drawing'
                  : '')
            }
            style={{ width, height }}
            onPointerDown={pointerDown}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              pan.current = null
              trace(undefined)
            }}
            onLostPointerCapture={() => {
              pan.current = null
              trace(undefined)
            }}
          >
            {visible?.url ? (
              <img
                alt={'当前成片 · ' + frame.name}
                ref={image}
                src={visible.url}
                draggable={false}
                style={{
                  visibility:
                    !compare && candidate && (match || previewOnly) && !hold && !sampling
                      ? 'hidden'
                      : 'visible',
                }}
              />
            ) : visible?.error ? (
              <button onClick={() => reload((n) => n + 1)}>原图读取失败，重新载入</button>
            ) : (
              <Busy>载入图片</Busy>
            )}
            {candidate && (match || previewOnly) && !hold && !sampling && (
              <div
                className="cp-reveal"
                style={{ clipPath: compare ? 'inset(0 0 0 ' + ratio + '%)' : undefined }}
              >
                <img draggable={false} src={'data:image/png;base64,' + candidate} alt={label + '预览'} />
              </div>
            )}
            {control &&
              detected &&
              w.scan.lines.map((line, i) => {
                const p = fromLine(line, frame)
                const checked = w.scan.regions.some((r) => r.box.x === p.box.x && r.box.y === p.box.y)
                if (
                  line.text.length > 300 ||
                  (w.tool === 'translate' && (p.role === 'price' || protectedText(line.text)))
                )
                  return null
                return (
                  <button
                    key={i}
                    type="button"
                    className="cp-detection"
                    style={boxStyle(p.box)}
                    aria-label={'图上选择 ' + line.text}
                    aria-pressed={checked}
                    title={line.text}
                    onClick={() => pickLine(line)}
                  >
                    <i>{i + 1}</i>
                  </button>
                )
              })}
            {control && w.tool === 'variant' && (
              <>
                {(w.tint.box.w < 1 || w.tint.box.h < 1) && (
                  <i style={boxStyle(w.tint.box)} className="cp-region" />
                )}
                {w.tint.protect.map((box, i) => (
                  <i key={i} className="cp-region cp-preserve" style={boxStyle(box)}>
                    <small>{i + 1}</small>
                  </i>
                ))}
              </>
            )}
            {control && selected && (
              <div
                className={
                  'cp-bounds' + (isMark ? ' mark' : '') + (gesture === 'protect' ? ' protect' : '')
                }
                style={boxStyle(selected)}
                data-handle={isMark ? 'sticker' : 'move'}
              >
                {!isMark &&
                  w.tool === 'retouch' &&
                  (['nw', 'ne', 'sw', 'se'] as const).map((side) => (
                    <i data-handle={side} className={side} key={side} />
                  ))}
              </div>
            )}
            {compare && (
              <>
                <div className="cp-divider" style={{ left: ratio + '%' }}>
                  <i>
                    <GripVertical size={16} />
                  </i>
                </div>
                <div className="cp-compare-label">
                  <span>修改前</span>
                  <span>{label}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={ratio}
                  className="cp-wipe"
                  aria-label="前后对比滑块"
                  onChange={(e) => slide(+e.target.value)}
                />
              </>
            )}
          </div>
        </div>
      </div>
      {error && <Message close={() => fail('')}>{error}</Message>}
      {comparison && !match && !review ? (
        <button className="cp-stage-tip" onClick={() => go(comparison.target)}>
          当前图未改动，查看已修改图片 <ArrowLeftRight size={14} />
        </button>
      ) : (
        gestureTip[gesture] &&
        !compare &&
        !review &&
        !clean && (
          <div className="cp-stage-tip">
            {gestureTip[gesture]}
            {sampling && (
              <button aria-label="结束吸色" onClick={() => draw(w.tool === 'variant' ? 'idle' : 'patch')}>
                <X size={13} />
              </button>
            )}
          </div>
        )
      )}
      <div className="cp-stage-foot">
        <small>
          {cw} × {ch} px
        </small>
        <div className="cp-zoom">
          <button
            onClick={() => enlarge((v) => Math.max(0.5, v - 0.25))}
            disabled={zoom <= 0.5}
            aria-label="缩小"
          >
            <Minus size={14} />
          </button>
          <button onClick={() => enlarge(1)} title="恢复适应窗口" aria-label="适应窗口">
            <Scan size={13} />
            {Math.round(size * 100)}%
          </button>
          <button
            onClick={() => enlarge((v) => Math.min(4, v + 0.25))}
            disabled={zoom >= 4}
            aria-label="放大"
          >
            <Plus size={14} />
          </button>
        </div>
        <button
          className="cp-hold"
          disabled={!match}
          aria-label="按住查看修改前"
          title="按住或按空格查看修改前"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId)
            show(true)
          }}
          onPointerUp={() => show(false)}
          onPointerCancel={() => show(false)}
          onLostPointerCapture={() => show(false)}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') show(true)
          }}
          onKeyUp={() => show(false)}
          onBlur={() => show(false)}
        >
          <Eye size={15} />
          {hold ? '修改前' : '按住看原图'}
        </button>
      </div>
    </section>
  )
}
