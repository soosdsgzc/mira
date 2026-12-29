import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronsLeftRight,
  ImagePlus,
  LockKeyhole,
  Move,
  RefreshCw,
  RotateCcw,
  ScanLine,
  SplitSquareHorizontal,
} from 'lucide-react'
import { Modal } from './ui'
import { bound } from './recipe'
import { ctx, png, surface } from './render'
import { getBlob, type Asset, type Channel, type TrialDraft, type TrialSettings } from './api'
import {
  backdrops,
  compose,
  drawSet,
  drawOriginal,
  frameFor,
  initialScene,
  loadBackdrops,
  loadSample,
  neutralPose,
  prepareSubject,
  type Capture,
  type TrialScene,
} from './trialRender'
import './trial.css'

type Props = {
  channels: Channel[]
  source?: File
  asset?: Asset
  prompt: string
  ratio: TrialSettings['channel_key']
  initial?: TrialSettings
  busy: boolean
  close: () => void
  accept: (file: File, trial: TrialDraft, assetId?: string) => Promise<void>
}

async function getSource(asset?: Asset) {
  if (!asset) return loadSample()
  const raw = await getBlob(asset.preview_url)
  const type = asset.media_type ?? raw.type
  const name = /[.](png|jpe?g|webp)$/i.test(asset.original_filename)
    ? asset.original_filename
    : asset.original_filename + '.' + (type.split('/')[1] || 'png')
  return new File([raw], name, { type })
}

function Swatch({ sets, scene }: { sets?: HTMLCanvasElement; scene: TrialScene }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (sets && ref.current) drawSet(ctx(ref.current), sets, scene)
  }, [sets, scene])
  return <canvas ref={ref} width={146} height={128} aria-hidden="true" />
}

export function Trial({
  channels,
  source,
  asset,
  prompt,
  ratio,
  initial,
  busy,
  close,
  accept,
}: Props) {
  const [options, change] = useState<TrialSettings>(
    () =>
      initial || {
        scene: initialScene(prompt),
        channel_key: ratio,
        ...neutralPose,
        shadow: true,
        keep: false,
      },
  )
  const [sets, setSets] = useState<HTMLCanvasElement>()
  const [item, setItem] = useState<Capture>()
  const [pending, loading] = useState(true)
  const [error, report] = useState('')
  const [compare, show] = useState(false)
  const [split, slide] = useState(35)
  const [placing, place] = useState(false)
  const [dragging, drag] = useState(false)
  const [attempt, refresh] = useState(0)
  const [selected, choose] = useState(source)
  const acceptedSource = useRef(source)
  const [processing, save] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLCanvasElement>(null)
  const before = useRef<HTMLCanvasElement>(null)
  const held = useRef<{ x: number; y: number; pointer: number } | null>(null)
  const saving = useRef(false)
  const locked = busy || processing
  const channel = channels.find((c) => c.key === options.channel_key)!
  const patch = (delta: Partial<TrialSettings>) => change((v) => ({ ...v, ...delta }))
  useEffect(() => {
    let live = true
    loading(true)
    report('')
    Promise.all([
      sets || loadBackdrops(),
      (selected ? Promise.resolve(selected) : getSource(asset)).then(prepareSubject),
    ])
      .then(([backdrops, product]) => {
        if (!live) return
        if (acceptedSource.current !== selected) patch({ ...neutralPose, keep: false })
        acceptedSource.current = selected
        setSets(backdrops)
        setItem(product)
        loading(false)
      })
      .catch((e) => {
        if (live) {
          report(e instanceof Error ? e.message : '无法准备试拍，请换一张图')
          loading(false)
        }
      })
    return () => {
      live = false
    }
  }, [selected, attempt, asset?.id])
  const ready = !!(
    sets &&
    item &&
    channel &&
    !pending &&
    !locked &&
    item.file === (selected ?? item.file)
  )
  const rejected = !pending && !!item && selected !== acceptedSource.current
  const product = options.keep ? item?.original : item?.cut
  useLayoutEffect(() => {
    const c = view.current
    if (!sets || !item || !c) return
    const frame = requestAnimationFrame(() => compose(c, sets, item, options))
    return () => cancelAnimationFrame(frame)
  }, [sets, item, options])
  useLayoutEffect(() => {
    const c = before.current
    if (!compare || !c || !item) return
    drawOriginal(c, item, options)
  }, [item, channel, compare, options])

  function replace(files: File[]) {
    if (locked || !files.length) return
    if (files.length > 1) {
      report('每次试拍一件商品，批量图片请使用商品套图')
      return
    }
    if (files[0] === selected) return
    loading(true)
    show(false)
    choose(files[0])
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (!ready || compare || !product || !e.isPrimary || e.button !== 0 || !view.current) return
    const box = e.currentTarget.getBoundingClientRect()
    const f = frameFor(view.current, product, options)
    const px = (e.clientX - box.left) / box.width,
      py = (e.clientY - box.top) / box.height
    const x = px * channel.width,
      y = py * channel.height
    if (x < f.left || x > f.left + f.width || y < f.top || y > f.bottom) return
    e.currentTarget.setPointerCapture(e.pointerId)
    held.current = {
      x: px - f.cx / channel.width,
      y: py - f.bottom / channel.height,
      pointer: e.pointerId,
    }
    place(true)
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!held.current || held.current.pointer !== e.pointerId || !product || !view.current) return
    const box = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - box.left) / box.width - held.current.x
    const y = (e.clientY - box.top) / box.height - held.current.y
    const f = frameFor(view.current, product, {
      ...options,
      x: Math.abs(x - 0.5) < 0.01 ? 0.5 : x,
      y: Math.abs(y - 0.8) < 0.01 ? 0.8 : y,
    })
    patch({ x: f.cx / channel.width, y: f.bottom / channel.height })
  }
  function end() {
    held.current = null
    place(false)
  }
  async function commit() {
    if (!ready || !item || !sets || saving.current) return
    saving.current = true
    save(true)
    report('')
    try {
      // Render from the current values, never from a queued preview frame or its comparison overlay.
      const full = surface(channel.width, channel.height)
      compose(full, sets, item, options)
      const image = await png(full)
      await accept(item.file, { options, image }, !selected ? asset?.id : undefined)
    } catch (e) {
      report(e instanceof Error ? e.message : '未能保存试拍，请重试')
    } finally {
      saving.current = false
      save(false)
    }
  }
  return (
    <Modal title="本机试拍" kind="trial" close={close} back={!locked}>
      <div
        className="trial-body"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            e.stopPropagation()
            drag(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          drag(false)
          replace(Array.from(e.dataTransfer.files))
        }}
        onPaste={(e) => {
          e.stopPropagation()
          if (e.clipboardData.files.length) {
            e.preventDefault()
            replace(Array.from(e.clipboardData.files))
          }
        }}
      >
        <div className="trial-stage">
          <div className="trial-toolbar">
            <div className="trial-safe">
              <LockKeyhole size={14} /> 本机合成 · 免费
            </div>
            <div className="trial-actions">
              <button
                aria-label="对比原图"
                aria-pressed={compare}
                onClick={() => show(!compare)}
                disabled={!ready}
              >
                <SplitSquareHorizontal size={15} /> 对比原图
              </button>
              <button
                title="还原商品位置和大小"
                aria-label="重置构图"
                onClick={() => patch(neutralPose)}
                disabled={!ready}
              >
                <RotateCcw size={15} />
                重置
              </button>
            </div>
          </div>
          <div className="trial-board">
            {item && channel && (
              <div
                className={'trial-frame' + (placing ? ' placing' : '')}
                style={{
                  aspectRatio: channel.width / channel.height,
                  width: 'min(100%, ' + (100 * channel.width) / channel.height + 'cqh)',
                }}
              >
                <canvas
                  aria-label="试拍画面"
                  tabIndex={compare ? -1 : 0}
                  ref={view}
                  width={channel.width}
                  height={channel.height}
                  onPointerDown={down}
                  onPointerMove={move}
                  onLostPointerCapture={end}
                  onPointerCancel={end}
                  onPointerUp={end}
                  onKeyDown={(e) => {
                    if (!ready || compare || !product || !e.key.startsWith('Arrow')) return
                    e.preventDefault()
                    e.stopPropagation()
                    const step = e.shiftKey ? 10 : 1
                    const f = frameFor(e.currentTarget, product, options)
                    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
                    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
                    patch({
                      x: bound((f.cx + dx) / channel.width),
                      y: bound((f.bottom + dy) / channel.height),
                    })
                  }}
                />
                {placing && options.x === 0.5 && <i className="trial-align" />}
                {compare && (
                  <>
                    <canvas
                      aria-label="试拍前原图"
                      ref={before}
                      width={channel.width}
                      height={channel.height}
                      style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}
                    />
                    <span className="trial-tag">原图</span>
                    <span className="trial-tag after">试拍</span>
                    <span className="trial-line" style={{ left: split + '%' }}>
                      <ChevronsLeftRight size={18} />
                    </span>
                    <input
                      className="trial-divider"
                      type="range"
                      min={0}
                      max={100}
                      aria-label="试拍对比分割线"
                      value={split}
                      onChange={(e) => slide(+e.target.value)}
                    />
                  </>
                )}
              </div>
            )}
            {(pending || dragging) && (
              <div className="trial-wait" role="status">
                <ScanLine size={22} />
                {dragging ? '松开以替换商品' : '正在准备商品…'}
              </div>
            )}
            {!pending && !item && (
              <button className="btn bevel" onClick={() => input.current?.click()}>
                <ImagePlus size={17} />
                添加商品图
              </button>
            )}
          </div>
          <div className="trial-foot">
            <span>
              {compare ? <ChevronsLeftRight size={15} /> : <Move size={14} />}{' '}
              {compare ? '滑动查看原图和试拍效果' : '拖动商品调整位置'}
            </span>
            <span>
              {channel?.width} × {channel?.height} px
            </span>
          </div>
        </div>
        <div className="trial-adjust">
          <input
            hidden
            aria-label="试拍商品图"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            ref={input}
            onChange={(e) => {
              replace(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
          <button
            className="trial-source"
            aria-label="替换试拍商品"
            onClick={() => input.current?.click()}
            disabled={locked}
          >
            {item && <SubjectIcon item={item} />}
            <span>
              <strong>
                {(rejected ? acceptedSource.current : selected)?.name ||
                  asset?.original_filename ||
                  'mira 香氛 · 示例'}
              </strong>
              <small>
                {pending
                  ? '正在读取图片'
                  : item?.method === 'alpha'
                    ? '已保留透明边缘'
                    : item?.method === 'solid' && !options.keep
                      ? '已分离纯色背景'
                      : '保留整张原图'}
              </small>
            </span>
            <i>
              <ImagePlus size={16} /> 换图
            </i>
          </button>
          <div className="trial-field">
            <h3>选择布景</h3>
            <div className="trial-sets">
              {backdrops.map((b) => (
                <button
                  key={b.key}
                  data-scene={b.key}
                  aria-pressed={options.scene === b.key}
                  onClick={() => patch({ scene: b.key })}
                >
                  <Swatch sets={sets} scene={b.key} />
                  {options.scene === b.key && <Check size={14} />}
                  <span>{b.name}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="trial-field">
            <h3>画幅比例</h3>
            <div className="trial-ratios">
              {channels.map((c) => (
                <button
                  key={c.key}
                  aria-pressed={c.key === options.channel_key}
                  onClick={() => patch({ channel_key: c.key as TrialSettings['channel_key'] })}
                >
                  <i
                    style={{
                      width: Math.min(14, (14 * c.width) / c.height),
                      height: Math.min(14, (14 * c.height) / c.width),
                    }}
                  />
                  {c.key}
                </button>
              ))}
            </div>
          </div>
          <div className="trial-field">
            <h3>商品位置</h3>
            <div className="trial-poses">
              {(
                [
                  ['靠左', 0.29],
                  ['居中', 0.5],
                  ['靠右', 0.71],
                ] as const
              ).map(([name, x]) => (
                <button
                  key={name}
                  aria-label={'商品' + name}
                  aria-pressed={Math.abs(options.x - x) < 0.005}
                  onClick={() => patch({ x })}
                >
                  <i
                    style={{
                      justifyContent: x === 0.5 ? 'center' : x < 0.5 ? 'flex-start' : 'flex-end',
                    }}
                  />
                  {name}
                </button>
              ))}
            </div>
          </div>
          <div className="trial-field">
            <h3>
              <label htmlFor="trial-scale">商品大小</label>
              <output>{Math.round(options.scale * 100)}%</output>
            </h3>
            <input
              style={{ backgroundSize: ((options.scale - 0.5) / 0.75) * 100 + '% 4px,100% 4px' }}
              id="trial-scale"
              type="range"
              min="50"
              max="125"
              step={1}
              value={Math.round(options.scale * 100)}
              onChange={(e) => patch({ scale: +e.target.value / 100 })}
            />
            <div className="trial-checks">
              <label>
                <input
                  type="checkbox"
                  checked={options.shadow}
                  onChange={(e) => patch({ shadow: e.target.checked })}
                />{' '}
                自然光影
              </label>
              {item?.method === 'solid' && (
                <label>
                  <input
                    type="checkbox"
                    checked={options.keep}
                    onChange={(e) => patch({ keep: e.target.checked })}
                  />{' '}
                  保留原背景
                </label>
              )}
            </div>
          </div>
          <div className="trial-next">
            {error ? (
              <div role="alert">
                {error}{' '}
                <button
                  disabled={locked}
                  onClick={() => {
                    if (rejected) choose(acceptedSource.current)
                    else if (ready) report('')
                    else refresh(attempt + 1)
                  }}
                >
                  {!ready && <RefreshCw size={13} />}
                  {rejected ? '返回上一张' : ready ? '知道了' : '重试'}
                </button>
              </div>
            ) : (
              <p>
                {item?.method === 'whole'
                  ? '背景较复杂，已保留整图。建议换用白底图或透明 PNG。'
                  : '只在本机处理，原图与试拍效果会分别保留。'}
              </p>
            )}
            <button className="btn primary" disabled={!ready} onClick={commit}>
              {locked ? '正在保存…' : asset ? '保存为新版本' : '在画布中继续'}
              <ArrowUpRight size={18} />
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
function SubjectIcon({ item }: { item: Capture }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current!
    const g = ctx(c),
      photo = item.original
    const size = 106 / Math.max(photo.width, photo.height),
      w = photo.width * size,
      h = photo.height * size
    g.clearRect(0, 0, 120, 120)
    g.drawImage(photo, (120 - w) / 2, (120 - h) / 2, w, h)
  }, [item])
  return <canvas ref={ref} width={120} height={120} aria-hidden />
}
