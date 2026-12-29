import { useEffect, useRef, useState, type RefObject, type CSSProperties } from 'react'
import {
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Eye,
  EyeOff,
  GripVertical,
  ImagePlus,
  Layers3,
  Minus,
  Plus,
  RotateCcw,
  Scan,
  TriangleAlert,
  Trash2,
} from 'lucide-react'
import {
  details,
  dimensions,
  names,
  photoDrag,
  pixels,
  previewInput,
  type PageBlock,
  type Sheet,
} from './detail'
import { errMsg } from './studio'

type Art = { source?: string; error?: string; signature: string }
type Pictures = Record<string, Art>
export function usePictures(page: Sheet) {
  const [images, set] = useState<Pictures>({})
  const [pass, retry] = useState(0)
  const desired = useRef(new Map<string, string>())
  const running = useRef(new Map<string, Promise<Art>>())
  const memory = useRef(new Map<string, string>())
  useEffect(() => {
    const keys = new Map<string, string>()
    const tasks = page.blocks.map((b) => {
      const body = previewInput(page, b)
      const signature = JSON.stringify(body)
      keys.set(b.id, signature)
      return { body, signature, id: b.id }
    })
    const refresh = tasks.filter((v) => desired.current.get(v.id) !== v.signature)
    desired.current = keys
    const update = (id: string, pic: Art) => {
      if (desired.current.get(id) !== pic.signature) return
      set((old) => ({
        ...Object.fromEntries(Object.entries(old).filter(([key]) => desired.current.has(key))),
        [id]: pic,
      }))
    }
    const queued = new Set(refresh.map((v) => v.id))
    const timers = refresh.map(({ id, body, signature }) =>
      window.setTimeout(
        () => {
          queued.delete(id)
          if (desired.current.get(id) !== signature) return
          const previous = memory.current.get(signature)
          if (previous) {
            update(id, { source: previous, signature })
            return
          }
          const queue = running.current
          if (!queue.has(signature)) {
            const request = details
              .preview(body)
              .then(({ jpeg }) => {
                const source = 'data:image/jpeg;base64,' + jpeg
                memory.current.set(signature, source)
                if (memory.current.size > 24)
                  memory.current.delete(memory.current.keys().next().value!)
                return { source, signature }
              })
              .catch((e) => ({ error: errMsg(e), signature }))
              .finally(() => queue.delete(signature))
            queue.set(signature, request)
          }
          void queue.get(signature)!.then((pic) => update(id, pic))
        },
        images[id] ? 190 : 8,
      ),
    )
    // On an unrelated edit we still owe the current scheduled render.
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
      for (const id of queued) desired.current.delete(id)
    }
  }, [page, pass])
  return {
    images,
    reload: () => {
      desired.current.clear()
      retry((n) => n + 1)
    },
  }
}

export function Ribbon({
  page,
  focus,
  images,
  select,
  toggle,
  reorder,
  duplicate,
  remove,
  add,
}: {
  page: Sheet
  focus: string
  images: Pictures
  select: (id: string) => void
  toggle: (b: PageBlock) => void
  reorder: (from: number, to: number) => void
  duplicate: () => void
  remove: () => void
  add: () => void
}) {
  const [destination, target] = useState(-1)
  const start = useRef(-1)
  const index = page.blocks.findIndex((v) => v.id === focus)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const active = list.current?.querySelector<HTMLElement>('.is-picked')
    if (active && list.current) {
      const parent = list.current.getBoundingClientRect(),
        rect = active.getBoundingClientRect()
      if (rect.top < parent.top || rect.bottom > parent.bottom)
        active.scrollIntoView?.({ block: 'nearest' })
    }
  }, [focus, index])
  return (
    <>
      <div className="dp-ribbon" ref={list} aria-label="页面结构">
        {page.blocks.map((b, i) => {
          const label = i + 1 + ' · ' + names[b.kind]
          const art = images[b.id]
          return (
            <div
              key={b.id}
              className={
                'dp-entry' +
                (focus === b.id ? ' is-picked' : '') +
                (b.hidden ? ' is-hidden' : '') +
                (destination === i && start.current !== i
                  ? start.current > i
                    ? ' insert-before'
                    : ' insert-after'
                  : '')
              }
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', b.id)
                start.current = i
              }}
              onDragOver={(e) => {
                if (start.current >= 0) {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  target(i)
                }
              }}
              onDrop={(e) => {
                if (start.current >= 0) {
                  e.preventDefault()
                  e.stopPropagation()
                  reorder(start.current, i)
                  start.current = -1
                  target(-1)
                }
              }}
              onDragEnd={() => {
                start.current = -1
                target(-1)
              }}
            >
              <button
                className="dp-pick"
                aria-label={label}
                aria-pressed={focus === b.id}
                onClick={() => select(b.id)}
                onKeyDown={(e) => {
                  if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                    e.preventDefault()
                    reorder(i, i + (e.key === 'ArrowUp' ? -1 : 1))
                  }
                }}
              >
                <GripVertical size={14} aria-hidden="true" />
                <span className="dp-thumb">
                  {art?.source ? (
                    <img src={art.source} draggable={false} alt="" />
                  ) : (
                    <Layers3 size={16} />
                  )}
                </span>
                <span>
                  <strong>{names[b.kind]}</strong>
                  <small>
                    {b.hidden
                      ? '已隐藏'
                      : art?.error
                        ? '需调整'
                        : !b.photo && b.layout !== 'type'
                          ? '待配图'
                          : pixels(b, page.width) + ' px'}
                  </small>
                </span>
              </button>
              <button
                className="dp-action"
                aria-label={(b.hidden ? '显示' : '隐藏') + label}
                title={b.hidden ? '显示此段' : '隐藏此段'}
                onClick={() => toggle(b)}
              >
                {b.hidden ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          )
        })}
        <button className="dp-insert" disabled={page.blocks.length >= 12} onClick={add}>
          <Plus size={16} />
          添加模块
        </button>
      </div>
      <div className="dp-actions">
        <button
          className="dp-action"
          title="上移模块"
          aria-label="上移模块"
          disabled={index === 0}
          onClick={() => reorder(index, index - 1)}
        >
          <ChevronUp size={17} />
        </button>
        <button
          className="dp-action"
          title="下移模块"
          aria-label="下移模块"
          disabled={index === page.blocks.length - 1}
          onClick={() => reorder(index, index + 1)}
        >
          <ChevronDown size={17} />
        </button>
        <span className="grow" />
        <button
          className="dp-action"
          title="复制模块"
          aria-label="复制模块"
          disabled={page.blocks.length >= 12}
          onClick={duplicate}
        >
          <CopyPlus size={16} />
        </button>
        <button
          className="dp-action danger"
          title="删除模块"
          aria-label="删除模块"
          disabled={page.blocks.length === 1}
          onClick={remove}
        >
          <Trash2 size={16} />
        </button>
      </div>
    </>
  )
}

export function DetailCanvas({
  page,
  focus,
  images,
  select,
  review,
  scroll,
  replace,
  reload,
  drop,
}: {
  page: Sheet
  focus: string
  images: Pictures
  select: (id: string) => void
  drop: (id: string, key: string, files: File[]) => void
  review: boolean
  scroll: RefObject<HTMLDivElement | null>
  replace: (id: string) => void
  reload: () => void
}) {
  const [destination, aim] = useState('')
  const [zoom, magnify] = useState<number>()
  const [room, measure] = useState(600)
  const { width, height, count } = dimensions(page)
  useEffect(() => {
    const el = scroll.current
    if (!el || !window.ResizeObserver) return
    const resize = new ResizeObserver(([e]) => measure(Math.round(e.contentRect.width)))
    resize.observe(el)
    return () => resize.disconnect()
  }, [scroll])
  const size = zoom ?? Math.min(width, room, review ? 750 : 545)
  const percent = Math.round((100 * size) / width)
  const shift = (v: number) =>
    magnify(Math.round(Math.max(200, Math.min(width * 1.5, size + (width * v) / 100))))
  const visible = page.blocks.filter((b) => !b.hidden)
  return (
    <section className="dp-canvas" aria-label={review ? '整页预览' : '详情画布'}>
      <div className="dp-scroll" ref={scroll}>
        {count ? (
          <div className="dp-paper" style={{ '--sheet-width': size + 'px' } as CSSProperties}>
            {visible.map((b, i) => {
              const art = images[b.id]
              const selected = !review && focus === b.id
              const needs = !b.photo && b.layout !== 'type'
              const changed = art?.signature !== JSON.stringify(previewInput(page, b))
              const empty = b.layout === 'type' && !b.title.trim() && !b.body.trim()
              const label = i + 1 + ' · ' + names[b.kind]
              return (
                <div
                  key={b.id}
                  data-block={b.id}
                  style={{ aspectRatio: width + '/' + pixels(b, width) }}
                  className={
                    'dp-section' +
                    (selected ? ' selected' : '') +
                    (destination === b.id ? ' dp-replace' : '')
                  }
                  onDragOver={(e) => {
                    if (
                      review ||
                      !e.dataTransfer.types.some((t) => t === 'Files' || t === photoDrag)
                    )
                      return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    aim(b.id)
                  }}
                  onDragLeave={(e) => {
                    if (!(
                      e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)
                    ))
                      aim('')
                  }}
                  onDrop={(e) => {
                    aim('')
                    if (review) return
                    const key = e.dataTransfer.getData(photoDrag)
                    const files = Array.from(e.dataTransfer.files)
                    if (!key && !files.length) return
                    e.preventDefault()
                    drop(b.id, key, files)
                  }}
                >
                  <button
                    className="dp-render"
                    aria-label={'画布 ' + label}
                    onClick={() => !review && select(b.id)}
                    aria-pressed={selected}
                    aria-disabled={review}
                    tabIndex={review ? -1 : 0}
                  >
                    {art?.source ? (
                      <img
                        draggable={false}
                        alt={[b.title, b.body, b.price && page.price].filter(Boolean).join(' · ')}
                        src={art.source}
                      />
                    ) : !art?.error ? (
                      <span className="dp-rendering">正在排版…</span>
                    ) : null}
                    {!review && <span className="dp-label">{String(i + 1).padStart(2, '0')}</span>}
                    {art?.error && (
                      <span className="dp-missing">
                        <TriangleAlert size={21} />
                        {art.error}
                      </span>
                    )}
                    {empty && !art?.error && (
                      <span className="dp-missing">请填写{names[b.kind]}内容</span>
                    )}
                    {changed && art && <span className="dp-refresh">更新中</span>}
                  </button>
                  {(needs || art?.error) && !review && (
                    <button
                      className="dp-supply"
                      onClick={() => (needs ? replace(b.id) : reload())}
                    >
                      {needs ? <ImagePlus size={15} /> : <RotateCcw size={15} />}{' '}
                      {needs ? '添加配图' : '重新预览'}
                    </button>
                  )}
                  {needs && review && <span className="dp-supply">此段缺少配图</span>}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="dp-noart">已隐藏所有模块，请在「页面结构」中显示至少一段。</p>
        )}
      </div>
      <div className="dp-zoom">
        <span>
          {width} × {height} px
        </span>
        <i />
        <button
          className="dp-action"
          aria-label="缩小画布"
          title="缩小"
          disabled={size <= 200}
          onClick={() => shift(-10)}
        >
          <Minus size={14} />
        </button>
        <button className="dp-percent" title="原始尺寸" onClick={() => magnify(width)}>
          {percent}%
        </button>
        <button
          className="dp-action"
          aria-label="放大画布"
          title="放大"
          disabled={size >= width * 1.5}
          onClick={() => shift(10)}
        >
          <Plus size={14} />
        </button>
        <button
          className="dp-action"
          aria-label="适应宽度"
          title="适应宽度"
          onClick={() => magnify(undefined)}
        >
          <Scan size={15} />
        </button>
      </div>
    </section>
  )
}
