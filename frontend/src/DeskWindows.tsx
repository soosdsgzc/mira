import { lazy, Suspense, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { Studio } from './studio'
import { returnWindow, withCatalogOrigin, type DeskWindow, type Seed } from './desk'
import { DeskDialog } from './DeskUI'
import './desk.css'
const DetailEditor = lazy(() => import('./DetailEditor'))
const ListingEditor = lazy(() => import('./ListingEditor'))
const Toolbox = lazy(() => import('./Toolbox'))
const ProductCard = lazy(() => import('./ProductCard'))
const RepairEntry = lazy(() => import('./RepairEntry'))
const TemplatesWorkspace = lazy(() => import('./TemplatesWorkspace'))
const EventWorkspace = lazy(() => import('./event/Workspace'))
const LaunchWorkspace = lazy(() => import('./launch/Workspace'))
const FinalWorkspace = lazy(() => import('./FinalWorkspace'))
const PricingWorkspace = lazy(() => import('./PricingWorkspace'))
const CatalogWorkspace = lazy(() => import('./CatalogWorkspace'))
const DeliveryWorkspace = lazy(() => import('./DeliveryWorkspace'))
const CampaignWorkspace = lazy(() => import('./CampaignWorkspace'))
const SelectionWorkspace = lazy(() => import('./SelectionWorkspace'))
const LoftApp = lazy(() => import('./loft/LoftApp'))
let lastPointerTrigger: HTMLElement | null = null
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
      if (target) lastPointerTrigger = target
    },
    true,
  )
}

function LoftHost({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    const active =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    const opener = active ?? lastPointerTrigger
    lastPointerTrigger = null
    el.showModal()
    if (!el.contains(document.activeElement)) el.focus()
    const focusFirst = () => {
      if (document.activeElement !== el) return
      const target = Array.from(
        el.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).find((node) => node.tabIndex >= 0 && !node.closest('[hidden], [inert]'))
      target?.focus()
    }
    const observer = new MutationObserver(focusFirst)
    observer.observe(el, { childList: true, subtree: true })
    focusFirst()
    return () => {
      observer.disconnect()
      if (el.open) el.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className="loft-host"
      aria-label="实景摄影棚"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        maxWidth: 'none',
        maxHeight: 'none',
        margin: 0,
        padding: 0,
        border: 0,
        background: 'transparent',
        overflow: 'hidden',
      }}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {children}
    </dialog>
  )
}
export type DeskProps = {
  s: Studio
  win: DeskWindow
  close: () => void
  canvas: (seed: Seed) => Promise<void>
}

export default function DeskWindows({ s, win }: { s: Studio; win: DeskWindow }) {
  const close = () => s.showWork(returnWindow(win))
  // Children such as pricing/delivery return to launch through s.showWork.
  // Only a launch opened out of the real catalog gets that origin attached.
  const childStudio = useMemo(() => {
    if (!win.fromCatalog) return s
    return {
      ...s,
      showWork: (next?: DeskWindow) =>
        s.showWork(next && next.view === 'launch' ? withCatalogOrigin(next, win) : next),
    }
  }, [s, win])
  const canvas = async ({ files: [file], ratio, prompt, profile }: Seed) => {
    if (!file || prompt.length > 2000) throw Error('请先选图，并将描述精简到 2000 字内')
    await s.create(
      profile?.name || file.name.replace(/\.[^.]*$/, '').slice(0, 180) || '新项目',
      undefined,
      file,
      { ratio, prompt },
    )
    close()
  }
  if (win.view === 'loft')
    return (
      <LoftHost>
        <Suspense
          fallback={
            <div className="loft-root loft-gate" role="status" aria-live="polite">
              <div className="loft-gate-card">
                <p>正在打开实景摄影棚…</p>
              </div>
            </div>
          }
        >
          <LoftApp s={childStudio} win={win} close={close} />
        </Suspense>
      </LoftHost>
    )
  const Child =
    win.view === 'event' ? EventWorkspace : win.view === 'launch'
      ? LaunchWorkspace
      : win.view === 'detail'
      ? DetailEditor
      : win.view === 'tools'
        ? Toolbox
        : win.view === 'copy'
          ? ListingEditor
          : win.view === 'repair'
            ? RepairEntry
            : win.view === 'templates'
              ? TemplatesWorkspace
              : win.view === 'selection'
                ? SelectionWorkspace
                : win.view === 'campaign'
                  ? CampaignWorkspace
                  : win.view === 'delivery'
                    ? DeliveryWorkspace
                    : win.view === 'catalog'
                      ? CatalogWorkspace
                      : win.view === 'pricing'
                        ? PricingWorkspace
                        : win.view === 'finals'
                          ? FinalWorkspace
                          : ProductCard
  return (
    <Suspense
      fallback={
        <DeskDialog title="正在载入" close={close}>
          <p role="status">正在打开工作区…</p>
        </DeskDialog>
      }
    >
      <Child {...{ s: childStudio, win, canvas, close }} />
    </Suspense>
  )
}
