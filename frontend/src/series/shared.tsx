import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, CircleAlert, LoaderCircle, PackageOpen, X, ImageOff } from 'lucide-react'
import { type Ui, source, medium } from '../launch/model'
import { Thumb } from '../launch/Common'
import type { Plan, Row } from '../launch/api'
import { useBlobImage } from '../TemplateMedia'
import { names } from '../detail'
import type { Cut, Frame, Line, Project, Style, Warning } from './api'

export const defaultStyle: Style = {
  paper: '#EDF3F7',
  accent: '#B0C6DA',
  set: 'soft',
  x: 0.5,
  y: 0.56,
  scale: 0.66,
  shadow: 0.35,
  light: -0.42,
  align: 'center',
  text_x: 0,
  text_y: 0,
  headline: true,
  show_selling: false,
  show_price: false,
  font: 'modern',
  theme: 'glacier',
  arrangement: 'left',
  copy_order: 'selling',
  scene_backdrop: 'match',
}
export const emptyCut = (): Cut => ({ source: null, mode: 'auto', strokes: [] })
export const sections = (plan: Plan) => [
  ...plan.scheme.slots.map((s) => ({ key: s.key, label: s.label })),
  ...plan.scheme.sections.map((k) => ({ key: '@' + k, label: names[k] })),
  ...(plan.scheme.copy_required ? [{ key: '@copy', label: '上架文案' }] : []),
]
export const short = (date: string) =>
  new Date(date).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const dims = (f: Frame) => (f.width ? f.width + ' × ' + f.height : 'TXT')
export const phases = {
  open: '制作中',
  running: '正在制作',
  complete: '已通过',
  stopped: '已暂停',
  interrupted: '待续作',
}
export const states = { waiting: '未制作', ready: '待审稿', failed: '未完成', approved: '已通过' }
export const unresolved = (l: Line) => l.notes.filter((n) => !n.resolved)
export const block = (l: Line) =>
  l.stale || l.frames.some((f) => f.flags.some((w) => w.level === 'error')) || !!unresolved(l).length
export type Space = {
  ui: Ui
  rows: Row[]
  select: (rows: Row[]) => void
  open: (id: string) => void
  beginImport: () => void
  back: () => void
  cache: (dirty: boolean) => void
  sync: () => void
  leave: (fn: () => void) => void
}

export type ReviewLoftScope = {
  ready: boolean
  error?: string
  units: string[]
  skus: string[]
  stamps: string[]
  checks: string[]
  staleUnits: string[]
}
export function Picture({
  media,
  alt = '',
  large = false,
}: {
  media: string
  alt?: string
  large?: boolean
}) {
  return <Thumb plan="" unit="" value={medium(media)} alt={alt} large={large} />
}
export function Original({
  media,
  alt = '',
  onLoad,
}: {
  media: string
  alt?: string
  onLoad?: (w: number, h: number) => void
}) {
  const file = useBlobImage(source(media))
  if (file?.error)
    return (
      <span className="sr-problem">
        <ImageOff size={18} />
        图片已失效
      </span>
    )
  return file?.url ? (
    <img
      draggable={false}
      src={file.url}
      alt={alt}
      onLoad={(e) => onLoad?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
    />
  ) : (
    <LoaderCircle size={17} className="spin" />
  )
}
export function Icon({
  label,
  children,
  click,
  disabled,
  pressed,
}: {
  label: string
  children: ReactNode
  click: () => void
  disabled?: boolean
  pressed?: boolean
}) {
  return (
    <button
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      className="sr-icon"
      onClick={click}
    >
      {children}
    </button>
  )
}
export function Modal({
  title,
  children,
  close,
  footer,
  wide = false,
  blocked = false,
  full = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  footer?: ReactNode
  wide?: boolean
  blocked?: boolean
  full?: boolean
}) {
  const d = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = d.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={d}
      className={'sr-pop' + (wide ? ' wide' : '') + (full ? ' full' : '')}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!blocked) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h3>{title}</h3>
        <Icon label={'关闭' + title} click={close} disabled={blocked}>
          <X size={18} />
        </Icon>
      </header>
      <div className="sr-popcontent">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>
  )
}
export function FlagList({ flags, choose }: { flags: Warning[]; choose?: (v: Warning) => void }) {
  return (
    <div className="sr-flags">
      {flags.map((v, i) => (
        <button key={i} data-level={v.level} disabled={!choose || !v.box} onClick={() => choose?.(v)}>
          <strong>{v.level === 'error' ? '需修改' : v.level === 'manual' ? '人工' : '提醒'}</strong>
          <span>{v.message}</span>
          {v.box && choose && <ArrowRight size={13} />}
        </button>
      ))}
    </div>
  )
}
export function ErrorLine({ message, retry }: { message?: string; retry?: () => void }) {
  if (!message) return null
  return (
    <div role="alert" className="sr-problem">
      <CircleAlert size={15} />
      {message}
      {retry && (
        <button className="la-link" onClick={retry}>
          重新读取
        </button>
      )}
    </div>
  )
}
export function Loading({ children }: { children: ReactNode }) {
  return (
    <div className="sr-loading" role="status">
      <LoaderCircle className="spin" size={19} />
      {children}
    </div>
  )
}
export function Empty({ children, title, desc }: { children?: ReactNode; title: string; desc: string }) {
  return (
    <div className="sr-empty">
      <PackageOpen size={32} strokeWidth={1.5} />
      <h3>{title}</h3>
      <p>{desc}</p>
      {children}
    </div>
  )
}
export function Check({
  label,
  value,
  onChange,
  disabled,
  children,
}: {
  label: string
  value: boolean
  disabled?: boolean
  onChange: (v: boolean) => void
  children?: ReactNode
}) {
  return (
    <label className="sr-check">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
        disabled={disabled}
      />
      <span>
        <CheckMark />
      </span>
      {children}
    </label>
  )
}
function CheckMark() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14">
      <path
        d="M3 8l3.6 3.7L13 4.6"
        stroke="currentColor"
        strokeWidth="1.9"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
export function usePolling(
  value: Project | undefined,
  read: (id: string) => Promise<Project>,
  accept: (p: Project) => void,
) {
  const [failure, fail] = useState('')
  useEffect(() => {
    if (value?.status !== 'running') {
      fail('')
      return
    }
    let live = true,
      timer = 0
    const poll = async () => {
      try {
        const p = await read(value.id)
        if (live) {
          fail('')
          accept(p)
        }
      } catch {
        if (live) {
          fail('连接中断，正在找回本机进度…')
          timer = window.setTimeout(poll, 1900)
        }
      }
    }
    timer = window.setTimeout(poll, 680)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [value])
  return failure
}
