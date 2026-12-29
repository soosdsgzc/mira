import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DeskProps } from '../DeskWindows'
import { events, load, type Design, type State, type Summary, type Kit, type Option, type Art } from './api'
import { Busy, type Run } from './Parts'
import { Start } from './Setup'
import { Editor } from './Editor'
import css from './studio.css?inline'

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

function focusableIn(root: Element): HTMLElement[] {
  const nodes = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], summary, input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
  )
  return Array.from(nodes).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.hasAttribute('hidden') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      !el.closest('[hidden], [inert], dialog:not([open])') &&
      (el.tagName === 'SUMMARY' || !el.closest('details:not([open])')),
  )
}

function topEventDialog(shadow: ShadowRoot): HTMLDialogElement | null {
  const dialogs = Array.from(shadow.querySelectorAll<HTMLDialogElement>('dialog[open]'))
  return dialogs[dialogs.length - 1] || null
}

function eventScope(shadow: ShadowRoot): HTMLElement | null {
  return topEventDialog(shadow) || shadow.querySelector<HTMLElement>('#app')
}

function focusEventEntry(shadow: ShadowRoot) {
  const dialog = topEventDialog(shadow)
  if (dialog) {
    const items = focusableIn(dialog)
    if (items.length) {
      items[0].focus()
      return
    }
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1')
    dialog.focus()
    return
  }
  const app = shadow.querySelector<HTMLElement>('#app')
  if (app) {
    app.focus()
    return
  }
  focusEventScope(shadow)
}

function focusEventScope(shadow: ShadowRoot, backwards = false) {
  const scope = eventScope(shadow)
  if (!scope) return
  const items = focusableIn(scope)
  if (items.length) {
    const target = backwards ? items[items.length - 1] : items[0]
    target.focus()
    return
  }
  if (!scope.hasAttribute('tabindex')) scope.setAttribute('tabindex', '-1')
  scope.focus()
}

export default function Workspace(props: DeskProps) {
  const [root] = useState(() => document.createElement('div'))
  const [shadow] = useState(() => root.shadowRoot ?? root.attachShadow({ mode: 'open' }))
  useLayoutEffect(() => {
    root.style.cssText =
      'position:fixed;inset:0;z-index:9500;background:#f6f9fd;isolation:isolate'
    root.setAttribute('data-event-workspace', '')
    const active = document.activeElement
    const source =
      active instanceof HTMLElement && active !== document.body ? active : lastPointerTarget
    lastPointerTarget = null
    const states = Array.from(document.body.children)
      .filter(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          el !== root &&
          !['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE'].includes(el.tagName),
      )
      .map((el) => ({
        el,
        inert: el.hasAttribute('inert'),
        ariaHidden: el.getAttribute('aria-hidden'),
      }))
    document.body.append(root)
    for (const state of states) {
      state.el.setAttribute('inert', '')
      state.el.setAttribute('aria-hidden', 'true')
    }

    let fallbackTimer = 0
    const initialFocus = () => {
      if (eventScope(shadow)) focusEventEntry(shadow)
      else fallbackTimer = window.setTimeout(initialFocus, 0)
    }
    initialFocus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Tab') return
      const scope = eventScope(shadow)
      if (!scope) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const items = focusableIn(scope)
      if (!items.length) {
        if (!scope.hasAttribute('tabindex')) scope.setAttribute('tabindex', '-1')
        scope.focus()
        return
      }
      const activeInShadow =
        shadow.activeElement instanceof HTMLElement ? shadow.activeElement : null
      const activeElement =
        activeInShadow ||
        (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      const current = activeElement ? items.indexOf(activeElement) : -1
      if (current === -1) {
        const target = event.shiftKey ? items[items.length - 1] : items[0]
        target.focus()
        return
      }
      const next = event.shiftKey
        ? (current - 1 + items.length) % items.length
        : (current + 1) % items.length
      items[next].focus()
    }
    const containsTarget = (target: Node | null) =>
      !!target && (target === root || root.contains(target) || shadow.contains(target))
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null
      if (containsTarget(target)) {
        const dialog = topEventDialog(shadow)
        const inner = shadow.activeElement
        if (dialog && inner instanceof HTMLElement && !dialog.contains(inner)) {
          focusEventScope(shadow)
        }
        return
      }
      focusEventScope(shadow)
    }
    const observer = new MutationObserver(() => {
      if (!root.isConnected) return
      const scope = eventScope(shadow)
      if (!scope) return
      const inner = shadow.activeElement
      if (inner instanceof HTMLElement && scope.contains(inner)) return
      const active = document.activeElement
      if (
        !active ||
        active === document.body ||
        active === root ||
        !root.contains(active)
      ) {
        focusEventEntry(shadow)
      }
    })
    observer.observe(shadow, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    const shadowTarget: EventTarget = shadow
    const shadowKey = (event: Event) => onKeyDown(event as KeyboardEvent)
    const shadowFocus = (event: Event) => onFocusIn(event as FocusEvent)
    window.addEventListener('keydown', onKeyDown, true)
    shadowTarget.addEventListener('keydown', shadowKey, true)
    document.addEventListener('focusin', onFocusIn, true)
    shadowTarget.addEventListener('focusin', shadowFocus, true)
    return () => {
      window.clearTimeout(fallbackTimer)
      window.removeEventListener('keydown', onKeyDown, true)
      shadowTarget.removeEventListener('keydown', shadowKey, true)
      document.removeEventListener('focusin', onFocusIn, true)
      shadowTarget.removeEventListener('focusin', shadowFocus, true)
      observer.disconnect()
      for (const state of states) {
        if (state.inert) state.el.setAttribute('inert', '')
        else state.el.removeAttribute('inert')
        if (state.ariaHidden === null) state.el.removeAttribute('aria-hidden')
        else state.el.setAttribute('aria-hidden', state.ariaHidden)
      }
      root.remove()
      if (source && source.isConnected && document.contains(source)) source.focus()
    }
  }, [root, shadow])
  return createPortal(
    <>
      <style>{css}</style>
      <Room {...props} />
    </>,
    shadow,
  )
}
function Room({ win, close }: DeskProps) {
  const [s, save] = useState<State>(),
    [art, images] = useState<Art>({}),
    [kits, brands] = useState<Kit[]>([]),
    [options, items] = useState<Option[]>([]),
    [recent, list] = useState<Summary[]>([]),
    [progress, wait] = useState(''),
    [msg, warn] = useState('')
  const mutex = useRef(false)
  const run: Run = async (fn, text = '正在保存') => {
    if (mutex.current) return
    mutex.current = true
    wait(text)
    try {
      await fn()
    } catch (e) {
      warn(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      wait('')
      mutex.current = false
    }
  }
  async function reload() {
    const [all, products, logos] = await Promise.all([events.list(), events.options(), events.kits()])
    list(all)
    items(products)
    brands(logos)
  }
  useEffect(() => {
    void run(reload, '载入本机活动')
  }, [])
  async function open(state: State) {
    const assets = await load(state.design, art)
    images(assets)
    save(state)
  }
  async function create(d: Design) {
    await open(await events.save(d))
  }
  return (
    <div id="app" className="ready" tabIndex={-1} onKeyDown={(e) => e.stopPropagation()}>
      {s ? (
        <Editor
          key={s.id}
          s={s}
          set={save}
          art={art}
          images={images}
          kits={kits}
          options={options}
          run={run}
          reload={reload}
          exit={() => {
            save(undefined)
            images({})
            run(reload, '读取活动')
          }}
          create={create}
        />
      ) : (
        <Start
          win={win}
          close={close}
          run={run}
          recent={recent}
          reload={reload}
          options={options}
          open={open}
          create={create}
        />
      )}
      <Busy
        msg={msg}
        progress={progress}
        clear={() => {
          if (!progress) warn('')
        }}
      />
    </div>
  )
}
