import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, CircleAlert, ImageOff, LoaderCircle, RotateCw, X } from 'lucide-react'
import { useBlobImage } from '../TemplateMedia'
import { photo } from '../catalog'
import { useCatalogRead as useRead } from '../catalogState'
import { api, type Art } from './api'
import { dataSrc, source, type Ui } from './model'

export function Thumb({
  plan,
  unit,
  value,
  alt = '',
  large = false,
}: {
  plan: string
  unit: string
  value: Art
  alt?: string
  large?: boolean
}) {
  const target = useRef<HTMLSpanElement>(null)
  const [visible, set] = useState(large)
  useEffect(() => {
    if (visible || !target.current) return
    if (!window.IntersectionObserver) {
      set(true)
      return
    }
    const o = new IntersectionObserver(
      ([v]) => {
        if (v.isIntersecting) {
          set(true)
          o.disconnect()
        }
      },
      { rootMargin: '100px' },
    )
    o.observe(target.current)
    return () => o.disconnect()
  }, [visible])
  const modified = value.mark || Object.keys(value.edits).length > 0
  const blob = useBlobImage(
    visible && !modified
      ? value.ref
        ? photo({ ref: value.ref }, large)
        : value.media
          ? source(value.media)
          : undefined
      : undefined,
  )
  const p = useRead(
    visible && modified ? JSON.stringify([plan, unit, value]) : '',
    () => api.preview(plan, unit, value),
    large ? 170 : 40,
  )
  const link = modified ? (p.data ? dataSrc(p.data.jpeg) : null) : blob?.url
  return (
    <span className="la-thumb" ref={target} aria-busy={!link && !blob?.error && !p.issue}>
      {link ? (
        <img alt={alt} src={link} draggable={false} />
      ) : p.issue || blob?.error ? (
        <span title={p.issue || '图片读取失败'} role="img" aria-label="图片读取失败">
          <ImageOff size={17} />
        </span>
      ) : null}
    </span>
  )
}

export function Loading({
  children = '正在读取…',
  issue,
  retry,
}: {
  children?: ReactNode
  issue?: string
  retry?: () => void
}) {
  return (
    <div className="la-loading" role={issue ? 'alert' : 'status'}>
      {issue ? (
        <>
          <CircleAlert size={18} />
          {issue}
          {retry && (
            <button className="md-secondary" onClick={retry}>
              <RotateCw size={14} />
              重试
            </button>
          )}
        </>
      ) : (
        <>
          <LoaderCircle size={19} className="spin" />
          {children}
        </>
      )}
    </div>
  )
}
export function Feedback({ ui }: { ui: Pick<Ui, 'notice' | 'error' | 'fail' | 'tell'> }) {
  const msg = ui.error || ui.notice
  if (!msg) return null
  return (
    <div className="la-toast" data-error={!!ui.error} role={ui.error ? 'alert' : 'status'}>
      {msg}
      <button
        aria-label="关闭提示"
        onClick={() => {
          ui.fail('')
          ui.tell('')
        }}
      >
        <X size={15} />
      </button>
    </div>
  )
}

export function Drawer({
  ui,
  title,
  overline,
  wide = false,
  section,
  children,
  notice,
  footer,
  save,
  back = ui.back,
}: {
  ui: Ui
  title: string
  overline?: string
  wide?: boolean
  section?: string | number | boolean
  children: ReactNode
  notice?: ReactNode
  footer?: ReactNode
  save?: () => void
  back?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const pane = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0
  }, [section])
  return (
    <dialog
      className="la-drawer"
      ref={dialog}
      aria-label={title}
      data-wide={wide}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        back()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          if (!ui.busy) save?.()
        }
      }}
      onClick={(e) => {
        if (e.target === dialog.current) {
          const b = dialog.current.getBoundingClientRect()
          if (
            e.clientX < b.left ||
            e.clientY < b.top ||
            e.clientX > b.right ||
            e.clientY > b.bottom
          )
            back()
        }
      }}
    >
      <header className="la-drawer-head">
        <div>
          {overline && <small>{overline}</small>}
          <h2>{title}</h2>
        </div>
        <button className="md-icon" aria-label="关闭面板" onClick={back} disabled={ui.busy}>
          <X size={17} />
        </button>
      </header>
      <div className="la-pane" ref={pane}>
        {children}
      </div>
      <Feedback ui={ui} />
      {notice}
      {footer && <footer className="la-foot">{footer}</footer>}
    </dialog>
  )
}
export function Discard({ stay, leave }: { stay: () => void; leave: () => void }) {
  const d = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = d.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={d}
      className="la-discard"
      aria-label="尚未保存"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        stay()
      }}
    >
      <h2>还有改动没保存</h2>
      <p>离开后，这次编辑的内容会丢失。已保存的版本仍然保留。</p>
      <div className="la-row end">
        <button className="md-primary" onClick={stay}>
          继续编辑
        </button>
        <button className="md-secondary" onClick={leave}>
          放弃改动
        </button>
      </div>
    </dialog>
  )
}
export function useDirty(ui: Ui, changed: boolean) {
  const fn = ui.setDirty
  useLayoutEffect(() => {
    fn(changed)
    return () => fn(false)
  }, [fn, changed])
}

export function Move({
  index,
  count,
  onChange,
  label,
}: {
  index: number
  count: number
  onChange: (to: number) => void
  label: string
}) {
  return (
    <span className="la-move">
      <button
        type="button"
        aria-label={'前移' + label}
        title="前移"
        disabled={index === 0}
        onClick={() => onChange(index - 1)}
      >
        <ArrowUp size={15} />
      </button>
      <button
        type="button"
        aria-label={'后移' + label}
        title="后移"
        disabled={index >= count - 1}
        onClick={() => onChange(index + 1)}
      >
        <ArrowDown size={15} />
      </button>
    </span>
  )
}

export function Check({
  label,
  checked,
  toggle,
  disabled = false,
  part = false,
}: {
  label: string
  checked: boolean
  toggle: () => void
  disabled?: boolean
  part?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (ref.current) ref.current.indeterminate = part
  }, [part])
  return (
    <input
      className="la-check"
      type="checkbox"
      ref={ref}
      aria-label={label}
      disabled={disabled}
      checked={checked}
      onChange={toggle}
    />
  )
}
