import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Expand,
  FileCheck2,
  ImageOff,
  LoaderCircle,
  Minimize2,
  RefreshCw,
  Save,
  X,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { DeskDialog } from './DeskUI'
import { useBlobImage } from './TemplateMedia'
import { formatBytes, type SelectionCandidate } from './templates'
import { placement, resolution, type Settings, type Size } from './delivery'

export type Pane = 'list' | 'preview' | 'options'
export function PanelTabs({
  pane,
  show,
  last,
  first,
}: {
  pane: Pane
  show: (s: Pane) => void
  last: string
  first: string
}) {
  const opts = [
    ['list', first],
    ['preview', '预览'],
    ['options', last],
  ] as const
  return (
    <nav className="dl-pane-tabs" aria-label="交付面板">
      {opts.map(([key, title]) => (
        <button key={key} aria-pressed={pane === key} onClick={() => show(key)}>
          {title}
        </button>
      ))}
    </nav>
  )
}

export function Thumb({ item }: { item: SelectionCandidate }) {
  const [show, display] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const state = useBlobImage(show ? item.thumbnail_url : undefined, item.sha256)
  useEffect(() => {
    if (!ref.current || !window.IntersectionObserver) {
      display(true)
      return
    }
    const listener = new IntersectionObserver(([entry]) => display(entry.isIntersecting), {
      rootMargin: '140px',
    })
    listener.observe(ref.current)
    return () => listener.disconnect()
  }, [])
  return (
    <span ref={ref} className="dl-thumb" aria-hidden="true">
      {state?.url ? (
        <img src={state.url} alt="" draggable={false} />
      ) : state?.error ? (
        <ImageOff size={16} />
      ) : null}
    </span>
  )
}

export function Notice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div className="dl-error" role="alert">
      <CircleAlert size={16} />
      <span>{children}</span>
      {retry && (
        <button onClick={retry}>
          <RefreshCw size={13} />
          重新读取
        </button>
      )}
    </div>
  )
}
export function Pending({ text }: { text: string }) {
  return (
    <div className="dl-center" role="status">
      <LoaderCircle size={25} className="spin" />
      {text}
    </div>
  )
}
export function FitIcon({ target }: { target: Size }) {
  const side = Math.max(target.width, target.height) / 19
  return (
    <i className="dl-ratio" aria-hidden="true">
      <i
        style={{
          width: Math.max(3, target.width / side),
          height: Math.max(3, target.height / side),
        }}
      />
    </i>
  )
}

export function Picture({
  url,
  rev,
  title,
  description,
  size,
  previous,
  next,
  index,
  count,
  mobile,
  setting,
  bytes,
  below,
}: {
  url: string
  rev: string
  title: string
  description: string
  size: Size
  bytes?: number
  previous: () => void
  next: () => void
  index: number
  count: number
  mobile?: boolean
  setting?: { image: SelectionCandidate; options: Settings }
  below?: ReactNode
}) {
  const [attempt, retry] = useState(0)
  const [zoom, open] = useState(false)
  const [broken, fail] = useState('')
  const canvas = useRef<HTMLElement>(null)
  useEffect(() => {
    function browse(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const el = e.target
      if (
        !(el instanceof HTMLElement) ||
        el.isContentEditable ||
        el.closest('input, textarea, select, [role="slider"]')
      )
        return
      if (!el.closest('dialog')?.matches('.dl-dialog, .dl-zoom')) return
      if (!zoom && canvas.current && getComputedStyle(canvas.current).display === 'none') return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'ArrowLeft' && index > 0) previous()
      if (e.key === 'ArrowRight' && index + 1 < count) next()
    }
    window.addEventListener('keydown', browse, true)
    return () => window.removeEventListener('keydown', browse, true)
  }, [index, count, previous, next, zoom])
  const state = useBlobImage(url, rev + ':' + attempt)
  const imgUrl = state?.url
  const css = {
    '--dl-ratio': size.width / size.height,
    backgroundColor: setting && !setting.options.transparent ? setting.options.paper : undefined,
  } as CSSProperties
  const art = (
    <div className="dl-matte">
      {imgUrl && broken !== imgUrl ? (
        <div className="dl-paper" style={css}>
          <img
            key={imgUrl}
            alt={title + ' · ' + resolution(size)}
            onError={() => fail(imgUrl)}
            src={imgUrl}
            style={setting ? placement(setting.image, size, setting.options) : undefined}
            draggable={false}
          />
        </div>
      ) : state?.error || (!!imgUrl && broken === imgUrl) ? (
        <div className="dl-center dl-media-error" role="alert">
          <ImageOff size={21} />
          暂时无法载入图片
          <button className="md-secondary" onClick={() => retry(attempt + 1)}>
            重新载入图片
          </button>
        </div>
      ) : (
        <LoaderCircle role="status" aria-label="载入图片" className="spin" size={22} />
      )}
    </div>
  )
  const arrows = (
    <div className="dl-pager">
      <button
        className="md-icon"
        title="上一张（←）"
        aria-keyshortcuts="ArrowLeft"
        aria-label="上一张"
        onClick={previous}
        disabled={index <= 0}
      >
        <ChevronLeft size={16} />
      </button>
      <small aria-live="polite">
        {index + 1} / {count}
      </small>
      <button
        className="md-icon"
        title="下一张（→）"
        aria-keyshortcuts="ArrowRight"
        aria-label="下一张"
        onClick={next}
        disabled={index >= count - 1}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  )
  return (
    <section ref={canvas} className={'dl-canvas' + (mobile ? ' is-visible' : '')} aria-label="成片预览">
      <div className="dl-view-top">
        <div className="dl-title">
          <h3 title={title}>{title}</h3>
          <small title={description}>{description}</small>
        </div>
        {!zoom && arrows}
        <button
          className="md-icon"
          onClick={() => open(true)}
          disabled={!imgUrl || broken === imgUrl}
          title="放大查看"
          aria-label="放大查看"
        >
          <Expand size={15} />
        </button>
      </div>
      <div className="dl-studio">
        {art}
        <div className="dl-pixel-line">
          {typeof bytes === 'number' ? (
            <>
              <FileCheck2 size={14} />
              实际成片
            </>
          ) : (
            '构图预览'
          )}
          <i />
          {resolution(size)} px{bytes !== undefined && <> · {formatBytes(bytes)}</>}
        </div>
      </div>
      {below}
      {zoom &&
        createPortal(
          <DeskDialog className="dl-zoom" close={() => open(false)} title="放大查看成片">
            <div className="dl-view-top">
              <div className="dl-title">
                <h3>{title}</h3>
                <small>
                  {resolution(size)} px · {size.name}
                </small>
              </div>
              {arrows}
              <button
                className="md-icon"
                onClick={() => open(false)}
                aria-label="退出放大"
                title="退出放大"
              >
                <Minimize2 size={17} />
              </button>
            </div>
            {art}
          </DeskDialog>,
          document.body,
        )}
    </section>
  )
}

export function SmallForm({
  title,
  children,
  close,
  submit,
  action,
  error,
}: {
  title: string
  children: ReactNode
  close: () => void
  submit: () => void
  action: string
  error?: string
}) {
  // A tab may go display:none on resize. Keep the active modal outside its hidden panel.
  return createPortal(
    <DeskDialog small title={title} close={close} className="dl-mini">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <header>
          <h3>{title}</h3>
          <button
            type="button"
            className="md-icon"
            onClick={close}
            title="关闭"
            aria-label={'关闭' + title}
          >
            <X size={15} />
          </button>
        </header>
        {children}
        {error && <Notice>{error}</Notice>}
        <footer>
          <button type="button" className="md-secondary" onClick={close}>
            取消
          </button>
          <button type="submit" className="md-primary">
            <Save size={15} />
            {action}
          </button>
        </footer>
      </form>
    </DeskDialog>,
    document.body,
  )
}
