import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImageOff, LoaderCircle, X } from 'lucide-react'
import { mediaPath } from '../event/api'

type SourceEntry = { promise: Promise<string>; count: number }
const urlCache = new Map<string, SourceEntry>()

function acquireSourceUrl(hash: string) {
  let entry = urlCache.get(hash)
  if (!entry) {
    const promise = mediaPath(hash).then((blob) => {
      if (typeof URL === 'undefined' || !URL.createObjectURL) throw Error('无法预览素材')
      return URL.createObjectURL(blob)
    })
    const next: SourceEntry = { promise, count: 0 }
    urlCache.set(hash, next)
    promise.catch(() => {
      if (urlCache.get(hash) === next) urlCache.delete(hash)
    })
    entry = next
  }
  entry.count++
  return entry.promise
}

function releaseSourceUrl(hash: string) {
  const entry = urlCache.get(hash)
  if (!entry) return
  entry.count--
  if (entry.count > 0) return
  urlCache.delete(hash)
  entry.promise
    .then((url) => {
      if (typeof URL !== 'undefined' && URL.revokeObjectURL) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          /* ignore */
        }
      }
    })
    .catch(() => {})
}

export function SourceImage({
  hash,
  alt,
  className = '',
  fit = 'contain',
}: {
  hash?: string | null
  alt: string
  className?: string
  fit?: 'contain' | 'cover'
}) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!hash) {
      setUrl('')
      setFailed(false)
      return
    }
    let live = true
    let acquired = true
    setFailed(false)
    acquireSourceUrl(hash)
      .then((value) => {
        if (live) setUrl(value)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
      if (acquired) {
        acquired = false
        releaseSourceUrl(hash)
      }
    }
  }, [hash])
  if (!hash || failed)
    return (
      <span className={'loft-thumb-fallback ' + className} role="img" aria-label={alt + ' 载入失败'}>
        <ImageOff size={16} />
      </span>
    )
  if (!url)
    return (
      <span className={'loft-thumb-loading ' + className} role="img" aria-label={alt + ' 正在载入'}>
        <LoaderCircle size={15} className="spin" />
      </span>
    )
  return (
    <img
      className={className}
      src={url}
      alt={alt}
      draggable={false}
      style={{ objectFit: fit, width: '100%', height: '100%' }}
    />
  )
}

type SheetEntry = {
  node: () => HTMLDivElement | null
  close: () => void
  dismissable: () => boolean
}

const openSheets: SheetEntry[] = []
let lastPointerTarget: HTMLElement | null = null

if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              'button, a[href], summary, input, select, textarea, [role="button"], [tabindex]',
            )
          : null
      lastPointerTarget = target
    },
    true,
  )
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  )
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  const nodes = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], summary, input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
  )
  return Array.from(nodes).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.hasAttribute('hidden') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      !el.closest('[hidden], [inert]'),
  )
}

function topSheet(): SheetEntry | undefined {
  let top = openSheets[openSheets.length - 1]
  for (const entry of openSheets) {
    const topNode = top?.node()
    const node = entry.node()
    if (node && topNode && node !== topNode && topNode.contains(node)) top = entry
  }
  return top
}

function onSheetKeyDown(event: KeyboardEvent) {
  const top = topSheet()
  if (!top) return
  const node = top.node()
  if (!node) return
  if (event.isComposing || event.keyCode === 229) return
  const mod = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()
  if (mod && key === 's') {
    // 所有摄影棚 Sheet 打开时都阻止浏览器另存为和底稿保存快捷键穿透。
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const target = event.target
  const active = document.activeElement
  const typing = isEditable(target) || isEditable(active)
  if (mod && (key === 'z' || key === 'y')) {
    if (typing) {
      // 保留输入框自身编辑/撤销；若测试或环境把事件派发到 window，也不让底稿监听收到。
      if (!isEditable(target)) event.stopImmediatePropagation()
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (top.dismissable()) top.close()
    return
  }
  if (event.key === 'Tab') {
    const items = focusableIn(node)
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!items.length) {
      node.focus()
      return
    }
    const current = active instanceof HTMLElement ? items.indexOf(active) : -1
    if (current === -1) {
      const first = event.shiftKey ? items[items.length - 1] : items[0]
      first.focus()
      return
    }
    const next = event.shiftKey
      ? (current - 1 + items.length) % items.length
      : (current + 1) % items.length
    items[next].focus()
  }
}

function registerSheet(entry: SheetEntry) {
  openSheets.push(entry)
  if (openSheets.length === 1) window.addEventListener('keydown', onSheetKeyDown, true)
}

function unregisterSheet(entry: SheetEntry) {
  const index = openSheets.indexOf(entry)
  if (index >= 0) openSheets.splice(index, 1)
  if (!openSheets.length) window.removeEventListener('keydown', onSheetKeyDown, true)
}

export function Sheet({
  title,
  subtitle,
  close,
  children,
  footer,
  wide = false,
  className = '',
  dismissable = true,
}: {
  title: string
  subtitle?: ReactNode
  close: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  className?: string
  dismissable?: boolean
}) {
  const node = useRef<HTMLDivElement>(null)
  const closeRef = useRef(close)
  closeRef.current = close
  const dismissableRef = useRef(dismissable)
  dismissableRef.current = dismissable
  const entryRef = useRef<SheetEntry | null>(null)
  if (!entryRef.current) {
    entryRef.current = {
      node: () => node.current,
      close: () => closeRef.current(),
      dismissable: () => dismissableRef.current,
    }
  }
  useEffect(() => {
    const entry = entryRef.current!
    const active = document.activeElement
    const previous =
      active instanceof HTMLElement && active !== document.body
        ? active
        : lastPointerTarget
    registerSheet(entry)
    node.current?.focus()
    return () => {
      unregisterSheet(entry)
      if (
        previous &&
        previous !== document.body &&
        previous.isConnected &&
        document.contains(previous)
      )
        previous.focus()
    }
  }, [])
  return (
    <div
      className="loft-sheet-backdrop"
      onMouseDown={(event) => {
        if (dismissable && event.target === event.currentTarget) close()
      }}
    >
      <div
        ref={node}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={'loft-sheet ' + (wide ? 'loft-sheet-wide ' : '') + className}
      >
        <header className="loft-sheet-head">
          <div className="loft-sheet-title">
            <h3>{title}</h3>
            {subtitle && <div className="loft-sheet-sub">{subtitle}</div>}
          </div>
          {dismissable && (
            <button
              type="button"
              className="loft-icon-btn"
              aria-label="关闭对话框"
              title="关闭 Esc"
              onClick={close}
            >
              <X size={18} />
            </button>
          )}
        </header>
        <div className="loft-sheet-body">{children}</div>
        {footer && <footer className="loft-sheet-foot">{footer}</footer>}
      </div>
    </div>
  )
}

export function formatTime(value: string) {
  if (!value) return '尚未保存'
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return value
  return time.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatPrice(value: number) {
  if (!Number.isFinite(value)) return '—'
  return '¥' + value.toFixed(4)
}
