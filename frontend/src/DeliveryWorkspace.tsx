import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, History, PackageOpen, ShieldCheck } from 'lucide-react'
import { DeskDialog, DeskHeader } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import { DeliveryLibrary } from './DeliveryLibrary'
import { DeliverySetup } from './DeliverySetup'
import { DeliveryProof } from './DeliveryProof'
import type { Delivery, Settings, Start } from './delivery'
import './delivery.css'

type Place =
  | { view: 'library'; tab?: 'ready' | 'history'; reuse?: Settings }
  | { view: 'setup'; start: Start }
  | { view: 'proof'; id: string; job?: Delivery; previous?: Start }

function entry(win: DeskProps['win']): Place {
  if (win.deliveryId) return { view: 'proof', id: win.deliveryId }
  if (win.selectionId)
    return {
      view: 'setup',
      start: {
        selection: win.selectionId,
        revision: win.sourceRevision,
        ids: win.candidateIds,
        focus: win.focusId,
      },
    }
  const url = new URL(location.href)
  const job = url.searchParams.get('delivery') ?? ''
  const source = url.searchParams.get('deliverySource') ?? ''
  if (/^[a-f0-9]{32}$/.test(job)) return { view: 'proof', id: job }
  if (/^[a-f0-9]{32}$/.test(source)) return { view: 'setup', start: { selection: source } }
  return { view: 'library', tab: win.records ? 'history' : 'ready' }
}

export default function DeliveryWorkspace({ s, win, close }: DeskProps) {
  const [place, go] = useState<Place>(() => entry(win))
  const [finished, finish] = useState(place.view === 'proof' && place.job?.status === 'succeeded')
  const [busy, lock] = useState(false)
  const [nonce, reload] = useState(0)
  const shell = useRef<HTMLElement>(null)
  const [origin] = useState(() => {
    const id = win.finalUnit || new URL(location.href).searchParams.get('finalUnit') || ''
    return /^[a-f0-9]{32}$/.test(id) ? id : undefined
  })
  function finals() {
    s.showWork({view:'finals', finalUnit:origin, catalogId:win.catalogId})
  }
  const step = place.view === 'library' ? -1 : place.view === 'setup' ? 0 : finished ? 2 : 1
  function navigate(next: Place) {
    if (busy) return
    finish(next.view === 'proof' && next.job?.status === 'succeeded')
    reload((v) => v + 1)
    go(next)
  }
  function catalog(focus?:{delivery_id:string;product:number}) {
    s.showWork({ view: 'catalog', catalogId: win.catalogId, catalogProof:focus })
  }
  function toSelection(id: string, focusId?: string) {
    s.showWork({ view: 'selection', selectionId: id, focusId })
  }
  function settings(start: Start) {
    navigate({ view: 'setup', start })
  }
  function back() {
    if (busy) return
    if ((win.fromFinals || origin) && place.view === 'setup') return finals()
    if (win.fromCatalog && ((place.view === 'setup' && win.selectionId === place.start.selection) ||
        (place.view === 'proof' && win.deliveryId === place.id))) return catalog()
    if (place.view === 'proof') return navigate({ view: 'library', tab: 'history' })
    if (place.view === 'setup') {
      if (win.selectionId === place.start.selection)
        return toSelection(win.selectionId, place.start.focus)
      return navigate({ view: 'library' })
    }
    close()
  }
  useEffect(() => {
    const url = new URL(location.href)
    url.searchParams.delete('delivery')
    url.searchParams.delete('deliverySource')
    url.searchParams.set('home', 'delivery')
    if (origin && place.view !== 'library') url.searchParams.set('finalUnit', origin)
    else url.searchParams.delete('finalUnit')
    if (place.view === 'proof') url.searchParams.set('delivery', place.id)
    if (place.view === 'setup') url.searchParams.set('deliverySource', place.start.selection)
    history.replaceState(history.state, '', url.href)
    if (nonce) shell.current?.focus({ preventScroll: true })
    return () => {
      const here = new URL(location.href)
      if (here.searchParams.get('home') === 'delivery') {
        here.searchParams.set('home', '')
        here.searchParams.delete('delivery')
        here.searchParams.delete('deliverySource')
        here.searchParams.delete('finalUnit')
        history.replaceState(history.state, '', here.href)
      }
    }
  }, [place, nonce, origin])

  return (
    <DeskDialog title="上架交付" close={back} className="dl-dialog">
      <DeskHeader title="上架交付" close={back} disabled={busy}>
        {step >= 0 && (
          <ol className="dl-steps" aria-label="交付步骤">
            {['选规格', '核对成片', '下载'].map((v, i) => (
              <li
                key={v}
                aria-current={i === step ? 'step' : undefined}
                className={i < step ? 'dl-past' : ''}
              >
                <span>{i < step ? <Check size={13} /> : i + 1}</span>
                {v}
                {i < 2 && <ChevronRight size={13} />}
              </li>
            ))}
          </ol>
        )}
        {step < 0 ? (
          <>
          <button className="md-soft dl-launch" aria-label="上新交付与补发" title="下载完整包、补发有变动的文件" disabled={busy}
            onClick={()=>s.showWork({view:'launch',launchPane:'history',fromDelivery:true,catalogId:win.catalogId})}>
            <PackageOpen size={16} /><span>上新交付与补发</span>
          </button>
          <span className="dl-local">
            <ShieldCheck size={16} />
            仅在本机处理
          </span>
          </>
        ) : (
          <button
            className="md-secondary dl-history-button"
            disabled={busy}
            onClick={() => navigate({ view: 'library', tab: 'history' })}
          >
            <History size={16} />
            交付记录
          </button>
        )}
      </DeskHeader>
      <main className="dl-stage" tabIndex={-1} aria-label="交付内容" ref={shell} key={nonce}>
        {place.view === 'library' ? (
          <DeliveryLibrary
            s={s}
            tab={place.tab}
            reuse={place.reuse}
            start={settings}
            selection={toSelection}
            open={(id) => navigate({ view: 'proof', id })}
            lock={lock}
          />
        ) : place.view === 'setup' ? (
          <DeliverySetup
            finals={finals}
            catalog={()=>catalog()}
            start={place.start}
            selection={toSelection}
            lock={lock}
            sources={() => navigate({ view: 'library' })}
            checked={(id, previous, job) => {
              lock(false)
              navigate({ view: 'proof', id, job, previous })
            }}
          />
        ) : (
          <DeliveryProof
            finals={finals}
            catalog={catalog}
            pricing={(sku)=>s.showWork({view:'pricing', priceQuery:sku, deliveryId:place.id, catalogId:win.catalogId})}
            uid={place.id}
            initial={place.job}
            previous={place.previous}
            finish={finish}
            lock={lock}
            open={settings}
            selection={toSelection}
            reuse={(reuse) => navigate({ view: 'library', reuse })}
            history={() => navigate({ view: 'library', tab: 'history' })}
          />
        )}
      </main>
    </DeskDialog>
  )
}
