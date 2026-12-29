import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import {
  AlertTriangle,
  Brush,
  CheckCircle2,
  Eraser,
  Frame,
  Move,
  RotateCcw,
  ShieldCheck,
  Sun,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react'
import css from './stage.css?inline'
import type { Art } from '../event/api'
import {
  DEFAULT_OVERLAY_BOX,
  DEFAULT_LENGTH,
  DEFAULT_LIGHT,
  DEFAULT_SHADE,
  DEFAULT_SOFT,
  FLOOR_HINT,
  SHAPES,
  SIZES,
  SUGGESTED_FLOOR,
  type Format,
  type Frame as LoftFrame,
  type Pose,
  type Product,
  type Rect,
  type Scene,
  type Shape,
  type Stroke,
} from './model'
import { backgroundRect, diagnose, layout, overlayRect, paint, type Layout } from './render'

export type StageProps = {
  scene: Scene
  product: Product
  format: Format
  art: Art
  pose: Pose
  onScene: (s: Scene) => void
  onPose: (p: Pose) => void
  onProtect: (r: Rect | null) => void
  onShape: (s: Shape) => void
  onFormat: (f: Format) => void
  onUpload: (which: 'background' | 'overlay') => void
  /** 当前商品的绝对阴影强度 0~1；不传表示跟随共享场景 shade */
  productShade?: number
  /** 单张阴影调整：数值为 0~1 绝对强度，null 表示恢复跟随共享场景 */
  onProductShade?: (value: number | null) => void
  disabled: boolean
}

type Tool = 'product' | 'overlay' | 'brush' | 'erase' | 'floor' | 'protect'

const TOOLS: { id: Tool; label: string; icon: typeof Move; hint: string }[] = [
  { id: 'product', label: '商品', icon: Move, hint: '拖动商品移动；拖右下角圆点等比缩放；方向键微调，Shift 加速，加减号缩放' },
  { id: 'overlay', label: '前景', icon: Frame, hint: '拖动前景素材移动位置，拖右下角圆点调整大小' },
  { id: 'brush', label: '画笔', icon: Brush, hint: '把背景照片上的松枝、台沿等涂到商品前方' },
  { id: 'erase', label: '擦除', icon: Eraser, hint: '擦掉画在商品前方的背景笔刷，让商品重新露出' },
  { id: 'floor', label: '桌面', icon: Sun, hint: '拖动摆放线、两端和留白线，调整桌面位置、留白与台面范围' },
  { id: 'protect', label: '保护框', icon: ShieldCheck, hint: '在商品标签上拖出保护区；松枝或笔刷压住时提醒' },
]

const SHAPE_LABEL: Record<Shape, string> = { tall: '高瓶', jar: '矮罐', box: '盒装' }
const FORMAT_LABEL: Record<Format, string> = { sq: '方图', pt: '竖版' }

const BLUE = '#4d86d8'
const WARN = '#c65f3a'
const TAU = Math.PI * 2

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const clamp01 = (v: number) => clamp(v, 0, 1)
const round4 = (v: number) => Math.round(v * 10000) / 10000
const pct = (v: number) => {
  const n = v * 100
  const r = Math.round(n)
  if (Math.abs(n - r) < 0.05) return r + '%'
  return (Math.round(n * 10) / 10 + '').replace(/\.0$/, '') + '%'
}

/** 前景素材可能有意超出画幅（如松枝只探进右下角），选中框与拖动圆点取画布内的可见部分 */
function visibleRect(r: Rect): Rect | null {
  const x0 = Math.max(0, r.x)
  const y0 = Math.max(0, r.y)
  const x1 = Math.min(1, r.x + r.w)
  const y1 = Math.min(1, r.y + r.h)
  if (!(x1 > x0) || !(y1 > y0)) return null
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

function patchFrame(scene: Scene, format: Format, patch: Partial<LoftFrame>): Scene {
  return {
    ...scene,
    frames: {
      ...scene.frames,
      [format]: { ...scene.frames[format], ...patch },
    },
  }
}

function withBox(scene: Scene, box: Rect): Scene {
  return { ...scene, overlayBox: { x: round4(box.x), y: round4(box.y), w: round4(box.w), h: round4(box.h) } }
}

function canvasPointer(cv: HTMLCanvasElement, clientX: number, clientY: number) {
  const r = cv.getBoundingClientRect()
  const hasBox = r.width > 0 && r.height > 0
  const x = hasBox ? clientX - r.left : clientX
  const y = hasBox ? clientY - r.top : clientY
  const w = hasBox ? r.width : cv.width || 1
  const h = hasBox ? r.height : cv.height || 1
  return { nx: x / w, ny: y / h, w, h }
}

type ProductMove = { kind: 'product-move'; startX: number; startY: number; base: Pose; next: Pose; moved: boolean }
type ProductScale = {
  kind: 'product-scale'
  base: Pose
  next: Pose
  anchorX: number
  anchorY: number
  startDist: number
  moved: boolean
}
type OverlayMove = {
  kind: 'overlay-move'
  startX: number
  startY: number
  baseScene: Scene
  base: Rect
  nextScene: Scene
  moved: boolean
}
type OverlayResize = {
  kind: 'overlay-resize'
  topX: number
  topY: number
  baseW: number
  baseH: number
  startDist: number
  baseScene: Scene
  nextScene: Scene
  moved: boolean
}
type FloorDrag = {
  kind: 'floor'
  axis: 'floor' | 'head' | 'left' | 'right'
  startX: number
  startY: number
  baseScene: Scene
  baseFrame: LoftFrame
  nextScene: Scene
  moved: boolean
}
type ProtectMove = {
  kind: 'protect-move'
  startX: number
  startY: number
  imageRect: Rect
  base: Rect
  next: Rect
  moved: boolean
}
type ProtectResize = {
  kind: 'protect-resize'
  imageRect: Rect
  base: Rect
  next: Rect
  moved: boolean
}
type ProtectNew = {
  kind: 'protect-new'
  imageRect: Rect
  anchorU: number
  anchorV: number
  next: Rect | null
  moved: boolean
}
type BrushDrag = {
  kind: 'brush'
  tool: 'keep' | 'erase'
  baseScene: Scene
  bg: { rect: Rect; iw: number; ih: number }
  stroke: Stroke
  lastX: number
  lastY: number
  nextScene: Scene
  moved: boolean
  full: boolean
}
type Gesture =
  | ProductMove
  | ProductScale
  | OverlayMove
  | OverlayResize
  | FloorDrag
  | ProtectMove
  | ProtectResize
  | ProtectNew
  | BrushDrag

type SliderPending =
  | { kind: 'scene'; value: Scene }
  | { kind: 'pose'; value: Pose }
  | { kind: 'productShade'; value: number }

function Range(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  text: string
  disabled?: boolean
  hint?: string
  onDown?: () => void
  onUp?: () => void
  onChange: (v: number) => void
}) {
  const id = useId()
  const span = props.max - props.min
  const fill = span > 0 ? clamp((props.value - props.min) / span, 0, 1) * 100 : 0
  return (
    <div className="lfCtl">
      <div className="lfCtlTop">
        <label htmlFor={id}>{props.label}</label>
        <span className="lfVal">{props.text}</span>
      </div>
      <input
        id={id}
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        aria-valuetext={props.text}
        style={{ '--lf-fill': fill.toFixed(2) + '%' } as CSSProperties}
        onPointerDown={props.onDown}
        onPointerUp={props.onUp}
        onPointerCancel={props.onUp}
        onBlur={props.onUp}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      {props.hint ? <small className="lfCtlHint">{props.hint}</small> : null}
    </div>
  )
}

/* ------------------------------- 辅助线 ------------------------------- */

function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  W: number,
  H: number,
  color = '#2e5d9c',
  font = 18,
) {
  const tw = Math.max(0, text.length) * font * 0.98 + 18
  const th = font + 12
  const left = clamp(x, 6, Math.max(6, W - tw - 6))
  const top = clamp(y, 6, Math.max(6, H - th - 6))
  ctx.save()
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.strokeStyle = 'rgba(77,134,216,0.28)'
  ctx.lineWidth = 1
  ctx.beginPath()
  const r = th / 2
  ctx.moveTo(left + r, top)
  ctx.lineTo(left + tw - r, top)
  ctx.arc(left + tw - r, top + r, r, -Math.PI / 2, Math.PI / 2)
  ctx.lineTo(left + r, top + th)
  ctx.arc(left + r, top + r, r, Math.PI / 2, (Math.PI * 3) / 2)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = color
  ctx.font = `500 ${font}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, left + 9, top + th / 2 + 1)
  ctx.restore()
}

function handleDot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, r = 8, square = false) {
  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = color
  ctx.lineWidth = 2.4
  ctx.beginPath()
  if (square) {
    ctx.rect(x - r, y - r, r * 2, r * 2)
  } else {
    ctx.arc(x, y, r, 0, TAU)
  }
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

function dashedStroke(
  ctx: CanvasRenderingContext2D,
  color: string,
  width: number,
  dash: number[] | null,
  draw: () => void,
) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.setLineDash(dash ?? [])
  ctx.beginPath()
  draw()
  ctx.stroke()
  ctx.restore()
}

function drawGuides(
  ctx: CanvasRenderingContext2D,
  cv: HTMLCanvasElement,
  sc: Scene,
  format: Format,
  art: Art,
  lay: Layout,
  tool: Tool,
  hover: { x: number; y: number } | null,
  radius: number,
  issues: string[],
) {
  const W = cv.width || 1
  const H = cv.height || 1
  const X = (n: number) => n * W
  const Y = (n: number) => n * H
  const k = W / 1080
  const font = Math.max(14, Math.round(19 * k))
  const frame = lay.frame
  const floorY = Y(frame.floor)
  const headY = Y(frame.head)
  const leftX = X(frame.left)
  const rightX = X(frame.right)
  const lineW = Math.max(1.5, 2.2 * k)

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // 上方标题留白
  ctx.fillStyle = 'rgba(77,134,216,0.055)'
  ctx.fillRect(0, 0, W, headY)
  dashedStroke(ctx, 'rgba(77,134,216,0.45)', Math.max(1, 1.4 * k), [7 * k, 7 * k], () => {
    ctx.moveTo(0, headY)
    ctx.lineTo(W, headY)
  })
  // 台面左右范围
  dashedStroke(ctx, 'rgba(77,134,216,0.32)', Math.max(1, 1.3 * k), [5 * k, 8 * k], () => {
    ctx.moveTo(leftX, headY)
    ctx.lineTo(leftX, floorY)
    ctx.moveTo(rightX, headY)
    ctx.lineTo(rightX, floorY)
  })
  pill(ctx, '标题留白', 12, Math.max(10, headY / 2 - (font + 12) / 2), W, H, '#3d6ba6', font)

  // 摆放线：白色衬底 + 冰川蓝主线
  ctx.save()
  ctx.globalAlpha = 0.65
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = lineW + 5 * k
  ctx.beginPath()
  ctx.moveTo(leftX, floorY)
  ctx.lineTo(rightX, floorY)
  ctx.stroke()
  ctx.restore()
  const floorActive = tool === 'floor'
  dashedStroke(ctx, floorActive ? BLUE : 'rgba(77,134,216,0.85)', floorActive ? lineW + 0.8 * k : lineW, null, () => {
    ctx.moveTo(leftX, floorY)
    ctx.lineTo(rightX, floorY)
  })
  handleDot(ctx, leftX, floorY, BLUE, 8 * k)
  handleDot(ctx, rightX, floorY, BLUE, 8 * k)
  handleDot(ctx, (leftX + rightX) / 2, headY, BLUE, 6.5 * k)
  pill(ctx, `摆放线 ${pct(frame.floor)}`, leftX + 10 * k, floorY - (font + 26) * k, W, H, '#2e5d9c', font)

  // 商品外框与缩放圆点
  const bx = X(lay.box.x)
  const by = Y(lay.box.y)
  const bw = X(lay.box.w)
  const bh = Y(lay.box.h)
  const prodActive = tool === 'product'
  dashedStroke(
    ctx,
    prodActive ? 'rgba(77,134,216,0.78)' : 'rgba(77,134,216,0.28)',
    Math.max(1.2, 1.6 * k),
    [6 * k, 6 * k],
    () => {
      ctx.rect(bx, by, bw, bh)
    },
  )
  if (prodActive) {
    const hx = bx + bw
    const hy = by + bh
    handleDot(ctx, hx, hy, BLUE, 9 * k)
    ctx.save()
    ctx.strokeStyle = BLUE
    ctx.lineWidth = Math.max(1.4, 1.8 * k)
    ctx.beginPath()
    ctx.moveTo(hx - 4 * k, hy - 4 * k)
    ctx.lineTo(hx + 4 * k, hy + 4 * k)
    ctx.moveTo(hx + 4 * k, hy - 4 * k)
    ctx.lineTo(hx - 4 * k, hy + 4 * k)
    ctx.stroke()
    ctx.restore()
  }

  // 前景素材选中框
  const oimg = sc.overlay ? art?.[sc.overlay] : null
  if (oimg && oimg.naturalWidth !== 0 && oimg.width) {
    const ow = oimg.naturalWidth || oimg.width
    const oh = oimg.naturalHeight || oimg.height
    if (ow > 0 && oh > 0) {
      const r = overlayRect(sc, format, ow, oh)
      const v = visibleRect(r)
      if (tool === 'overlay' && v) {
        const ox = X(v.x)
        const oy = Y(v.y)
        const oWidth = X(v.w)
        const oHeight = Y(v.h)
        dashedStroke(ctx, 'rgba(61,120,205,0.9)', Math.max(1.4, 1.9 * k), [9 * k, 6 * k], () => {
          ctx.rect(ox, oy, oWidth, oHeight)
        })
        handleDot(ctx, ox, oy, BLUE, 7 * k, true)
        // 前景贴到画幅右下边缘时，把缩放圆点往画内收一点，保证完整可见、好点按
        const cornerX = clamp(X(v.x + v.w), 11 * k, W - 11 * k)
        const cornerY = clamp(Y(v.y + v.h), 11 * k, H - 11 * k)
        handleDot(ctx, cornerX, cornerY, BLUE, 9 * k, true)
        pill(ctx, '前景素材', ox + 6 * k, oy - (font + 16) * k, W, H, '#2e5d9c', font)
      }
    }
  }

  // 标签保护区
  if (lay.protect) {
    const pr = lay.protect
    const px = X(pr.x)
    const py = Y(pr.y)
    const pw = X(pr.w)
    const ph = Y(pr.h)
    const warn = issues.some((m) => m.includes('保护区'))
    const color = warn ? WARN : '#3f7fe0'
    ctx.save()
    ctx.fillStyle = warn ? 'rgba(198,95,58,0.12)' : 'rgba(63,127,224,0.10)'
    ctx.fillRect(px, py, pw, ph)
    ctx.restore()
    dashedStroke(ctx, color, Math.max(1.5, 2.2 * k), warn ? [9 * k, 6 * k] : null, () => {
      ctx.rect(px, py, pw, ph)
    })
    handleDot(ctx, px, py, color, 6 * k, true)
    handleDot(ctx, px + pw, py, color, 6 * k, true)
    handleDot(ctx, px, py + ph, color, 6 * k, true)
    handleDot(ctx, px + pw, py + ph, color, 8.5 * k, true)
    pill(ctx, warn ? '保护区被遮挡' : '标签保护区', px + 4 * k, py - (font + 14) * k, W, H, warn ? '#a84526' : '#2f5fa3', font)
  }

  // 画笔光标
  if ((tool === 'brush' || tool === 'erase') && hover) {
    const bg = backgroundRect(sc, format, art)
    const short = Math.min(bg.iw, bg.ih)
    const rx = (radius * short * bg.rect.w * W) / bg.iw
    const cx = hover.x * W
    const cy = hover.y * H
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, Math.max(2, rx), 0, TAU)
    ctx.fillStyle = tool === 'erase' ? 'rgba(198,95,58,0.10)' : 'rgba(77,134,216,0.10)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'
    ctx.lineWidth = Math.max(3, 4 * k)
    ctx.stroke()
    ctx.strokeStyle = tool === 'erase' ? WARN : BLUE
    ctx.lineWidth = Math.max(1.5, 2 * k)
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()
}

/* ------------------------------- Stage ------------------------------- */

export default function Stage(props: StageProps) {
  const { scene, product, format, art, pose, productShade, onProductShade, disabled } = props
  const { onScene, onPose, onProtect, onShape, onFormat, onUpload } = props

  const [previewScene, setPreviewScene] = useState<Scene | null>(null)
  const [previewPose, setPreviewPose] = useState<Pose | null>(null)
  const [previewProtect, setPreviewProtect] = useState<{ value: Rect | null } | null>(null)
  const [previewShade, setPreviewShade] = useState<{ value: number } | null>(null)
  const [tool, setTool] = useState<Tool>('product')
  const [radius, setRadius] = useState(0.035)
  const [notice, setNotice] = useState('')
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const slider = useRef<{ active: boolean; pending: SliderPending | null }>({ active: false, pending: null })
  const statusId = useId()

  // 外部数据更新后，丢弃已经提交过的本地预览
  useEffect(() => {
    setPreviewScene(null)
  }, [scene])
  useEffect(() => {
    setPreviewPose(null)
  }, [pose, format, product.id])
  useEffect(() => {
    setPreviewProtect(null)
  }, [product.protect, product.id])
  useEffect(() => {
    setPreviewShade(null)
  }, [productShade, product.id, format])

  const sc = previewScene ?? scene
  const po = previewPose ?? pose
  const protect = previewProtect ? previewProtect.value : product.protect
  const validProductShade =
    typeof productShade === 'number' && Number.isFinite(productShade) ? clamp01(productShade) : undefined
  const paintShade = previewShade ? previewShade.value : validProductShade
  const hasCustomShade = previewShade !== null || validProductShade !== undefined
  const shadeValue = previewShade ? previewShade.value : validProductShade !== undefined ? validProductShade : sc.shade
  const ep = useMemo<Product>(
    () => (protect === product.protect ? product : { ...product, protect }),
    [product, protect],
  )
  const lay = useMemo(() => layout(sc, ep, format, art, po), [sc, ep, format, art, po])
  const diag = useMemo(() => diagnose(sc, ep, format, art, po), [sc, ep, format, art, po])
  const issues = diag.issues
  const currentTool = TOOLS.find((t) => t.id === tool) ?? TOOLS[0]

  function commitScene(next: Scene) {
    if (disabled) return
    setPreviewScene(next)
    onScene(next)
  }
  function commitPose(next: Pose) {
    if (disabled) return
    setPreviewPose(next)
    onPose(next)
  }
  function commitProtect(next: Rect | null) {
    if (disabled) return
    setPreviewProtect({ value: next })
    onProtect(next)
  }
  function commitProductShade(next: number | null) {
    if (disabled || !onProductShade) return
    if (next === null) {
      setPreviewShade(null)
      onProductShade(null)
    } else {
      const value = round4(clamp01(next))
      setPreviewShade({ value })
      onProductShade(value)
    }
  }

  function sliderDown() {
    slider.current = { active: true, pending: null }
  }
  function sliderUp() {
    const st = slider.current
    slider.current = { active: false, pending: null }
    if (!st.active || !st.pending || disabled) return
    if (st.pending.kind === 'scene') commitScene(st.pending.value)
    else if (st.pending.kind === 'pose') commitPose(st.pending.value)
    else commitProductShade(st.pending.value)
  }
  const sliderUpRef = useRef(sliderUp)
  sliderUpRef.current = sliderUp
  useEffect(() => {
    const up = () => sliderUpRef.current()
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [])

  function sceneRange(opts: {
    label: string
    value: number
    min: number
    max: number
    step: number
    text: string
    hint?: string
    disabled?: boolean
    change: (s: Scene, v: number) => Scene
  }) {
    return (
      <Range
        label={opts.label}
        value={opts.value}
        min={opts.min}
        max={opts.max}
        step={opts.step}
        text={opts.text}
        hint={opts.hint}
        disabled={disabled || opts.disabled}
        onDown={sliderDown}
        onUp={sliderUp}
        onChange={(v) => {
          const next = opts.change(sc, v)
          setPreviewScene(next)
          if (slider.current.active) slider.current.pending = { kind: 'scene', value: next }
          else commitScene(next)
        }}
      />
    )
  }

  function poseRange(opts: {
    label: string
    value: number
    min: number
    max: number
    step: number
    text: string
    hint?: string
    change: (p: Pose, v: number) => Pose
  }) {
    return (
      <Range
        label={opts.label}
        value={opts.value}
        min={opts.min}
        max={opts.max}
        step={opts.step}
        text={opts.text}
        hint={opts.hint}
        disabled={disabled}
        onDown={sliderDown}
        onUp={sliderUp}
        onChange={(v) => {
          const next = opts.change(po, v)
          setPreviewPose(next)
          if (slider.current.active) slider.current.pending = { kind: 'pose', value: next }
          else commitPose(next)
        }}
      />
    )
  }

  /* --------------------------- 画布绘制 --------------------------- */

  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = cv.getContext('2d')
    } catch {
      ctx = null
    }
    if (!ctx) return
    try {
      const [W, H] = SIZES[format] ?? SIZES.sq
      if (cv.width !== W) cv.width = W
      if (cv.height !== H) cv.height = H
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, cv.width, cv.height)
      paint(ctx, sc, ep, format, art, po, paintShade)
      drawGuides(ctx, cv, sc, format, art, lay, tool, hover, radius, issues)
    } catch {
      // 绘制异常时保持面板可操作；状态条仍会显示缺少素材等提醒
    }
  }, [sc, ep, format, art, po, paintShade, lay, tool, hover, radius, issues])

  /* --------------------------- 指针交互 --------------------------- */

  function startGesture(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (disabled) return
    if (gesture.current) return
    const cv = canvasRef.current
    if (!cv) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const { nx, ny } = canvasPointer(cv, e.clientX, e.clientY)
    const frame = sc.frames[format]
    const [FW, FH] = SIZES[format] ?? SIZES.sq
    const r = cv.getBoundingClientRect()
    const dw = r.width > 0 ? r.width : cv.width || 1
    const dh = r.height > 0 ? r.height : cv.height || 1
    const near = (x: number, y: number, tol = 20) => Math.abs((nx - x) * dw) <= tol && Math.abs((ny - y) * dh) <= tol
    setNotice('')

    if (tool === 'product') {
      // 缩放圆点在商品右下角
      const hx = lay.box.x + lay.box.w
      const hy = lay.box.y + lay.box.h
      if (near(hx, hy, 22)) {
        const anchorX = po.x * FW
        const anchorY = (frame.floor + po.y) * FH
        const startDist = Math.max(4, Math.hypot(nx * FW - anchorX, ny * FH - anchorY))
        gesture.current = { kind: 'product-scale', base: { ...po }, next: { ...po }, anchorX, anchorY, startDist, moved: false }
      } else {
        gesture.current = { kind: 'product-move', startX: nx, startY: ny, base: { ...po }, next: { ...po }, moved: false }
      }
    } else if (tool === 'overlay') {
      const oimg = sc.overlay ? art?.[sc.overlay] : null
      if (!oimg || !sc.overlay) return
      const ow = oimg.naturalWidth || oimg.width || 0
      const oh = oimg.naturalHeight || oimg.height || 0
      if (!(ow > 0) || !(oh > 0)) return
      const r = overlayRect(sc, format, ow, oh)
      const v = visibleRect(r)
      if (!v) return
      if (near(v.x + v.w, v.y + v.h, 22)) {
        const anchorX = (nx - r.x) * FW
        const anchorY = (ny - r.y) * FH
        gesture.current = {
          kind: 'overlay-resize',
          topX: r.x,
          topY: r.y,
          baseW: r.w,
          baseH: r.h,
          startDist: Math.max(8 * (FW / 1080), Math.hypot(anchorX, anchorY)),
          baseScene: sc,
          nextScene: sc,
          moved: false,
        }
      } else if (nx >= v.x && nx <= v.x + v.w && ny >= v.y && ny <= v.y + v.h) {
        gesture.current = {
          kind: 'overlay-move',
          startX: nx,
          startY: ny,
          baseScene: sc,
          base: { ...sc.overlayBox },
          nextScene: sc,
          moved: false,
        }
      } else return
    } else if (tool === 'floor') {
      const midX = (frame.left + frame.right) / 2
      let axis: FloorDrag['axis'] | null = null
      if (near(frame.left, frame.floor, 22)) axis = 'left'
      else if (near(frame.right, frame.floor, 22)) axis = 'right'
      else if (near(midX, frame.head, 22)) axis = 'head'
      else if (Math.abs((ny - frame.floor) * dh) <= 14 && nx >= frame.left - 0.03 && nx <= frame.right + 0.03) axis = 'floor'
      if (!axis) return
      gesture.current = {
        kind: 'floor',
        axis,
        startX: nx,
        startY: ny,
        baseScene: sc,
        baseFrame: { ...frame, poses: { ...frame.poses } },
        nextScene: sc,
        moved: false,
      }
    } else if (tool === 'protect') {
      const imageRect = { ...lay.image }
      const u = clamp01((nx - imageRect.x) / (imageRect.w || 1e-6))
      const v = clamp01((ny - imageRect.y) / (imageRect.h || 1e-6))
      if (ep.protect && lay.protect) {
        const pr = lay.protect
        if (near(pr.x + pr.w, pr.y + pr.h, 22)) {
          gesture.current = { kind: 'protect-resize', imageRect, base: { ...ep.protect }, next: { ...ep.protect }, moved: false }
          return
        }
        if (nx >= pr.x && nx <= pr.x + pr.w && ny >= pr.y && ny <= pr.y + pr.h) {
          gesture.current = { kind: 'protect-move', startX: nx, startY: ny, imageRect, base: { ...ep.protect }, next: { ...ep.protect }, moved: false }
          return
        }
      }
      gesture.current = { kind: 'protect-new', imageRect, anchorU: u, anchorV: v, next: null, moved: false }
    } else {
      // 画笔 / 擦除
      if ((sc.strokes?.length ?? 0) >= 80) {
        setNotice('最多 80 笔前景笔画，请先擦除或清空一部分')
        return
      }
      const bg = backgroundRect(sc, format, art)
      const u = clamp01((nx - bg.rect.x) / (bg.rect.w || 1e-6))
      const v = clamp01((ny - bg.rect.y) / (bg.rect.h || 1e-6))
      const brushTool: 'keep' | 'erase' = tool === 'erase' ? 'erase' : 'keep'
      const stroke: Stroke = { tool: brushTool, radius: clamp(radius, 0.001, 0.2), dots: [{ x: round4(u), y: round4(v) }] }
      const nextScene: Scene = { ...sc, strokes: [...sc.strokes, stroke] }
      gesture.current = {
        kind: 'brush',
        tool: brushTool,
        baseScene: sc,
        bg,
        stroke,
        lastX: u,
        lastY: v,
        nextScene,
        moved: false,
        full: false,
      }
      setPreviewScene(nextScene)
    }

    if (gesture.current) {
      e.preventDefault()
      try {
        if (typeof cv.setPointerCapture === 'function') cv.setPointerCapture(e.pointerId)
      } catch {
        // 指针捕获不可用时仍可在画布内拖动
      }
    }
  }

  function moveGesture(e: ReactPointerEvent<HTMLCanvasElement>) {
    const cv = canvasRef.current
    if (!cv) return
    const { nx, ny } = canvasPointer(cv, e.clientX, e.clientY)
    if (tool === 'brush' || tool === 'erase') setHover({ x: nx, y: ny })
    const g = gesture.current
    if (!g || disabled) return
    const [FW, FH] = SIZES[format] ?? SIZES.sq

    if (g.kind === 'product-move') {
      const dx = nx - g.startX
      const dy = ny - g.startY
      const next: Pose = {
        x: round4(clamp(g.base.x + dx, 0, 1)),
        y: round4(clamp(g.base.y + dy, -0.6, 0.6)),
        s: g.base.s,
      }
      if (next.x !== g.next.x || next.y !== g.next.y) {
        g.next = next
        g.moved = true
        setPreviewPose(next)
      }
    } else if (g.kind === 'product-scale') {
      const dist = Math.hypot(nx * FW - g.anchorX, ny * FH - g.anchorY)
      const next: Pose = { ...g.base, s: round4(clamp(g.base.s * (dist / g.startDist), 0.15, 1.8)) }
      if (next.s !== g.next.s) {
        g.next = next
        g.moved = true
        setPreviewPose(next)
      }
    } else if (g.kind === 'overlay-move') {
      const dx = nx - g.startX
      const dy = ny - g.startY
      const b: Rect = {
        x: round4(clamp(g.base.x + dx, -1, 1)),
        y: round4(clamp(g.base.y + dy, -1, 1)),
        w: g.base.w,
        h: g.base.h,
      }
      const next = withBox(g.baseScene, b)
      if (next.overlayBox.x !== g.nextScene.overlayBox.x || next.overlayBox.y !== g.nextScene.overlayBox.y) {
        g.nextScene = next
        g.moved = true
        setPreviewScene(next)
      }
    } else if (g.kind === 'overlay-resize') {
      // 以素材左上角为基准等比缩放；即使默认松枝有一部分在画幅外，拖可见圆点也能顺手缩放
      const dist = Math.hypot((nx - g.topX) * FW, (ny - g.topY) * FH)
      const factor = clamp(dist / g.startDist, 0.02, 8)
      const nw = clamp(g.baseW * factor, 0.04, 2)
      const nh = clamp(g.baseH * factor, 0.04, 2)
      const b: Rect = { x: round4(clamp(g.topX, -1, 1)), y: round4(clamp(g.topY, -1, 1)), w: round4(nw), h: round4(nh) }
      const next = withBox(g.baseScene, b)
      const cur = g.nextScene.overlayBox
      if (cur.w !== next.overlayBox.w || cur.h !== next.overlayBox.h) {
        g.nextScene = next
        g.moved = true
        setPreviewScene(next)
      }
    } else if (g.kind === 'floor') {
      const dx = nx - g.startX
      const dy = ny - g.startY
      const b = g.baseFrame
      let patch: Partial<LoftFrame> = {}
      if (g.axis === 'floor') patch = { floor: round4(clamp(b.floor + dy, 0.3, 0.98)) }
      else if (g.axis === 'head') patch = { head: round4(clamp(b.head + dy, 0, 0.6)) }
      else if (g.axis === 'left') patch = { left: round4(clamp(b.left + dx, 0, Math.max(0, b.right - 0.05))) }
      else patch = { right: round4(clamp(b.right + dx, Math.min(1, b.left + 0.05), 1)) }
      const next = patchFrame(g.baseScene, format, patch)
      const cur = g.nextScene.frames[format]
      const nf = next.frames[format]
      if (nf.floor !== cur.floor || nf.head !== cur.head || nf.left !== cur.left || nf.right !== cur.right) {
        g.nextScene = next
        g.moved = true
        setPreviewScene(next)
      }
    } else if (g.kind === 'protect-move') {
      const dx = nx - g.startX
      const dy = ny - g.startY
      const du = dx / (g.imageRect.w || 1e-6)
      const dv = dy / (g.imageRect.h || 1e-6)
      const next: Rect = {
        x: round4(clamp(g.base.x + du, 0, Math.max(0, 1 - g.base.w))),
        y: round4(clamp(g.base.y + dv, 0, Math.max(0, 1 - g.base.h))),
        w: g.base.w,
        h: g.base.h,
      }
      if (next.x !== g.next.x || next.y !== g.next.y) {
        g.next = next
        g.moved = true
        setPreviewProtect({ value: next })
      }
    } else if (g.kind === 'protect-resize') {
      const u = clamp01((nx - g.imageRect.x) / (g.imageRect.w || 1e-6))
      const v = clamp01((ny - g.imageRect.y) / (g.imageRect.h || 1e-6))
      const next: Rect = {
        x: g.base.x,
        y: g.base.y,
        w: round4(clamp(u - g.base.x, 0.02, Math.max(0.02, 1 - g.base.x))),
        h: round4(clamp(v - g.base.y, 0.02, Math.max(0.02, 1 - g.base.y))),
      }
      if (next.w !== g.next.w || next.h !== g.next.h) {
        g.next = next
        g.moved = true
        setPreviewProtect({ value: next })
      }
    } else if (g.kind === 'protect-new') {
      const u = clamp01((nx - g.imageRect.x) / (g.imageRect.w || 1e-6))
      const v = clamp01((ny - g.imageRect.y) / (g.imageRect.h || 1e-6))
      const next: Rect = {
        x: round4(Math.min(g.anchorU, u)),
        y: round4(Math.min(g.anchorV, v)),
        w: round4(Math.abs(u - g.anchorU)),
        h: round4(Math.abs(v - g.anchorV)),
      }
      g.next = next
      g.moved = true
      setPreviewProtect({ value: next.w >= 0.01 && next.h >= 0.01 ? next : null })
    } else if (g.kind === 'brush') {
      const { rect, iw, ih } = g.bg
      const u = clamp01((nx - rect.x) / (rect.w || 1e-6))
      const v = clamp01((ny - rect.y) / (rect.h || 1e-6))
      const short = Math.min(iw, ih)
      const rPx = g.stroke.radius * short
      const totalPx = Math.hypot((u - g.lastX) * iw, (v - g.lastY) * ih)
      const stepPx = Math.max(1.5, rPx * 0.5)
      const n = Math.floor(totalPx / stepPx)
      if (n > 0 && totalPx > 0.0001) {
        const dots = [...g.stroke.dots]
        const add = Math.min(n, 400 - dots.length, 60)
        for (let i = 1; i <= add; i++) {
          const t = i / n
          dots.push({ x: round4(g.lastX + (u - g.lastX) * t), y: round4(g.lastY + (v - g.lastY) * t) })
        }
        if (dots.length >= 400) g.full = true
        g.stroke = { ...g.stroke, dots }
        g.lastX = u
        g.lastY = v
        const next: Scene = { ...g.baseScene, strokes: [...g.baseScene.strokes, g.stroke] }
        g.nextScene = next
        g.moved = true
        setPreviewScene(next)
      }
    }
    if (g.kind !== 'brush') e.preventDefault()
  }

  function finishGesture(e: ReactPointerEvent<HTMLCanvasElement>) {
    const cv = canvasRef.current
    try {
      if (cv && typeof cv.releasePointerCapture === 'function' && cv.hasPointerCapture?.(e.pointerId)) {
        cv.releasePointerCapture(e.pointerId)
      }
    } catch {
      // 忽略指针捕获释放失败
    }
    const g = gesture.current
    gesture.current = null
    if (!g || disabled) return
    if (g.kind === 'product-move' || g.kind === 'product-scale') {
      if (g.moved) commitPose(g.next)
    } else if (g.kind === 'overlay-move' || g.kind === 'overlay-resize' || g.kind === 'floor') {
      if (g.moved) commitScene(g.nextScene)
    } else if (g.kind === 'protect-move' || g.kind === 'protect-resize') {
      if (g.moved) commitProtect(g.next)
    } else if (g.kind === 'protect-new') {
      if (g.next && g.next.w >= 0.02 && g.next.h >= 0.02) commitProtect(g.next)
      else {
        // 太小的框选视为误触，恢复原保护区
        setPreviewProtect({ value: product.protect })
      }
    } else if (g.kind === 'brush') {
      if (g.full) setNotice('单笔最多 400 个点，已停止继续记录')
      if (g.stroke.dots.length > 0) commitScene(g.nextScene)
    }
  }

  function cancelGesture() {
    gesture.current = null
    setPreviewScene(null)
    setPreviewPose(null)
    setPreviewProtect(null)
  }

  /* --------------------------- 键盘操作 --------------------------- */

  function onCanvasKeyDown(e: ReactKeyboardEvent<HTMLCanvasElement>) {
    if (disabled) return
    if (e.key === 'Escape') {
      if (gesture.current) cancelGesture()
      return
    }
    const frame = sc.frames[format]
    const step = e.shiftKey ? 0.05 : 0.01
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }
    const arrow = arrows[e.key]
    if (arrow) {
      const [dx, dy] = arrow
      if (tool === 'product') {
        e.preventDefault()
        const next: Pose = {
          x: round4(clamp(po.x + dx * step, 0, 1)),
          y: round4(clamp(po.y + dy * step, -0.6, 0.6)),
          s: po.s,
        }
        if (next.x !== po.x || next.y !== po.y) commitPose(next)
      } else if (tool === 'overlay' && sc.overlay) {
        e.preventDefault()
        const b = sc.overlayBox
        commitScene(
          withBox(sc, {
            x: clamp(b.x + dx * step, -1, 1),
            y: clamp(b.y + dy * step, -1, 1),
            w: b.w,
            h: b.h,
          }),
        )
      } else if (tool === 'floor') {
        if (dy !== 0) {
          e.preventDefault()
          commitScene(patchFrame(sc, format, { floor: round4(clamp(frame.floor + dy * step, 0.3, 0.98)) }))
        }
      } else if (tool === 'protect' && ep.protect) {
        e.preventDefault()
        const r = ep.protect
        const next: Rect = {
          x: round4(clamp(r.x + dx * step, 0, Math.max(0, 1 - r.w))),
          y: round4(clamp(r.y + dy * step, 0, Math.max(0, 1 - r.h))),
          w: r.w,
          h: r.h,
        }
        if (next.x !== r.x || next.y !== r.y) commitProtect(next)
      }
      return
    }
    if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') {
      const dir = e.key === '+' || e.key === '=' ? 1 : -1
      if (tool === 'product') {
        e.preventDefault()
        commitPose({ ...po, s: round4(clamp(po.s + dir * 0.04, 0.15, 1.8)) })
      } else if (tool === 'overlay' && sc.overlay) {
        e.preventDefault()
        const b = sc.overlayBox
        const f = dir > 0 ? 1.06 : 1 / 1.06
        commitScene(withBox(sc, { ...b, w: clamp(b.w * f, 0.05, 2), h: clamp(b.h * f, 0.05, 2) }))
      } else if (tool === 'protect' && ep.protect) {
        e.preventDefault()
        const r = ep.protect
        commitProtect({
          ...r,
          w: round4(clamp(r.w + dir * 0.02, 0.02, Math.max(0.02, 1 - r.x))),
          h: round4(clamp(r.h + dir * 0.02, 0.02, Math.max(0.02, 1 - r.y))),
        })
      }
    }
  }

  /* --------------------------- 面板数值 --------------------------- */

  const frame = sc.frames[format]
  const floorLow = FLOOR_HINT[0]
  const floorHigh = FLOOR_HINT[1]
  const floorIsDefault = Math.abs(frame.floor - SUGGESTED_FLOOR) < 1e-6
  const floorOffHint = frame.floor < floorLow - 1e-9 || frame.floor > floorHigh + 1e-9
  const lightIsDefault =
    Math.abs(sc.light - DEFAULT_LIGHT) < 1e-6 &&
    Math.abs(sc.shade - DEFAULT_SHADE) < 1e-6 &&
    Math.abs(sc.soft - DEFAULT_SOFT) < 1e-6 &&
    Math.abs(sc.length - DEFAULT_LENGTH) < 1e-6
  const landing = frame.floor + po.y
  const lightText = sc.light < -0.02 ? `左侧 ${pct(-sc.light)}` : sc.light > 0.02 ? `右侧 ${pct(sc.light)}` : '中间'
  const strokes = sc.strokes ?? []
  const occluded = issues.some((m) => m.includes('保护区'))
  const formatLabel = FORMAT_LABEL[format]
  const shapePose = frame.poses?.[product.shape] ?? { x: 0.5, y: 0, s: 1 }
  const hasOverlay = !!sc.overlay
  const cursor =
    disabled
      ? 'not-allowed'
      : tool === 'product'
        ? 'grab'
        : tool === 'overlay'
          ? 'move'
          : tool === 'floor'
            ? 'ns-resize'
            : 'crosshair'

  return (
    <div className="loftStage" data-disabled={disabled ? 'true' : undefined} aria-busy={disabled || undefined}>
      <style>{css}</style>
      <div className="lfFrame">
        <div className="lfCanvasCol">
          <div className="lfToolbar">
            <div className="lfTools" role="group" aria-label="画布工具">
              {TOOLS.map((t) => {
                const Icon = t.icon
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="lfTool"
                    aria-pressed={tool === t.id}
                    title={t.hint}
                    disabled={disabled}
                    onClick={() => {
                      setNotice('')
                      setTool(t.id)
                    }}
                  >
                    <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
                    <span>{t.label}</span>
                  </button>
                )
              })}
            </div>
            <span className="lfToolHint">{currentTool.hint}</span>
          </div>

          <div className="lfCanvasWrap">
            <canvas
              ref={canvasRef}
              className="lfCanvas"
              width={SIZES[format][0]}
              height={SIZES[format][1]}
              style={{ cursor }}
              tabIndex={disabled ? -1 : 0}
              role="application"
              aria-label={`摄影棚画布，当前工具：${currentTool.label}。${currentTool.hint}`}
              aria-describedby={statusId}
              aria-disabled={disabled || undefined}
              onPointerDown={startGesture}
              onPointerMove={moveGesture}
              onPointerUp={finishGesture}
              onPointerCancel={finishGesture}
              onPointerLeave={() => setHover(null)}
              onKeyDown={onCanvasKeyDown}
              onContextMenu={(e) => e.preventDefault()}
            />
          </div>

          <div id={statusId} className="lfStatus" role="status" aria-live="polite" data-ok={issues.length === 0}>
            {issues.length === 0 ? (
              <span className="lfStatusOk">
                <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />
                摆放检查通过 · 落点 {pct(landing)}（建议 80%–82%）
              </span>
            ) : (
              <span className="lfStatusList">
                {issues.map((msg) => (
                  <span key={msg} className="lfIssue">
                    <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
                    {msg}
                  </span>
                ))}
              </span>
            )}
            {notice ? <span className="lfNotice">{notice}</span> : null}
          </div>
        </div>

        <aside className="lfPanel" aria-label="摄影棚检视面板">
          <div className="lfPanelHead">
            <div className="lfPanelTitle">
              <h3>检视面板</h3>
              <p title={product.name || product.sku}>
                {product.name || product.sku || '未命名商品'}
                <span className="lfDot">·</span>
                {SHAPE_LABEL[product.shape]}
              </p>
            </div>
            <div className="lfSeg" role="group" aria-label="画幅">
              <button type="button" aria-pressed={format === 'sq'} disabled={disabled} onClick={() => onFormat('sq')}>
                方图
              </button>
              <button type="button" aria-pressed={format === 'pt'} disabled={disabled} onClick={() => onFormat('pt')}>
                竖版
              </button>
            </div>
          </div>

          <div className="lfPanelBody">
            <section className="lfSection" aria-label="当前商品摆法">
              <h4>
                <span>当前商品</span>
                <em>单张摆法</em>
              </h4>
              <div className="lfShapes" role="group" aria-label="商品外形">
                {SHAPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={product.shape === s}
                    disabled={disabled}
                    onClick={() => onShape(s)}
                  >
                    {SHAPE_LABEL[s]}
                  </button>
                ))}
              </div>
              {poseRange({
                label: '左右位置',
                value: po.x,
                min: 0,
                max: 1,
                step: 0.005,
                text: pct(po.x),
                change: (p, v) => ({ ...p, x: round4(clamp01(v)) }),
              })}
              {poseRange({
                label: '落点高低',
                value: po.y,
                min: -0.6,
                max: 0.6,
                step: 0.005,
                text: `落点 ${pct(landing)}`,
                hint: '停在摆放线上方会悬空，压到下方会压线；可用「落回摆放线」一键贴回',
                change: (p, v) => ({ ...p, y: round4(clamp(v, -0.6, 0.6)) }),
              })}
              {poseRange({
                label: '大小',
                value: po.s,
                min: 0.15,
                max: 1.8,
                step: 0.01,
                text: `${po.s.toFixed(2)}×`,
                hint: '始终等比缩放，不拉伸包装',
                change: (p, v) => ({ ...p, s: round4(clamp(v, 0.15, 1.8)) }),
              })}
              <div className="lfChips">
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled || Math.abs(po.y) < 1e-6}
                  onClick={() => commitPose({ ...po, y: 0 })}
                >
                  落回摆放线
                </button>
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled}
                  onClick={() =>
                    commitPose({ x: shapePose.x, y: shapePose.y, s: shapePose.s })
                  }
                >
                  恢复{SHAPE_LABEL[product.shape]}默认
                </button>
              </div>
              <div className="lfSingleShade" aria-label="这张的阴影（只改本张）">
                <Range
                  label="这张的阴影"
                  value={shadeValue}
                  min={0}
                  max={1}
                  step={0.01}
                  text={hasCustomShade ? `${pct(shadeValue)} · 单张` : `${pct(sc.shade)} · 跟随场景`}
                  hint={
                    onProductShade
                      ? '只改这一张的投影与脚底接触阴影；原共享光影与松枝保持不变，0 可关闭。'
                      : '当前工作台尚未接入单张阴影调整，先跟随共享场景光影。'
                  }
                  disabled={disabled || !onProductShade}
                  onDown={sliderDown}
                  onUp={sliderUp}
                  onChange={(v) => {
                    const next = round4(clamp01(v))
                    if (slider.current.active) {
                      setPreviewShade({ value: next })
                      slider.current.pending = { kind: 'productShade', value: next }
                    } else {
                      commitProductShade(next)
                    }
                  }}
                />
                <div className="lfShadeRow">
                  <span className="lfShadeScope">只改本张</span>
                  <button
                    type="button"
                    className="lfChip"
                    disabled={disabled || !onProductShade || !hasCustomShade}
                    onClick={() => commitProductShade(null)}
                  >
                    跟随场景
                  </button>
                </div>
              </div>
            </section>

            <section className="lfSection" aria-label="桌面与留白">
              <h4>
                <span>共享布景 · 桌面与留白</span>
                <em>{formatLabel}</em>
              </h4>
              {sceneRange({
                label: '摆放线',
                value: frame.floor,
                min: 0.3,
                max: 0.98,
                step: 0.005,
                text: pct(frame.floor),
                hint: floorIsDefault ? '默认落在台面前沿，建议保持在 80%~82%' : undefined,
                change: (s, v) => patchFrame(s, format, { floor: round4(clamp(v, 0.3, 0.98)) }),
              })}
              {!floorIsDefault ? (
                <div className="lfInlineHint">
                  <span>{floorOffHint ? '建议摆在 80%~82% 的台面前沿' : '当前在建议范围内，可恢复默认摆放线'}</span>
                  <button
                    type="button"
                    className="lfChip"
                    disabled={disabled}
                    onClick={() => commitScene(patchFrame(sc, format, { floor: SUGGESTED_FLOOR }))}
                  >
                    恢复默认 {pct(SUGGESTED_FLOOR)}
                  </button>
                </div>
              ) : null}
              {sceneRange({
                label: '上方留白',
                value: frame.head,
                min: 0,
                max: 0.6,
                step: 0.005,
                text: pct(frame.head),
                hint: '留给标题的上方区域，商品进入会提醒挤占标题',
                change: (s, v) => patchFrame(s, format, { head: round4(clamp(v, 0, 0.6)) }),
              })}
              {sceneRange({
                label: '台面左边界',
                value: frame.left,
                min: 0,
                max: Math.max(0, frame.right - 0.05),
                step: 0.005,
                text: pct(frame.left),
                change: (s, v) => patchFrame(s, format, { left: round4(clamp(v, 0, Math.max(0, frame.right - 0.05))) }),
              })}
              {sceneRange({
                label: '台面右边界',
                value: frame.right,
                min: Math.min(1, frame.left + 0.05),
                max: 1,
                step: 0.005,
                text: pct(frame.right),
                change: (s, v) => patchFrame(s, format, { right: round4(clamp(v, Math.min(1, frame.left + 0.05), 1)) }),
              })}
              <p className="lfHint">这里改的是整套场景在「{formatLabel}」下的共用摆放线、留白和台面范围，所有商品都会沿用；单张位置请在「当前商品」里调整。</p>
            </section>

            <section className="lfSection" aria-label="共享光影">
              <h4>
                <span>共享布景 · 光影</span>
                <em>整套场景</em>
              </h4>
              {sceneRange({
                label: '光源方向',
                value: sc.light,
                min: -1,
                max: 1,
                step: 0.02,
                text: lightText,
                hint: '拖动光源，投影会柔和地落向相反方向，脚底接触阴影始终贴住商品',
                change: (s, v) => ({ ...s, light: round4(clamp(v, -1, 1)) }),
              })}
              {sceneRange({
                label: '阴影强度',
                value: sc.shade,
                min: 0,
                max: 1,
                step: 0.01,
                text: pct(sc.shade),
                change: (s, v) => ({ ...s, shade: round4(clamp01(v)) }),
              })}
              {sceneRange({
                label: '柔和度',
                value: sc.soft,
                min: 0,
                max: 1,
                step: 0.01,
                text: pct(sc.soft),
                change: (s, v) => ({ ...s, soft: round4(clamp01(v)) }),
              })}
              {sceneRange({
                label: '投影长度',
                value: sc.length,
                min: 0,
                max: 1,
                step: 0.01,
                text: pct(sc.length),
                change: (s, v) => ({ ...s, length: round4(clamp01(v)) }),
              })}
              <div className="lfChips">
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled || lightIsDefault}
                  onClick={() =>
                    commitScene({
                      ...sc,
                      light: DEFAULT_LIGHT,
                      shade: DEFAULT_SHADE,
                      soft: DEFAULT_SOFT,
                      length: DEFAULT_LENGTH,
                    })
                  }
                >
                  <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
                  恢复默认光影
                </button>
              </div>
            </section>

            <section className="lfSection" aria-label="前景素材与遮挡">
              <h4>
                <span>前景素材与遮挡</span>
                <em>共享布景</em>
              </h4>
              <div className="lfUploads">
                <button type="button" className="lfBtn" disabled={disabled} onClick={() => onUpload('background')}>
                  <Upload size={14} strokeWidth={1.9} aria-hidden="true" />
                  更换背景照片
                </button>
                <button type="button" className="lfBtn" disabled={disabled} onClick={() => onUpload('overlay')}>
                  <Upload size={14} strokeWidth={1.9} aria-hidden="true" />
                  更换前景素材
                </button>
              </div>
              {hasOverlay ? (
                <div className="lfChips">
                  <button
                    type="button"
                    className="lfChip"
                    disabled={disabled}
                    onClick={() => commitScene({ ...sc, overlay: null })}
                  >
                    移除前景素材
                  </button>
                  <button
                    type="button"
                    className="lfChip"
                    disabled={disabled}
                    onClick={() => commitScene(withBox(sc, DEFAULT_OVERLAY_BOX))}
                  >
                    <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
                    恢复默认构图
                  </button>
                </div>
              ) : (
                <p className="lfHint">
                  还没有独立前景素材。也可以切到「画笔」，把背景照片上的松枝、台沿等涂到商品前方。
                </p>
              )}
              {sceneRange({
                label: '前景水平',
                value: sc.overlayBox.x,
                min: -1,
                max: 1,
                step: 0.005,
                text: pct(sc.overlayBox.x),
                disabled: !hasOverlay,
                change: (s, v) => withBox(s, { ...s.overlayBox, x: v }),
              })}
              {sceneRange({
                label: '前景垂直',
                value: sc.overlayBox.y,
                min: -1,
                max: 1,
                step: 0.005,
                text: pct(sc.overlayBox.y),
                disabled: !hasOverlay,
                change: (s, v) => withBox(s, { ...s.overlayBox, y: v }),
              })}
              {sceneRange({
                label: '前景宽度',
                value: sc.overlayBox.w,
                min: 0.05,
                max: 2,
                step: 0.005,
                text: pct(sc.overlayBox.w),
                disabled: !hasOverlay,
                change: (s, v) => withBox(s, { ...s.overlayBox, w: clamp(v, 0.05, 2) }),
              })}
              {sceneRange({
                label: '前景高度',
                value: sc.overlayBox.h,
                min: 0.05,
                max: 2,
                step: 0.005,
                text: pct(sc.overlayBox.h),
                disabled: !hasOverlay,
                change: (s, v) => withBox(s, { ...s.overlayBox, h: clamp(v, 0.05, 2) }),
              })}

              <Range
                label="画笔大小"
                value={radius}
                min={0.001}
                max={0.2}
                step={0.001}
                text={`${(radius * 100).toFixed(1)}%`}
                disabled={disabled}
                onChange={(v) => setRadius(round4(clamp(v, 0.001, 0.2)))}
              />
              <div className="lfChips">
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled || strokes.length === 0}
                  onClick={() => commitScene({ ...sc, strokes: strokes.slice(0, -1) })}
                >
                  <Undo2 size={13} strokeWidth={1.9} aria-hidden="true" />
                  撤销上一笔
                </button>
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled || strokes.length === 0}
                  onClick={() => commitScene({ ...sc, strokes: [] })}
                >
                  <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
                  清空笔画
                </button>
              </div>
              <p className="lfHint">已画 {strokes.length} / 80 笔。画笔与擦除按原始背景照片位置记录，背景更换裁剪后仍能对齐。</p>
            </section>

            <section className="lfSection" aria-label="标签保护区">
              <h4>
                <span>标签保护区</span>
                <em>单张保护</em>
              </h4>
              <div className={`lfProtectRow${occluded ? ' is-warn' : ''}`}>
                <ShieldCheck size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>
                  {protect
                    ? occluded
                      ? '保护区被前景遮挡'
                      : `已框选 ${pct(protect.w)} × ${pct(protect.h)}`
                    : '尚未框选保护区'}
                </span>
                <button
                  type="button"
                  className="lfChip"
                  disabled={disabled || !protect}
                  onClick={() => commitProtect(null)}
                >
                  清除保护区
                </button>
              </div>
              <p className="lfHint">
                选「保护框」工具，在商品标签上拖出范围；松枝或前景笔刷实际压住标签像素时会提醒。只改这一款的保护区，不影响其他商品。
              </p>
            </section>

            <p className="lfFoot">辅助线、摆放线与保护区只用于编辑，不会进入成片。</p>
          </div>
        </aside>
      </div>
    </div>
  )
}
