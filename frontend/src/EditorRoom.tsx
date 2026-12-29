import { useEffect, useMemo, useRef, useState, type PointerEvent as PE } from 'react'
import {
  ArrowLeftRight,
  ArrowUpFromLine,
  Brush,
  Check,
  ChevronDown,
  Download,
  Eraser,
  Eye,
  Focus,
  Hand,
  Image as ImageIcon,
  Layers,
  Link2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  RotateCcw,
  Scan,
  Scissors,
  Sparkles,
  Undo2,
  Unlink2,
} from 'lucide-react'
import { fromAsset, type Picture } from './document'
import { shortcutContext, type Studio } from './studio'
import { Button, Photo, Select } from './ui'
import {
  changedBoards,
  bound,
  defaultBoard,
  placement,
  type Board,
  type Edition,
  type Stroke,
} from './recipe'
import { ctx, drawStroke, masked, overlay, png } from './render'
import { Pixels, Print, useArtwork } from './Artwork'
import { download } from './api'

type Mode = 'mask' | 'paint' | 'boards'
const modes = [
  ['mask', '主体修边', Scissors],
  ['paint', '局部重绘', Brush],
  ['boards', '画板排版', Layers],
] as const
const labels = ['淘宝主图', '小红书', '抖音', '横幅']
function Slider({
  label,
  value,
  change,
  min = 0,
  max = 100,
  suffix = '%',
  step = 1,
}: {
  label: string
  value: number
  change: (n: number) => void
  min?: number
  max?: number
  suffix?: string
  step?: number
}) {
  return (
    <label className="control">
      <span className="row">
        {label}
        <span className="grow" />
        <output>
          {Number(value.toFixed(step < 1 ? 1 : 0))}
          {suffix}
        </output>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => change(Number(e.target.value))}
      />
    </label>
  )
}
function CheckBox({
  text,
  checked,
  onChange,
}: {
  text: string
  checked: boolean
  onChange: (b: boolean) => void
}) {
  return (
    <label className="tick row">
      <input
        aria-label={text}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {text}
    </label>
  )
}
export function EditorRoom({ s }: { s: Studio }) {
  const pic =
    [...s.history, ...(s.data?.assets.map(fromAsset) ?? [])].find((p) => p.id === s.focusId) ??
    s.selected
  return pic ? <Room key={pic.id} s={s} pic={pic} /> : <p>请先选择图片</p>
}
function Room({ s, pic }: { s: Studio; pic: Picture }) {
  const mode = s.page as Mode
  const a = useArtwork(s, pic),
    e = a.recipe
  const channels = s.service.channels
  const c = channels.find((ch) => ch.key === s.doc.ratio) ?? channels[0]
  const b = e.boards[c.key] ?? defaultBoard
  const [scale, zoom] = useState(1),
    [pan, move] = useState({ x: 0, y: 0 })
  const [brush, setBrush] = useState(4),
    [minus, subtract] = useState(false)
  const [hand, grab] = useState(false),
    [original, compare] = useState(false),
    [reveal, show] = useState(true)
  const [prompt, describe] = useState('')
  const [textMove, moveText] = useState(false)
  const trace = useRef<HTMLCanvasElement>(null),
    loupe = useRef<HTMLCanvasElement>(null)
  const down = useRef<{
    x: number
    y: number
    origin: typeof pan
    stroke?: Stroke
    b: Board
  } | null>(null)
  const [linked, askLink] = useState(false)
  const board = mode === 'boards'
  const mask = mode === 'mask'
  const tool: Stroke['tool'] = mask ? (minus ? 'remove' : 'keep') : minus ? 'erase' : 'paint'
  const hasPaint = e.strokes.some((t) => t.tool === 'paint')
  const candidateBlocked = !!s.running || !prompt.trim() || !hasPaint || s.busy || !!s.offline
  const candidateHint = s.running
    ? '当前有任务正在进行，请先在任务队列等待或暂停，结束后再生成候选。'
    : s.busy
      ? '正在处理当前操作，请稍等片刻再生成候选。'
      : s.offline
        ? '本机服务暂时无法连接，请恢复连接后再生成候选。'
        : !hasPaint
          ? '请先在画布上涂抹要重绘的区域，再填写提示词生成候选。'
          : !prompt.trim()
            ? '请先填写重绘提示词，例如“改成柔和的水面”，再生成候选。'
            : ''
  function edit(patch: Partial<Edition>, tag = '') {
    const editions = s.writer.current.editions
    const updated = { ...editions, [pic.id]: { ...(editions[pic.id] ?? e), ...patch } }
    if (JSON.stringify(updated).length > 1400000) {
      s.toastFor('已达到工程笔触上限，请先简化选区')
      return
    }
    s.edit({ editions: updated }, tag)
  }
  function arrange(fields: Partial<Board>, tag = '') {
    const last = s.writer.current.editions[pic.id] ?? e
    edit(
      {
        boards: changedBoards(
          last,
          c.key,
          channels.map((i) => i.key),
          fields,
        ),
      },
      tag,
    )
  }
  function resetView() {
    zoom(1)
    move({ x: 0, y: 0 })
    grab(false)
    compare(false)
  }
  function switchMode(tab: Mode) {
    resetView()
    subtract(false)
    show(true)
    s.setView(tab)
  }
  function useChannel(key: string) {
    s.design.setRatio(key as typeof s.doc.ratio)
    resetView()
  }
  const display = useMemo(() => {
    if (!a.base || !a.masks || !a.merged || board) return null
    if (original) return a.base
    if (mask) return reveal ? overlay(a.base, a.masks.subject) : masked(a.base, a.masks.subject)
    return reveal ? overlay(a.merged, a.masks.patch) : a.merged
  }, [a.base, a.masks, a.merged, board, mask, original, reveal])
  const dim = board ? c : (a.base ?? pic)
  const ar = dim.width / dim.height
  function point(ev: PE) {
    const r = ev.currentTarget.getBoundingClientRect()
    return [bound((ev.clientX - r.left) / r.width), bound((ev.clientY - r.top) / r.height)]
  }
  const lastPoint = useRef([0.5, 0.5])
  const transparent = useMemo(
    () => (mask && a.base && a.masks ? masked(a.base, a.masks.subject) : null),
    [mask, a.base, a.masks],
  )
  function magnify(x: number, y: number) {
    if (!display || !loupe.current) return
    const g = ctx(loupe.current)
    g.clearRect(0, 0, 156, 156)
    g.imageSmoothingEnabled = false
    g.drawImage(display, x * display.width - 26, y * display.height - 26, 52, 52, 0, 0, 156, 156)
  }
  useEffect(() => magnify(lastPoint.current[0], lastPoint.current[1]), [display])
  function aim(ev: PE) {
    const [x, y] = point(ev)
    const ring = ev.currentTarget as HTMLElement
    ring.style.setProperty('--cx', x * 100 + '%')
    ring.style.setProperty('--cy', y * 100 + '%')
    lastPoint.current = [x, y]
    magnify(x, y)
  }
  function onDown(ev: PE) {
    if (!a.merged || ev.button !== 0 || original) return
    ev.preventDefault()
    ev.currentTarget.setPointerCapture(ev.pointerId)
    down.current = { x: ev.clientX, y: ev.clientY, origin: pan, b }
    if (!hand && !board) {
      if (e.strokes.length >= 1000) {
        s.toastFor('请先清空部分笔触')
        return
      }
      down.current.stroke = { tool, size: brush / 100, points: point(ev) }
      if (trace.current) drawStroke(ctx(trace.current), { ...down.current.stroke, tool: 'paint' })
    }
    aim(ev)
  }
  function onMove(ev: PE) {
    aim(ev)
    const d = down.current
    if (!d) return
    const dx = ev.clientX - d.x,
      dy = ev.clientY - d.y
    if (hand) {
      move({ x: d.origin.x + dx, y: d.origin.y + dy })
      return
    }
    const r = ev.currentTarget.getBoundingClientRect()
    if (board) {
      if (textMove)
        arrange(
          { tx: bound(d.b.tx + dx / r.width, 0, 0.9), ty: bound(d.b.ty + dy / r.height) },
          'drag-caption',
        )
      else
        arrange({ x: bound(d.b.x + dx / r.width), y: bound(d.b.y + dy / r.height) }, 'drag-board')
    } else if (d.stroke && trace.current && d.stroke.points.length < 20000) {
      const p = point(ev)
      d.stroke.points.push(...p)
      drawStroke(ctx(trace.current), {
        ...d.stroke,
        tool: 'paint',
        points: d.stroke.points.slice(-4),
      })
    }
  }
  function end() {
    const stroke = down.current?.stroke
    if (stroke) edit({ strokes: [...e.strokes, stroke] })
    down.current = null
    if (trace.current) ctx(trace.current).clearRect(0, 0, trace.current.width, trace.current.height)
  }
  useEffect(() => {
    const keys = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.isComposing) return
      const focus = shortcutContext(ev.target)
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
        if (focus.nativeUndo) return
        ev.preventDefault()
        s.undo(ev.shiftKey)
        return
      }
      if (focus.control) return
      if ((ev.key === '[' || ev.key === ']') && !ev.altKey && !ev.metaKey && !ev.ctrlKey)
        setBrush((n) => bound(n + (ev.key === '[' ? -1 : 1), 0.1, 36))
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [s])
  const isCropped = placement(pic, c, b).cropped
  const snapshot = async () => {
    if (!a.base || !a.masks) return
    const blob = await png(masked(a.base, a.masks.subject))
    s.toastFor(await download(blob, 'AI-Studio-透明主体.png'))
  }
  return (
    <>
      <nav className="edit-tabs row">
        {modes.map(([id, label, Icon]) => (
          <Button
            key={id}
            label={label}
            icon={Icon}
            active={id === mode}
            onClick={() => switchMode(id)}
          >
            {label}
          </Button>
        ))}
      </nav>
      <div className="edit-body">
        <section className="tabletop">
          <div className="topline row">
            <span className="truncate">{pic.name}</span>
            <small>
              {dim.width} × {dim.height}
            </small>
            <span className="grow" />
            <Button icon={Undo2} label="撤销" disabled={!s.canUndo} onClick={() => s.undo()} />
            <Button icon={Redo2} label="重做" disabled={!s.canRedo} onClick={() => s.undo(true)} />
          </div>
          <div className="editing-area">
            <div className="surface-fit">
              {a.error ? (
                <p role="alert">{a.error}</p>
              ) : a.merged ? (
                <div
                  className={'surface ' + (hand ? 'panning' : board ? 'placing' : 'drawing')}
                  style={{
                    aspectRatio: ar,
                    width: 'min(100cqw, ' + ar * 100 + 'cqh)',
                    transform: 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + scale + ')',
                  }}
                  onPointerEnter={aim}
                  onPointerDown={onDown}
                  onPointerMove={onMove}
                  onPointerUp={end}
                  onLostPointerCapture={end}
                  onPointerCancel={end}
                >
                  {board ? (
                    <Print a={a} channel={c} />
                  ) : (
                    display && <Pixels source={display} label={mask ? '蒙版编辑' : '重绘合成'} />
                  )}
                  {board && s.doc.guide && <span className="guides" />}
                  {!board && (
                    <>
                      <canvas className="trace" ref={trace} width={dim.width} height={dim.height} />
                      <i className="brush-tip" style={{ width: brush / Math.max(1, ar) + '%' }} />
                    </>
                  )}
                </div>
              ) : (
                <small>正在载入图像…</small>
              )}
            </div>
            {!board && (
              <div className="loupe">
                <canvas width={156} height={156} ref={loupe} />
                <span>3×</span>
              </div>
            )}
          </div>
          <nav className="stage-controls glass row">
            <Button
              icon={board ? MousePointer2 : Brush}
              label={board ? '移动构图' : '画笔'}
              active={!hand}
              onClick={() => grab(false)}
            />
            <Button icon={Hand} label="移动视野" active={hand} onClick={() => grab(true)} />
            <i className="vr" />
            <Button
              icon={Minus}
              label="缩小视野"
              onClick={() => zoom(bound(scale / 1.25, 0.5, 6))}
            />
            <button onClick={resetView}>{Math.round(scale * 100)}%</button>
            <Button
              icon={Plus}
              label="放大视野"
              onClick={() => zoom(bound(scale * 1.25, 0.5, 6))}
            />
            <Button icon={Focus} label="适应窗口" onClick={resetView} />
            <i className="vr" />
            {board ? (
              <Button
                icon={Scan}
                label="参考线"
                active={s.doc.guide}
                onClick={() => s.edit({ guide: !s.doc.guide })}
              />
            ) : (
              <Button
                icon={ArrowLeftRight}
                label="查看原图"
                active={original}
                onClick={() => compare(!original)}
              >
                {original ? '返回' : '原图'}
              </Button>
            )}
          </nav>
        </section>
        <aside className="edit-inspector glass">
          {board ? (
            <>
              <div className="row">
                <h3>{c.label}</h3>
                <span className="grow" />
                <Button
                  icon={RotateCcw}
                  small
                  label="复位当前画板"
                  onClick={() => edit({ boards: { ...e.boards, [c.key]: defaultBoard } })}
                >
                  复位
                </Button>
              </div>
              <div className="row fit-options">
                {(
                  [
                    ['extend', '延展'],
                    ['solid', '纯色'],
                    ['cover', '铺满'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    className={'btn ' + (id === b.fill ? 'on' : 'bevel')}
                    key={id}
                    onClick={() => arrange({ fill: id, zoom: 1, x: 0.5, y: 0.5 })}
                    aria-pressed={b.fill === id}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className={'hint ' + (isCropped ? 'warn' : '')}>
                {isCropped
                  ? '画面超出边界，请检查商品是否完整'
                  : b.fill === 'solid' || (e.cut && b.fill !== 'cover')
                    ? '完整构图 · 纯色底图'
                    : b.fill === 'cover'
                      ? '完整构图 · 铺满画板'
                      : '完整构图 · 自动延展边缘'}
              </div>
              <Slider
                label="图像缩放"
                value={b.zoom * 100}
                min={15}
                max={400}
                change={(v) => arrange({ zoom: v / 100 }, 'scale')}
              />
              <Slider
                label="水平位置"
                value={b.x * 100}
                change={(v) => arrange({ x: v / 100 }, 'x')}
              />
              <Slider
                label="垂直位置"
                value={b.y * 100}
                change={(v) => arrange({ y: v / 100 }, 'y')}
              />
              <div className="row">
                <Button
                  icon={e.linked ? Link2 : Unlink2}
                  active={e.linked}
                  label="联动画板"
                  onClick={() => (e.linked ? edit({ linked: false }) : askLink(!linked))}
                >
                  {e.linked ? '已联动 4 张' : '联动画板'}
                </Button>
                <div className="grow" />
                <label className="row">
                  底色
                  <input
                    type="color"
                    aria-label="底色"
                    value={b.paper}
                    onChange={(ev) => arrange({ paper: ev.target.value, fill: 'solid' }, 'paper')}
                  />
                </label>
              </div>
              {linked && !e.linked && (
                <div className="link-note">
                  四张画板同步后续的移动与缩放。已有位置差、底色和文字独立保留。
                  <button
                    className="btn bevel"
                    onClick={() => {
                      askLink(false)
                      edit({ linked: true })
                    }}
                  >
                    确认联动
                  </button>
                </div>
              )}
              <hr />
              <div className="row">
                <h3>画板文案</h3>
                <span className="grow" />
                <Button
                  small
                  label="自动字色"
                  active={b.autoInk}
                  onClick={() => arrange({ autoInk: !b.autoInk })}
                >
                  自动字色
                </Button>
                <input
                  aria-label="文字颜色"
                  type="color"
                  value={b.ink}
                  onChange={(ev) => arrange({ ink: ev.target.value, autoInk: false }, 'ink')}
                />
              </div>
              <input
                aria-label="独立文案"
                placeholder="只在本规格显示"
                value={b.caption}
                maxLength={200}
                onChange={(ev) => arrange({ caption: ev.target.value }, 'caption')}
              />
              <CheckBox
                text="显示项目文字层"
                checked={e.showText}
                onChange={(showText) => edit({ showText })}
              />
              <Slider
                label="字号"
                min={2}
                max={16}
                value={b.size}
                change={(size) => arrange({ size }, 'font')}
              />
              <Button
                icon={textMove ? ImageIcon : MousePointer2}
                active={textMove}
                label="切换文字移动"
                onClick={() => moveText(!textMove)}
              >
                {textMove ? '切换为移动图像' : '在画布上移动文字'}
              </Button>
            </>
          ) : (
            <>
              <div className="row">
                <h3>{mask ? '修正轮廓' : '绘制选区'}</h3>
                <span className="grow" />
                <Button
                  icon={RotateCcw}
                  small
                  label="清空当前笔触"
                  onClick={() =>
                    edit({
                      strokes: e.strokes.filter((t) =>
                        mask
                          ? ['paint', 'erase'].includes(t.tool)
                          : ['keep', 'remove'].includes(t.tool),
                      ),
                    })
                  }
                >
                  重置
                </Button>
              </div>
              <div className="row fit-options">
                <Button
                  icon={Brush}
                  label={mask ? '保留' : '涂抹'}
                  active={!minus && !hand}
                  onClick={() => {
                    subtract(false)
                    grab(false)
                  }}
                >
                  {mask ? '保留' : '涂抹'}
                </Button>
                <Button
                  icon={Eraser}
                  label={mask ? '移除' : '擦除'}
                  active={minus && !hand}
                  onClick={() => {
                    subtract(true)
                    grab(false)
                  }}
                >
                  {mask ? '移除' : '擦除'}
                </Button>
              </div>
              <Slider
                label="画笔直径"
                min={0.1}
                max={36}
                step={0.1}
                value={brush}
                change={setBrush}
              />
              <CheckBox
                checked={reveal}
                text={mask ? '显示蒙版叠色' : '显示重绘选区'}
                onChange={(v) => {
                  show(v)
                  compare(false)
                }}
              />
              <hr />
              {mask ? (
                <>
                  <div className="row mask-head">
                    <h3>主体蒙版</h3>
                    <span className="grow" />
                    <Select
                      label="蒙版来源"
                      value={e.baseMask}
                      items={[
                        [
                          'auto',
                          s.demo
                            ? '示例轮廓'
                            : a.maskSource === 'trial-alpha'
                              ? '原图透明轮廓'
                              : s.data?.layers.some(
                                    (l) => l.mask_url && l.asset_id === a.source?.id,
                                  )
                                ? '自动抠图'
                                : '边缘估算',
                        ],
                        ['empty', '空白蒙版'],
                      ]}
                      change={(v) => edit({ baseMask: v })}
                    />
                  </div>
                  <div className="row mask-actions">
                    <Button small label="细节核对" onClick={() => s.setView('proof')}>
                      细节核对
                    </Button>
                    <Button small label="用原图修复" onClick={() => s.startRepair()}>
                      用原图修复
                    </Button>
                  </div>
                  {a.masks && transparent && (
                    <div className="mask-pair">
                      <figure>
                        <Pixels source={transparent} label="透明主体" />
                        <figcaption>抠图</figcaption>
                      </figure>
                      <figure>
                        <Pixels source={a.masks.subject} label="黑白蒙版" />
                        <figcaption>蒙版</figcaption>
                      </figure>
                    </div>
                  )}
                  <CheckBox
                    text="排版时仅保留主体"
                    checked={e.cut}
                    onChange={(cut) => edit({ cut })}
                  />
                  {pic.version && a.source && (
                    <CheckBox
                      text="叠回原图主体"
                      checked={e.restore || !!(e.autoOriginal && e.protect && a.layer)}
                      onChange={(restore) => edit({ restore, autoOriginal: false })}
                    />
                  )}
                  <Button
                    icon={Download}
                    label="下载透明主体"
                    className="bevel"
                    disabled={s.busy}
                    onClick={() => s.act(snapshot)}
                  >
                    下载透明主体
                  </Button>
                  <p>蓝色标出保留区域。笔触单独保存，原始蒙版保持锁定。</p>
                </>
              ) : (
                <>
                  <CheckBox
                    text="锁定商品主体"
                    checked={e.protect}
                    onChange={(protect) => edit({ protect })}
                  />
                  <Slider
                    label="边缘羽化"
                    max={20}
                    suffix=" px"
                    value={e.feather}
                    change={(feather) => edit({ feather }, 'feather')}
                  />
                  <Slider
                    label="混合强度"
                    value={e.strength * 100}
                    change={(v) => edit({ strength: v / 100 }, 'strength')}
                  />
                  <h3>重绘候选</h3>
                  <div className="candidates">
                    {a.candidates.map((p) => (
                      <button
                        key={p.id}
                        aria-label={'候选 ' + p.name}
                        title={p.name}
                        aria-pressed={e.candidate === p.id}
                        onClick={() => {
                          edit({ candidate: p.id, job: '', scene: 'original' })
                          if (hasPaint) show(false)
                        }}
                      >
                        <Photo pic={p} />
                        {e.candidate === p.id && <Check size={16} />}
                      </button>
                    ))}
                  </div>
                  <p>
                    用另一张图替换选区，选区外保留原图。
                    {s.demo ? '可先涂抹背景，再选晨光。' : '新候选使用整张图生成，选区在本机合成。'}
                  </p>
                  {!s.demo && (
                    <>
                      <input
                        aria-label="重绘提示词"
                        placeholder="例如，改成柔和的水面"
                        maxLength={1000}
                        value={prompt}
                        onChange={(ev) => describe(ev.target.value)}
                      />
                      <Button
                        icon={Sparkles}
                        label="生成候选"
                        disabled={candidateBlocked}
                        className="bevel"
                        onClick={() => s.generatePatch(pic, prompt)}
                      >
                        {s.running
                          ? '生成中 ' + Math.round(s.running.progress * 100) + '%'
                          : '生成候选'}
                      </Button>
                      {candidateHint && <p role="status">{candidateHint}</p>}
                    </>
                  )}
                  <Button
                    icon={Eye}
                    label="预览合成"
                    disabled={!hasPaint || !a.reference}
                    onClick={() => {
                      show(false)
                      compare(false)
                    }}
                  >
                    预览合成
                  </Button>
                </>
              )}
            </>
          )}
        </aside>
      </div>
      <div className="room-base row">
        {board ? (
          <div className="board-strip">
            {channels.map((ch, i) => (
              <button
                aria-label={'画板 ' + ch.key}
                key={ch.key}
                aria-pressed={ch.key === c.key}
                onClick={() => useChannel(ch.key)}
              >
                <div className="mini">
                  <Print a={a} channel={ch} />
                </div>
                <span>
                  {labels[i]}
                  <small>{ch.key}</small>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <span className="muted">
            {original
              ? '正在对比原图'
              : e.strokes.length + ' 个笔触 · ' + (s.demo ? '示例编辑' : s.status)}
          </span>
        )}
        <div className="grow" />
        <Button
          className="bevel"
          label="返回画布"
          disabled={s.busy}
          onClick={() => {
            if (!s.doc.editions[pic.id]) edit({})
            s.close()
          }}
        >
          返回画布
        </Button>
        <Button
          className="primary"
          icon={board ? ArrowUpFromLine : ChevronDown}
          label={board ? '导出画板' : '进入排版'}
          disabled={!a.merged || !!a.error || s.busy}
          onClick={() => {
            if (board) {
              if (!s.doc.editions[pic.id]) edit({})
              s.focus(pic.id)
              s.setView('export')
            } else switchMode('boards')
          }}
        >
          {board ? '导出画板' : '进入排版'}
        </Button>
      </div>
    </>
  )
}
