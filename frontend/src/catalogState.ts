import { useEffect, useRef, useState } from 'react'
import { StudioError } from './api'
import { nextId, inProgress, type DeskWindow } from './desk'
import { uncertain } from './delivery'
import { errMsg } from './studio'
import {
  actionRequest,
  catalogApi,
  changePick,
  same,
  type Action,
  type Cart,
  type Reference,
  type Shot,
  type Receipt,
} from './catalog'

type Resource<T> = { key: string; value?: T; error?: string }
export function useCatalogRead<T>(key: string, fetcher: () => Promise<T>, delay = 0) {
  const [data, set] = useState<Resource<T>>()
  const [attempt, retry] = useState(0)
  const full = key + '@' + attempt
  useEffect(() => {
    if (!key) return
    let live = true
    const read = () =>
      Promise.resolve()
        .then(fetcher)
        .then(
          (value) => {
            if (live) set({ key: full, value })
          },
          (e) => {
            if (live) set({ key: full, error: errMsg(e) })
          },
        )
    const timer = window.setTimeout(read, delay)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [full])
  return {
    data: data?.key === full ? data.value : undefined,
    issue: data?.key === full ? data.error : undefined,
    retry: () => retry((n) => n + 1),
  }
}

const pendingKey = 'mira.catalog.pending.1'
function readPending() {
  try {
    return actionRequest.parse(JSON.parse(sessionStorage.getItem(pendingKey) || 'null'))
  } catch {
    return undefined
  }
}
function keep(action?: Action) {
  try {
    if (action) sessionStorage.setItem(pendingKey, JSON.stringify(action))
    else sessionStorage.removeItem(pendingKey)
  } catch {
    /* local DB is authoritative */
  }
}

export function useCatalogCart(open: (win: DeskWindow) => void) {
  const [cart, setCart] = useState<Cart>()
  const [pending, setPending] = useState(readPending)
  const [failedEdit, retain] = useState<{ revision: number; items: Reference[] }>()
  const [busy, lock] = useState('')
  const [issue, fail] = useState('')
  const [offline, disconnected] = useState(false)
  const [conflict, stale] = useState(false)
  const [exampleID, example] = useState('')
  const live = useRef(false)
  const mutex = useRef(false)
  const reading = useRef(0)
  const lines = cart?.lines ?? []
  const missing = lines.filter((x) => !x.valid).length
  const selected = (s: Shot) => lines.some((row) => row.valid && same(row.ref, s.ref))
  const blocked = !!busy || !cart || !!pending || offline || conflict || !!failedEdit
  async function load() {
    if (mutex.current) return
    const ticket = ++reading.current
    try {
      const saved = await catalogApi.cart()
      if (live.current && ticket === reading.current) {
        setCart(saved)
        stale(false)
        disconnected(false)
        fail('')
        retain(undefined)
      }
    } catch (e) {
      if (live.current && ticket === reading.current) {
        disconnected(true)
        fail(errMsg(e))
      }
    }
  }
  useEffect(() => {
    live.current = true
    void load()
    return () => {
      live.current = false
      reading.current++
    }
  }, [])
  async function run(label: string, task: () => Promise<void>) {
    if (mutex.current) return
    mutex.current = true
    reading.current++
    lock(label)
    fail('')
    try {
      await task()
    } catch (e) {
      if (!live.current) return
      if (
        e instanceof StudioError &&
        ['CART_CHANGED', 'CATALOG_STALE', 'REVISION_CONFLICT'].includes(e.code)
      )
        stale(true)
      fail(errMsg(e))
    } finally {
      mutex.current = false
      if (live.current) lock('')
    }
  }
  async function update(revision: number, items: Reference[]) {
    if (!cart) return
    if (items.length > cart.limit) {
      fail('本次最多可选 ' + cart.limit + ' 张，请减少数量')
      return
    }
    await run('正在保存选择', async () => {
      try {
        const saved = await catalogApi.save(revision, items)
        if (live.current) {
          setCart(saved)
          retain(undefined)
        }
      } catch (e) {
        if (uncertain(e)) {
          // A lost PUT may already have committed. Compare the entire ordered selection first.
          let fresh: Cart | undefined
          try {
            fresh = await catalogApi.cart()
          } catch {
            /* explicit retry keeps the same revision */
          }
          if (
            fresh &&
            fresh.lines.length === items.length &&
            fresh.lines.every((x, i) => same(x.ref, items[i]))
          ) {
            if (live.current) {
              setCart(fresh)
              retain(undefined)
            }
            return
          }
          if (live.current) retain({ revision, items })
        }
        throw e
      }
    })
  }
  function change(shots: Shot[], include: boolean) {
    if (!cart || blocked) return
    void update(
      cart.revision,
      changePick(
        lines.map((r) => r.ref),
        shots,
        include,
      ),
    )
  }
  function resume(r: Receipt) {
    if (!live.current) return
    keep()
    setPending(undefined)
    if (r.action === 'campaign') open({ view: 'campaign', catalogJobId: r.id, fromCatalog: true })
    else open({ view: 'delivery', selectionId: r.id, sourceRevision: 1, fromCatalog: true })
  }
  async function submit(action: Action['action'], previous?: Action, resumeMissing = false) {
    if (!previous && (blocked || missing || !lines.length || !cart)) return
    const req: Action = previous ?? { request_id: nextId(), action, revision: cart!.revision }
    await run(action === 'campaign' ? '正在准备改图副本' : '正在核对通过稿', async () => {
      setPending(req)
      keep(req)
      try {
        // Only an explicit continuation may resubmit, and only after a missing receipt.
        const result = previous
          ? await catalogApi.receipt(req.request_id).catch((e: unknown) => {
              if (
                resumeMissing &&
                e instanceof StudioError &&
                ['ACTION_MISSING', 'ACTION_PENDING'].includes(e.code)
              )
                return catalogApi.start(req)
              throw e
            })
          : await catalogApi.start(req)
        if (result.action !== req.action) throw Error('返回的操作不一致，请重新读取')
        resume(result)
      } catch (e) {
        if (
          !uncertain(e) &&
          e instanceof StudioError &&
          !['ACTION_MISSING', 'ACTION_PENDING'].includes(e.code)
        ) {
          keep()
          if (live.current) setPending(undefined)
        }
        throw e
      }
    })
  }
  function continueAction() {
    if (pending) return submit(pending.action, pending, true)
  }
  function discard() {
    if (!mutex.current) {
      keep()
      setPending(undefined)
      retain(undefined)
      fail('')
    }
  }
  async function demo() {
    await run('正在准备示例选稿', async () => {
      const { campaignApi } = await import('./campaign')
      const id = exampleID || nextId()
      example(id)
      try {
        let job = exampleID
          ? await campaignApi.job(id)
          : await campaignApi.create(id, { source: 'example', name: '香氛系列 · 商品选稿' })
        for (let tries = 0; inProgress(job.status); tries++) {
          if (tries >= 40) throw Error('示例仍在准备，请稍后继续查看')
          await new Promise((done) => window.setTimeout(done, Math.min(220 + tries * 80, 1200)))
          if (!live.current) return
          job = await campaignApi.job(id)
        }
        if (job.status !== 'succeeded') {
          example('')
          throw Error(job.error || '创建示例失败')
        }
        const batch = await campaignApi.get(job.campaign_id)
        if (live.current)
          open({ view: 'selection', selectionId: batch.selection_id, fromCatalog: true })
      } catch (e) {
        if (e instanceof StudioError && e.status === 404) example('')
        throw e
      }
    })
  }
  return {
    cart,
    lines,
    missing,
    blocked,
    selected,
    change,
    load,
    busy,
    issue,
    conflict,
    offline,
    discard,
    pending,
    failedEdit,
    exampleID,
    clear: (onlyStale: boolean) => {
      if (cart && !blocked)
        void update(cart.revision, onlyStale ? lines.filter((r) => r.valid).map((r) => r.ref) : [])
    },
    retryEdit: () => failedEdit && void update(failedEdit.revision, failedEdit.items),
    checkAction: () => pending && void submit(pending.action, pending),
    continueAction,
    submit,
    demo,
  }
}
export type Picks = ReturnType<typeof useCatalogCart>
