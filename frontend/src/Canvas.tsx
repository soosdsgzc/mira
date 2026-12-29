import {
  memo,
  useMemo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as PE,
} from 'react'
import {
  ArrowLeftRight,
  ChevronDown,
  CircleHelp,
  Columns2,
  Crop,
  Ellipsis,
  Focus,
  FolderOpen,
  Hand,
  Image,
  ImagePlus,
  Layers,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  ScanLine,
  ScanSearch,
  Scissors,
  SlidersHorizontal,
  Sparkle,
  Sun,
  Type,
  WandSparkles,
  Brush,
  PanelsTopLeft,
} from 'lucide-react'
import {
  GalleryHorizontalEnd,
  SquareDashedMousePointer,
  ShieldCheck,
  MessageCircle,
} from 'lucide-react'
import { Overlay } from './Layers'
import { ratios, type Side } from './design'
import { Print, useArtwork, type Artwork } from './Artwork'
import { Inspector } from './Inspector'
import { StudioMark } from './StudioMark'
import { defaultBoard, placement, type Board } from './recipe'
import { ctx, surface } from './render'
import type { Channel } from './api'
import { clamp, fromAsset, layout, type Picture } from './document'
import type { Studio } from './studio'
import { Button, Photo, Select } from './ui'

export function Tools({ s }: { s: Studio }) {
  const { doc, edit } = s
  return (
    <nav className="tools glass" aria-label="画布工具">
      <Button
        icon={MousePointer2}
        label="选择与移动图片 V"
        active={s.tool === 'pick'}
        onClick={() => s.setTool('pick')}
      />
      <Button
        icon={Hand}
        label="平移画布 H"
        active={s.tool === 'hand'}
        onClick={() => s.setTool('hand')}
      />
      <hr />
      <Button
        icon={ScanLine}
        label="构图辅助线"
        active={doc.guide}
        onClick={() => edit({ guide: !doc.guide })}
      />
      <Button icon={Crop} label="多画板排版与扩图" onClick={() => s.setPage('boards')} />
      <Button icon={ImagePlus} label="导入图片 I" onClick={() => s.choose()} />
      <hr />
      <Button
        icon={WandSparkles}
        label="识图写词"
        onClick={() => s.submit('analyze_product_image')}
      />
      <Button icon={Scissors} label="智能抠图" onClick={() => s.submit('extract_product_mask')} />
      <Button icon={Sun} label="光影控制" onClick={() => s.inspect(0)} />
      <hr />
      <Button
        icon={SquareDashedMousePointer}
        active={s.design.marquee}
        label="框选图层"
        onClick={() => {
          s.setTool('pick')
          s.design.box(!s.design.marquee)
        }}
      />
      <Button
        icon={GalleryHorizontalEnd}
        label="智能排版与沉浸选稿"
        onClick={() => s.setPage('gallery')}
      />
      <Button icon={ShieldCheck} label="商品保真与细节核对" onClick={() => s.setPage('proof')} />
      <Button icon={Type} label="添加文案预览" onClick={() => s.setPage('text')} />
      <Button icon={FolderOpen} label="素材库" onClick={() => s.setPage('assets')} />
      <Button icon={Columns2} label="版本对比 C" onClick={() => s.setPage('compare')} />
      <hr />
      <Button icon={CircleHelp} label="快捷键与帮助" onClick={() => s.setPage('help')} />
    </nav>
  )
}
// Sample the actual protected patch in board coordinates. Guides are DOM-only.
function RegionGuide({
  mask,
  channel,
  board,
}: {
  mask: HTMLCanvasElement
  channel: Channel
  board: Board
}) {
  const region = useMemo(() => {
    const { x, y, w, h } = placement(mask, channel, board)
    const n = 160,
      small = surface(n, n),
      g = ctx(small)
    g.scale(n / channel.width, n / channel.height)
    g.drawImage(mask, x, y, w, h)
    const data = g.getImageData(0, 0, n, n).data
    let left = n,
      right = -1,
      top = n,
      bottom = -1
    for (let i = 0; i < n * n; i++) {
      if (data[i * 4 + 3] < 10) continue
      const u = i % n,
        v = Math.floor(i / n)
      left = Math.min(left, u)
      right = Math.max(right, u)
      top = Math.min(top, v)
      bottom = Math.max(bottom, v)
    }
    if (right < left) return
    return {
      left: (left / n) * 100 + '%',
      top: (top / n) * 100 + '%',
      width: ((right - left + 1) / n) * 100 + '%',
      height: ((bottom - top + 1) / n) * 100 + '%',
    }
  }, [mask, channel, board])
  return region ? (
    <div className="region-guide" style={region}>
      <span>01</span>
    </div>
  ) : (
    <small className="region-empty">当前画面无可用选区</small>
  )
}
function Art({ s, art, side, channel }: { s: Studio; art: Artwork; side: Side; channel: Channel }) {
  const e = art.recipe
  const active = s.design.side === side
  const tone = active && !s.design.hold ? s.design.preview?.tone : undefined
  const recipe = tone
    ? {
        ...e,
        boards: {
          ...e.boards,
          [channel.key]: { ...(e.boards[channel.key] ?? defaultBoard), tone },
        },
      }
    : e
  const visible = !s.doc.hidden.includes(side)
  return (
    <>
      <div className="art composed">
        {visible && <Print a={art} channel={channel} recipe={recipe} />}
        {visible &&
          active &&
          s.doc.chat &&
          s.design.matches &&
          s.design.draft.local &&
          art.masks &&
          !s.design.hold &&
          !s.design.ids.length && (
            <RegionGuide mask={art.masks.patch} channel={channel} board={s.design.board} />
          )}
        {s.doc.guide && <span className="guides" />}
      </div>
      {visible && s.tool !== 'hand' && (
        <Overlay s={s} side={side} items={e.boards[channel.key]?.items ?? []} />
      )}
    </>
  )
}
const BoardArt = memo(Art)

export function rulerInterval(zoom: number) {
  return zoom < 0.3 ? 500 : zoom < 0.6 ? 200 : zoom < 1.5 ? 100 : zoom < 3 ? 50 : 20
}

export function Rulers({ zoom, pan }: { zoom: number; pan: { x: number; y: number } }) {
  const unit = rulerInterval(zoom)
  const step = unit * zoom
  return (
    <>
      {(['x', 'y'] as const).map((k) => (
        <div
          className={'ruler ruler-' + k}
          key={k}
          style={{ '--step': step + 'px', '--origin': (pan[k] % step) + 'px' } as CSSProperties}
        >
          {Array.from(
            { length: Math.ceil((k === 'x' ? innerWidth : innerHeight) / step) + 2 },
            (_, i) => {
              const n = i - 1 - Math.floor(pan[k] / step)
              return (
                <span key={n} style={{ [k === 'x' ? 'left' : 'top']: n * step + pan[k] }}>
                  {n * unit}
                </span>
              )
            },
          )}
        </div>
      ))}
    </>
  )
}
function ContextBar({ s }: { s: Studio }) {
  return (
    <div className="context glass row">
      <Button label="智能换景" onClick={() => s.setPage('scene')}>
        换景
      </Button>
      <Button icon={Scissors} label="主体修边" onClick={() => s.setPage('mask')}>
        修边
      </Button>
      <Button icon={Brush} label="局部重绘" onClick={() => s.setPage('paint')}>
        重绘
      </Button>
      <Button icon={PanelsTopLeft} label="画板排版" onClick={() => s.setPage('boards')}>
        画板
      </Button>
      <Button icon={Sun} label="调整光影" onClick={() => s.inspect(0)}>
        光影
      </Button>
      <Button icon={Columns2} label="版本对比" onClick={() => s.setPage('compare')}>
        对比
      </Button>
      <Button icon={Ellipsis} label="图片属性" onClick={() => s.inspect(1)} />
    </div>
  )
}
const BoardTools = memo(ContextBar)

export function Canvas({ s }: { s: Studio }) {
  const [narrow, set] = useState(window.innerWidth <= 760)
  useEffect(() => {
    const resize = () => set(window.innerWidth <= 760)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const artwork = {
    a: useArtwork(s, !narrow || s.design.side === 'a' ? s.a : undefined),
    b: useArtwork(s, !narrow || s.design.side === 'b' ? s.b : undefined),
  }
  return (
    <>
      <Viewport s={s} narrow={narrow} artwork={artwork} />
      {s.inspector && <Inspector s={s} art={artwork[s.design.side]} />}
    </>
  )
}

type Transform = Partial<typeof layout>
function Viewport({
  s,
  narrow,
  artwork,
}: {
  s: Studio
  narrow: boolean
  artwork: Record<Side, Artwork>
}) {
  const { edit, a, b } = s
  // Preview only geometry while the pointer is moving. Persist one undoable edit per gesture.
  const pending = useRef<Transform | null>(null)
  const [preview, show] = useState<Transform | null>(null)
  const frame = useRef(0),
    idle = useRef(0)
  const doc = preview ? { ...s.doc, ...preview } : s.doc
  function paint(delta: Transform) {
    pending.current = { ...pending.current, ...delta }
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        show(pending.current)
      })
  }
  function commit() {
    if (!pending.current) return
    cancelAnimationFrame(frame.current)
    window.clearTimeout(idle.current)
    frame.current = 0
    edit(pending.current, drag.current ? 'drag' : 'wheel')
    pending.current = null
    show(null)
  }
  const drag = useRef<{
    x: number
    y: number
    key: 'a' | 'b' | 'pan'
    original: { x: number; y: number }
  } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [moving, move] = useState(false)
  const handleWheel = useEffectEvent((e: WheelEvent) => {
    e.preventDefault()
    const { pan, zoom } = { ...s.writer.current, ...pending.current }
    if (e.ctrlKey || e.metaKey || e.altKey)
      paint({ zoom: clamp(zoom * Math.exp(-e.deltaY * 0.01), 0.15, 5) })
    else paint({ pan: { x: pan.x - e.deltaX, y: pan.y - e.deltaY } })
    window.clearTimeout(idle.current)
    idle.current = window.setTimeout(commit, 110)
  })
  const finishMotion = useEffectEvent(commit)
  useEffect(() => {
    const el = ref.current!
    const wheel = (e: WheelEvent) => handleWheel(e)
    const finish = () => finishMotion()
    const events = ['pagehide', 'pointerdown', 'keydown', 'blur'] as const
    el.addEventListener('wheel', wheel, { passive: false })
    for (const name of events) window.addEventListener(name, finish, true)
    return () => {
      el.removeEventListener('wheel', wheel)
      for (const name of events) window.removeEventListener(name, finish, true)
      finish()
    }
  }, [])
  const start = (e: PE, side?: 'a' | 'b') => {
    if ((e.target as HTMLElement).closest('button,select') || e.button === 2) return
    e.stopPropagation()
    const key = e.button === 1 || s.tool === 'hand' || !side ? 'pan' : side
    if (key !== 'pan') s.design.select([], key)
    drag.current = { x: e.clientX, y: e.clientY, key, original: doc[key] }
    ref.current?.setPointerCapture(e.pointerId)
    move(true)
  }
  const update = (e: PE) => {
    const d = drag.current
    if (!d) return
    paint({ [d.key]: { x: d.original.x + e.clientX - d.x, y: d.original.y + e.clientY - d.y } })
  }
  const end = () => {
    commit()
    drag.current = null
    move(false)
  }
  const single = !a || !b || narrow
  const channel = (side: Side) =>
    s.service.channels.find((c) => c.key === ratios(doc)[side]) ?? s.service.channels[0]
  const aspect = (side: Side) => channel(side).width / channel(side).height
  const total = single ? aspect(s.design.side) : aspect('a') + aspect('b')
  const zoom = (n: number) => edit({ zoom: clamp(n, 0.15, 5) }, 'zoom')
  const render = (pic: Picture | undefined, key: 'a' | 'b') => {
    if (!pic || (narrow && s.design.side !== key)) return null
    const active = s.design.side === key
    const label =
      (channel(key).key === '1:1' ? '主图' : aspect(key) < 1 ? '竖版' : '横版') + ' · ' + pic.name
    return (
      <article
        key={key}
        className={'board ' + (active ? 'chosen' : '')}
        style={
          {
            '--zoom': doc.zoom,
            '--aspect': aspect(key),
            transform:
              'translate(' + (doc.pan.x + doc[key].x) + 'px,' + (doc.pan.y + doc[key].y) + 'px)',
          } as CSSProperties
        }
        onPointerDown={(e) => start(e, key)}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) s.setPage('compare')
        }}
      >
        <div className="board-name row">
          <button className="row min-w-0" onClick={() => s.design.select([], key)}>
            <Layers size={19} />
            <span className="truncate">{label}</span>
          </button>
          <div className="grow" />
          <small>
            {channel(key).width} × {channel(key).height}
          </small>
          <Button
            icon={Ellipsis}
            label={label + ' · 详情'}
            onClick={() => {
              s.design.select([], key)
              s.inspect(1)
            }}
          />
        </div>
        <BoardArt s={s} art={artwork[key]} side={key} channel={channel(key)} />
        {active && (
          <>
            <span className="outline">
              <b />
              <b />
              <b />
              <b />
            </span>
            {!s.design.ids.length && <BoardTools s={s} />}
          </>
        )}
      </article>
    )
  }
  return (
    <>
      <div
        ref={ref}
        className={'canvas ' + (moving ? 'moving' : s.tool === 'hand' ? 'hand' : '')}
        onPointerDown={(e) => start(e)}
        onPointerMove={update}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
      >
        <Rulers zoom={doc.zoom} pan={doc.pan} />
        <div
          className={'boards staging ' + (single ? 'single' : '')}
          style={{ '--total': total } as CSSProperties}
        >
          {render(a, 'a')}
          {render(b, 'b')}
          {!a && !b && (
            <button className="importzone" onClick={() => s.choose()}>
              <ImagePlus size={36} strokeWidth={1.3} />
              <strong>拖入商品图，或点击导入</strong>
              <span>JPG、PNG、WebP · 最大 20 MB</span>
            </button>
          )}
        </div>
      </div>
      {narrow && a && b && (
        <Button
          icon={ArrowLeftRight}
          label="切换图片"
          className="swap glass"
          onClick={() => s.design.select([], s.design.side === 'a' ? 'b' : 'a')}
        >
          切换 {doc.selected === 'a' ? 'B' : 'A'}
        </Button>
      )}
      <div className="zoom row">
        <div className="glass row">
          <Button icon={Minus} label="缩小" onClick={() => zoom(doc.zoom - 0.1)} />
          <button title="重置缩放" onClick={() => zoom(1)}>
            {Math.round(doc.zoom * 100)}%
          </button>
          <Button icon={Plus} label="放大" onClick={() => zoom(doc.zoom + 0.1)} />
        </div>
        <Button
          icon={Maximize}
          className="glass"
          label="整理并适应画布"
          onClick={() => edit(layout)}
        />
      </div>
    </>
  )
}
export function Composer({ s }: { s: Studio }) {
  const { doc, edit, selected, refAsset, running } = s
  const ref = useRef<HTMLTextAreaElement>(null)
  return (
    <section className="composer glass assistant-dock">
      <div className="prompt row">
        <StudioMark />
        <button
          className="row target"
          onClick={() => s.setPage('assets')}
          title="选择生成原图"
          aria-label="选择生成原图"
        >
          {selected ? (
            <Photo pic={s.demo ? selected : s.asset ? fromAsset(s.asset) : selected} />
          ) : (
            <Image size={24} />
          )}
          <span className="bevel row">
            {s.demo ? selected?.name + ' · 示例图' : s.asset ? '商品原图' : '导入商品'}
            <ChevronDown size={15} />
          </span>
        </button>
        <i className="vr" />
        <textarea
          ref={ref}
          aria-label="创作提示词"
          placeholder="描述想要的场景、构图和光线…"
          value={doc.prompt}
          rows={1}
          maxLength={2000}
          onChange={(e) => edit({ prompt: e.target.value }, 'prompt')}
          onKeyDown={(e) => {
            if (
              !(e.metaKey || e.ctrlKey) ||
              e.key !== 'Enter' ||
              e.nativeEvent.isComposing ||
              e.altKey ||
              e.shiftKey
            )
              return
            e.preventDefault()
            e.stopPropagation()
            if (s.busy) return
            if (running) s.setPage('queue')
            else s.submit()
          }}
        />
      </div>
      <div className="compose-actions row">
        <Button icon={Plus} className="bevel add" label="添加商品图" onClick={() => s.choose()} />
        <Button
          icon={refAsset ? undefined : Image}
          label="参考图"
          className="bevel reference"
          onClick={() => (refAsset ? s.setPage('assets') : s.choose('reference'))}
        >
          {refAsset && <Photo pic={fromAsset(refAsset)} />}
          <span>参考图</span>
          <ChevronDown size={14} />
        </Button>
        <Button
          icon={ScanSearch}
          label="分析商品原图"
          className="bevel canvas-profile"
          disabled={s.busy || !(s.asset || s.demo)}
          onClick={() => void s.act(s.analyzeCanvas)}
        />
        <div className="segment row bevel">
          {(['draft', 'refine'] as const).map((v) => (
            <button key={v} aria-pressed={doc.mode === v} onClick={() => edit({ mode: v })}>
              {v === 'draft' ? '草图' : '精修'}
            </button>
          ))}
        </div>
        <Select
          value={doc.ratio}
          label="导出比例"
          items={s.service.channels.map((c) => [c.key, c.key])}
          change={(v) => s.design.setRatio(v as typeof doc.ratio)}
        />
        <Button
          icon={MessageCircle}
          label="AI 对话"
          onClick={() => {
            s.inspect(2)
          }}
        />
        <Button icon={SlidersHorizontal} label="创作设置" onClick={() => s.setPage('settings')} />
        <div className="grow" />
        <Button
          label={running ? '查看进度' : '生成'}
          icon={running ? Focus : Sparkle}
          disabled={s.busy}
          className="primary generate"
          onClick={() => (running ? s.setPage('queue') : s.submit())}
        >
          {running ? Math.round(running.progress * 100) + '%' : '生成'}
          <kbd>⌘↵</kbd>
        </Button>
      </div>
    </section>
  )
}
