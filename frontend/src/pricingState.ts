import { useEffect, useRef, useState } from 'react'
import { StudioError } from './api'
import { catalogApi, changePick, same, type Shot, type Reference, type Receipt } from './catalog'
import { uncertain } from './delivery'
import { nextId } from './desk'
import { errMsg } from './studio'
import { pricingApi, copySchema, type PricePicks, type PriceWrite, type PriceCopy } from './pricing'

const storageKey = 'mira.pricing.copy.1'
function loadCopy() {
  try {
    return copySchema.parse(JSON.parse(sessionStorage.getItem(storageKey) || 'null'))
  } catch {
    return undefined
  }
}
function keepCopy(req?: PriceCopy) {
  try {
    if (req) sessionStorage.setItem(storageKey, JSON.stringify(req))
    else sessionStorage.removeItem(storageKey)
  } catch {
    /* Confirmed copies and picks also live in the local workspace. */
  }
}

export function usePricePicks(open: (r: Receipt) => void) {
  const [data, show] = useState<PricePicks>()
  const [busy, lock] = useState('')
  const [issue, fail] = useState('')
  const [blocked, stale] = useState(false)
  const [failed, retain] = useState<PriceWrite>()
  const [pending, mark] = useState(loadCopy)
  const mutex = useRef(false)
  const ticket = useRef(0)
  const live = useRef(false)
  const lines = data?.lines ?? []
  const missing = lines.filter((l) => !l.valid).length
  const selected = (s: Shot) => lines.some((l) => l.valid && same(l.ref, s.ref))
  const disabled = !!busy || blocked || !data || !!pending || !!failed

  async function reload() {
    if (mutex.current) return
    const k = ++ticket.current
    fail('')
    stale(true)
    try {
      const result = await pricingApi.picks()
      if (k === ticket.current) {
        show(result)
        retain(undefined)
        stale(false)
      }
    } catch (e) {
      if (k === ticket.current) fail(errMsg(e))
    }
  }
  useEffect(() => {
    live.current = true
    void reload()
    return () => {
      live.current = false
      ticket.current++
    }
  }, [])

  async function run(label: string, fn: () => Promise<void>) {
    if (mutex.current) return
    mutex.current = true
    ticket.current++
    lock(label)
    fail('')
    try {
      await fn()
    } catch (e) {
      if (live.current) {
        fail(errMsg(e))
        if (
          e instanceof StudioError &&
          [
            'PICKS_CHANGED',
            'PRICES_CHANGED',
            'PRICE_PICK_STALE',
            'CATALOG_STALE',
            'PRICE_NOT_EDITABLE',
            'REVISION_CONFLICT',
          ].includes(e.code)
        )
          stale(true)
      }
    } finally {
      mutex.current = false
      if (live.current) lock('')
    }
  }

  function publish(value: PricePicks) {
    if (!live.current) return
    show(value)
    retain(undefined)
  }

  async function save(req: PriceWrite) {
    await run('正在保存选择', async () => {
      try {
        publish(await pricingApi.select(req))
      } catch (e) {
        if (!uncertain(e)) {
          if (live.current) retain(undefined)
          throw e
        }
        // A lost response may already be committed. Never retry against a newer revision.
        const current = await pricingApi.picks().catch(() => undefined)
        if (
          current &&
          current.lines.length === req.items.length &&
          current.lines.every((row, i) => same(row.ref, req.items[i]))
        ) {
          publish(current)
          return
        }
        if (live.current) retain(req)
        throw e
      }
    })
  }
  function replace(items: Reference[]) {
    if (!data || disabled) return
    if (items.length > data.limit) {
      fail('清单最多可选 ' + data.limit + ' 张，请分批改价')
      return
    }
    void save({ revision: data.revision, price_revision: data.price_revision, items })
  }
  function select(shots: Shot[], include: boolean) {
    if (
      include &&
      lines.some((line) => !line.valid && shots.some((shot) => same(shot.ref, line.ref)))
    ) {
      fail('清单里有同一张已失效的稿件，请先在核对改价中移除，再勾选最新价格。')
      return
    }
    replace(
      changePick(
        lines.map((l) => l.ref),
        shots,
        include,
      ),
    )
  }
  function remember(req?: PriceCopy) {
    keepCopy(req)
    if (live.current) mark(req)
  }
  async function submit() {
    if (!pending && (!data || disabled || missing || !lines.length)) return
    const req = pending ?? { request_id: nextId(), proof: data!.proof, confirmed: true as const }
    await run(pending ? '正在找回改价副本' : '正在检查原稿', async () => {
      remember(req)
      try {
        const result = pending
          ? await catalogApi.receipt(req.request_id).catch((e: unknown) => {
              if (
                e instanceof StudioError &&
                ['ACTION_MISSING', 'ACTION_PENDING'].includes(e.code)
              ) {
                if (req.proof !== data?.proof)
                  throw new StudioError('PICKS_CHANGED', '清单已更新，请重新核对', 409)
                return pricingApi.copy(req)
              }
              throw e
            })
          : await pricingApi.copy(req)
        if (result.action !== 'campaign' || !result.campaign_id)
          throw Error('副本记录不完整，请重新读取')
        remember()
        if (live.current) open(result)
      } catch (e) {
        if (!uncertain(e)) remember()
        throw e
      }
    })
  }
  return {
    data,
    lines,
    busy,
    issue,
    failed,
    pending,
    blocked,
    missing,
    disabled,
    selected,
    select,
    replace,
    clear: () => fail(''),
    reload,
    retry: () => {
      if (failed) void save(failed)
    },
    submit,
  }
}
export type PricingList = ReturnType<typeof usePricePicks>
