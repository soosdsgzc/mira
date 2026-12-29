import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, LoaderCircle, Pipette, X } from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { ApiImage } from './TemplateMedia'
import { languages, locales, type Locale, type Rect } from './campaign'
import { bounded, clamp } from './campaignDraft'

export function Popup({
  title,
  children,
  close,
  wide = false,
  footer,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
  footer?: ReactNode
}) {
  return (
    <DeskDialog title={title} close={close} small className={'cp-popup' + (wide ? ' cp-wide' : '')}>
      <header>
        <h3>{title}</h3>
        <button className="cp-plain" aria-label={'关闭' + title} onClick={close}>
          <X size={18} />
        </button>
      </header>
      <section>{children}</section>
      {footer && <footer>{footer}</footer>}
    </DeskDialog>
  )
}

export function Busy({ children }: { children: ReactNode }) {
  return (
    <div className="cp-busy" role="status">
      <LoaderCircle size={17} className="spin" />
      {children}
    </div>
  )
}
export function Message({
  children,
  close,
  ok = false,
}: {
  children: ReactNode
  close?: () => void
  ok?: boolean
}) {
  return (
    <div className={'cp-message' + (ok ? ' cp-ok' : '')} role={ok ? 'status' : 'alert'}>
      {ok && <Check size={15} />}
      <span>{children}</span>
      {close && (
        <button onClick={close} aria-label="关闭消息">
          <X size={15} />
        </button>
      )}
    </div>
  )
}

// Delay heavy local image requests for off-screen thumbnails in a 360-frame campaign.
export function Thumb({ url, alt, contain = true }: { url: string; alt: string; contain?: boolean }) {
  const root = useRef<HTMLSpanElement>(null)
  const [visible, show] = useState(() => !('IntersectionObserver' in window))
  useEffect(() => {
    if (visible) return
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) show(true)
      },
      { rootMargin: '190px' },
    )
    if (root.current) watcher.observe(root.current)
    return () => watcher.disconnect()
  }, [visible])
  return (
    <span className="cp-thumb" ref={root}>
      {visible && <ApiImage url={url} alt={alt} contain={contain} />}
    </span>
  )
}

export function LanguageSelect({
  value,
  set,
  title = '目标语言',
  disabled = false,
}: {
  value: Locale
  set: (lang: Locale) => void
  title?: string
  disabled?: boolean
}) {
  return (
    <label className="cp-language">
      <span>{title}</span>
      <span>
        <select
          aria-label={title}
          value={value}
          disabled={disabled}
          onChange={(e) => set(e.target.value as Locale)}
        >
          {locales.map((k) => (
            <option key={k} value={k}>
              {languages[k]}
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </span>
    </label>
  )
}

export function RangeField({
  label,
  min = 0,
  max = 100,
  value,
  set,
  suffix = '%',
  step = 1,
}: {
  label: string
  min?: number
  max?: number
  value: number
  set: (n: number) => void
  suffix?: string
  step?: number
}) {
  return (
    <label className="cp-range">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        style={{
          background: `linear-gradient(to right,#367cf4 ${(100 * (value - min)) / (max - min)}%,#e1e9f3 0%)`,
        }}
        onChange={(e) => set(Number(e.target.value))}
      />
      <output>
        {value}
        {suffix}
      </output>
    </label>
  )
}

export function ColorField({
  label,
  color,
  set,
  sample,
  picking = false,
}: {
  label: string
  color: string
  set: (color: string) => void
  sample?: () => void
  picking?: boolean
}) {
  const [pending, edit] = useState<string>()
  return (
    <div className="cp-color">
      <span>{label}</span>
      <div>
        <label style={{ backgroundColor: color || '#efefef' }} className="cp-chip">
          <input
            type="color"
            aria-label={'选择' + label + (label.endsWith('色') ? '' : '颜色')}
            value={color || '#000000'}
            onChange={(e) => {
              set(e.target.value)
              edit(undefined)
            }}
          />
        </label>
        <input
          spellCheck={false}
          maxLength={7}
          aria-label={label + ' · HEX'}
          value={pending ?? color.toUpperCase()}
          placeholder="输入色值"
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const next = e.target.value
            edit(next)
            if (/^#?[0-9a-f]{6}$/i.test(next)) set('#' + next.replace('#', ''))
          }}
          onBlur={() => edit(undefined)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
        {sample && (
          <button
            type="button"
            className="cp-plain"
            aria-label={'吸取' + label}
            title={'从原图吸取' + label}
            aria-pressed={picking}
            onClick={sample}
          >
            <Pipette size={15} />
          </button>
        )}
      </div>
    </div>
  )
}

export function RectField({
  value,
  set,
  label = '位置与大小',
}: {
  value: Rect
  set: (b: Rect) => void
  label?: string
}) {
  return (
    <details className="cp-details">
      <summary>
        {label}（%）
        <ChevronDown size={14} />
      </summary>
      <div className="cp-coords">
        {(['x', 'y', 'w', 'h'] as const).map((key, i) => {
          const prefix = ['左', '上', '宽', '高'][i]
          const max =
            key === 'x' ? 1 - value.w : key === 'y' ? 1 - value.h : key === 'w' ? 1 - value.x : 1 - value.y
          return (
            <label key={key}>
              <span>{prefix}</span>
              <input
                type="number"
                min={i < 2 ? 0 : 0.3}
                aria-label={label + prefix}
                max={+(max * 100).toFixed(1)}
                step={0.1}
                value={+(value[key] * 100).toFixed(1)}
                onChange={(e) =>
                  set(
                    bounded({
                      ...value,
                      [key]: clamp(Number(e.target.value) / 100, i < 2 ? 0 : 0.003, max),
                    }),
                  )
                }
              />
            </label>
          )
        })}
      </div>
    </details>
  )
}

export function Segments<T extends string>({
  items,
  value,
  set,
  label,
}: {
  items: readonly (readonly [T, ReactNode])[]
  value: T
  set: (key: T) => void
  label: string
}) {
  return (
    <div role="group" className="cp-segments" aria-label={label}>
      {items.map(([key, content]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => set(key)}>
          {content}
        </button>
      ))}
    </div>
  )
}
