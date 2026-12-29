import { useEffect, useLayoutEffect, useState, type ComponentProps, type ReactNode, useRef } from 'react'
import { LoaderCircle, ImageOff, X, ChevronDown, type LucideIcon } from 'lucide-react'
import { getBlob } from './api'
import type { Picture } from './document'

export function Button({
  icon: Icon,
  label,
  children,
  active,
  small,
  ...rest
}: ComponentProps<'button'> & { icon?: LucideIcon; label: string; active?: boolean; small?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={[
        'btn',
        !children ? 'icon' : '',
        active ? 'on' : '',
        small ? 'compact' : '',
        rest.className,
      ].join(' ')}
    >
      {Icon && <Icon size={small ? 15 : 19} strokeWidth={1.65} />}
      {children}
    </button>
  )
}
const files = new Map<string, { count: number; promise: Promise<string> }>()
function retain(url: string) {
  let file = files.get(url)
  if (!file) {
    file = { count: 0, promise: getBlob(url).then((b) => URL.createObjectURL(b)) }
    files.set(url, file)
  }
  file.count++
  return file.promise
}
function release(url: string) {
  const file = files.get(url)
  if (file && !--file.count) {
    files.delete(url)
    file.promise.then(URL.revokeObjectURL.bind(URL)).catch(() => {})
  }
}
export function Photo({
  pic,
  className = '',
  fit = 'cover',
}: {
  pic: Picture
  className?: string
  fit?: 'contain' | 'cover'
}) {
  const [result, set] = useState<{ key: string; value: string }>()
  const url = pic.url
  useEffect(() => {
    if (url === '/lune.png') return
    let live = true
    retain(url)
      .then((value) => {
        if (live) set({ key: url, value })
      })
      .catch(() => {
        if (live) set({ key: url, value: '' })
      })
    return () => {
      live = false
      release(url)
    }
  }, [url])
  const src = pic.side ? url : result?.key === url ? result.value : undefined
  return (
    <span className={'photo ' + className}>
      {src ? (
        <img
          alt={pic.name}
          draggable={false}
          src={src}
          style={{
            objectFit: pic.side ? 'cover' : fit,
            objectPosition: pic.side ?? 'center',
            filter: pic.filter,
          }}
        />
      ) : src === undefined ? (
        <LoaderCircle size={15} className="spin" />
      ) : (
        <ImageOff aria-label="图片加载失败" />
      )}
    </span>
  )
}
export function Modal({
  title,
  close,
  children,
  kind = '',
  back = true,
}: {
  title: string
  close: () => void
  children: ReactNode
  kind?: string
  back?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // Layout-effect cleanup runs before the dialog is detached, so close()
    // can restore keyboard focus to the element that opened the modal.
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={'dialog glass ' + kind}
      onCancel={(e) => {
        e.preventDefault()
        if (back) close()
      }}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        if (
          back &&
          e.target === e.currentTarget &&
          (e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom)
        )
          close()
      }}
    >
      <header className="row">
        <h2>{title}</h2>
        <span className="grow" />
        <Button icon={X} label="关闭" disabled={!back} onClick={close} />
      </header>
      {children}
    </dialog>
  )
}
export function Select({
  value,
  label,
  items,
  change,
}: {
  value: string
  label: string
  items: [string, string][]
  change: (val: string) => void
}) {
  return (
    <label className="select bevel">
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {items.map(([v, l]) => (
          <option value={v} key={v}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown size={15} />
    </label>
  )
}
export function Range({
  value,
  label,
  change,
}: {
  value: number
  label: string
  change: (n: number) => void
}) {
  return (
    <label className="range">
      <span>{label}</span>
      <input
        type="range"
        aria-label={label}
        value={value}
        style={{
          background:
            'linear-gradient(to right, var(--blue), var(--blue) ' +
            value +
            '%, var(--line) ' +
            value +
            '%)',
        }}
        onChange={(e) => change(+e.target.value)}
      />
      <output className="bevel">{value}%</output>
    </label>
  )
}
