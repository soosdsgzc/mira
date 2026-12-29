import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, LoaderCircle, X } from 'lucide-react'
import { BrandName } from './StudioMark'
import { errMsg } from './studio'
import { types } from './desk'

export function useAction() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    [notice, tell] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => tell(''), 4000)
    return () => clearTimeout(timer)
  }, [notice])
  async function act(fn: () => Promise<unknown> | void) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    fail('')
    tell('')
    try {
      await fn()
    } catch (e) {
      fail(errMsg(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, act, error, fail, notice, tell }
}

export function BlobImage({
  blob,
  alt = '',
  className,
}: {
  blob: Blob
  alt?: string
  className?: string
}) {
  const [img, set] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    const url = URL.createObjectURL(blob)
    set({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return img?.blob === blob ? (
    <img draggable={false} className={className} src={img.url} alt={alt} />
  ) : null
}

export function DeskDialog({
  title,
  children,
  close,
  small = false,
  className = '',
  add,
}: {
  title: string
  children: ReactNode
  close: () => void
  small?: boolean
  className?: string
  add?: (files: File[]) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [over, drag] = useState(false)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      className={'mdesk ' + (small ? 'md-small ' : '') + className}
      ref={dialog}
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onDragEnter={(e) => {
        e.stopPropagation()
        if (add && e.dataTransfer.types.includes('Files')) drag(true)
      }}
      onDragLeave={(e) => {
        e.stopPropagation()
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
          drag(false)
      }}
      onDragEnd={(e) => {
        e.stopPropagation()
        drag(false)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        const handled = e.defaultPrevented
        e.preventDefault()
        e.stopPropagation()
        drag(false)
        if (!handled && e.dataTransfer.files.length) add?.(Array.from(e.dataTransfer.files))
      }}
      onPaste={(e) => {
        e.stopPropagation()
        if (add && e.clipboardData.files.length) {
          e.preventDefault()
          add(Array.from(e.clipboardData.files))
        }
      }}
    >
      {children}
      {over && <div className="md-drop">松开添加图片</div>}
    </dialog>
  )
}

export function DeskHeader({
  title,
  close,
  children,
  disabled = false,
}: {
  title: string
  close: () => void
  children?: ReactNode
  disabled?: boolean
}) {
  return (
    <header className="md-header">
      <button
        type="button"
        className="md-icon"
        onClick={close}
        disabled={disabled}
        aria-label={'关闭' + title}
        title="返回"
      >
        <ArrowLeft size={19} />
      </button>
      <span className="md-wordmark">
        <BrandName />
      </span>
      <i />
      <h2>{title}</h2>
      <div className="grow" />
      {children}
    </header>
  )
}

export function ChooseButton({
  label,
  children,
  select,
  multiple,
  disabled,
  className = 'md-secondary',
}: {
  label: string
  children: ReactNode
  select: (files: File[]) => void
  multiple?: boolean
  disabled?: boolean
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        hidden
        type="file"
        aria-label={label}
        ref={input}
        multiple={multiple}
        accept={types}
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          e.target.value = ''
          if (files.length) select(files)
        }}
      />
      <button
        type="button"
        disabled={disabled}
        className={className}
        onClick={() => input.current?.click()}
      >
        {children}
      </button>
    </>
  )
}
export function Feedback({ state }: { state: ReturnType<typeof useAction> }) {
  const { notice, error, busy, tell, fail } = state
  return error || notice ? (
    <div className={'md-feedback' + (error ? ' bad' : '')} role={error ? 'alert' : 'status'}>
      {error || notice}
      <button
        aria-label="关闭提示"
        onClick={() => {
          tell('')
          fail('')
        }}
      >
        <X size={15} />
      </button>
    </div>
  ) : busy ? (
    <span role="status" className="md-wait">
      <LoaderCircle className="spin" size={16} />
      处理中
    </span>
  ) : null
}
