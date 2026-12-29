import { useEffect, useRef, useState } from 'react'
import { StudioError } from './api'
import { nextId } from './desk'
import { uncertain } from './delivery'
import { catalogApi, same } from './catalog'
import { errMsg } from './studio'
import { useCatalogRead } from './catalogState'
import {
  finalApi,
  fromChoice,
  handoff,
  matches,
  moveLine,
  placeLine,
  shotKey,
  type FinalChoice,
  type FinalDetail,
  type FinalLine,
  type FinalStart,
  type FinalSummary,
} from './finals'

type Snapshot = { rows: FinalLine[]; focused?: FinalLine }
type Edits = Snapshot & { previous: Snapshot[]; future: Snapshot[] }
type Version = { base: FinalDetail; edits: Edits }
function initial(base: FinalDetail): Edits {
  const issue = base.lines.find((l) => l.issue)
  const first = base.choices.find((c) => c.available) ?? base.choices[0]
  const focused = issue || base.lines[0] || (first ? fromChoice(first) : undefined)
  return { rows: base.lines, focused, previous: [], future: [] }
}
const pendingHandoffSlot = 'mira.finals.handoff.1'
function readStart() {
  try {
    return handoff.parse(JSON.parse(sessionStorage.getItem(pendingHandoffSlot) || 'null'))
  } catch {
    return undefined
  }
}
function remember(request?: FinalStart) {
  try {
    if (request) sessionStorage.setItem(pendingHandoffSlot, JSON.stringify(request))
    else sessionStorage.removeItem(pendingHandoffSlot)
  } catch {
    /* The backend's immutable selection still exists. */
  }
}
const unavailable = new Set([
  'PRICES_CHANGED',
  'FINAL_CHANGED',
  'FINAL_FILE',
  'FINAL_STALE',
  'CATALOG_STALE',
  'FINAL_MISSING',
])

export function useFinalEditor(
  unit: string,
  changed: (item: FinalSummary) => void,
  open: (id: string, first: string) => void,
) {
  const source = useCatalogRead(unit, () => finalApi.detail(unit))
  const [local, update] = useState<Version>()
  const current = local?.base.item.id === unit ? local : undefined
  const data = current?.base || source.data
  const { rows, focused, previous, future } =
    current?.edits ??
    (data ? initial(data) : { rows: [], focused: undefined, previous: [], future: [] })
  const [busy, lock] = useState('')
  const [issue, fail] = useState('')
  const [conflict, block] = useState(false)
  const [pending, setPending] = useState(readStart)
  const [notice, tell] = useState('')
  const writer = useRef(false)
  const live = useRef(true)
  const dirty = !!data && !matches(data.lines, rows)
  const invalid = rows.filter((l) => l.issue).length
  const index = focused ? rows.findIndex((l) => shotKey(l.shot) === shotKey(focused.shot)) : -1
  const snapshot = { rows, focused }
  const item = data?.item
  const canSave = !!(
    data &&
    !busy &&
    !invalid &&
    rows.length &&
    (dirty || item?.state === 'review') &&
    !conflict
  )
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (!dirty && !busy) return
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty, busy])
  // Another window can update approvals, targets or a saved lineup while this
  // tab is hidden. Recheck without overwriting an in-progress arrangement.
  useEffect(() => {
    if (!data || busy || conflict) return
    let disposed = false
    let request = 0
    async function onVisible() {
      if (document.visibilityState !== 'visible' || !data || writer.current) return
      const ticket = ++request
      const outdated = () => disposed || request !== ticket || writer.current
      try {
        const fresh = await finalApi.detail(data.item.id, data.offset)
        if (outdated()) return
        const filesChanged =
          fresh.choices.length !== data.choices.length ||
          fresh.choices.some(
            (c, i) =>
              c.available !== data.choices[i].available ||
              !same(c.shot.ref, data.choices[i].shot.ref),
          )
        if (
          filesChanged ||
          fresh.item.revision !== data.item.revision ||
          fresh.item.target !== data.item.target ||
          fresh.item.approved !== data.item.approved ||
          !matches(data.lines, fresh.lines)
        ) {
          block(true)
          fail('商品资料已变动，当前顺序已保留。请刷新核对后再操作。')
        }
      } catch (error) {
        if (outdated()) return
        if (error instanceof StudioError && unavailable.has(error.code)) block(true)
        fail(errMsg(error))
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [data, busy, conflict])
  function reset() {
    update(undefined)
    fail('')
    block(false)
    tell('')
  }
  function refresh() {
    reset()
    source.retry()
  }
  function focus(line: FinalLine) {
    if (!data || writer.current) return
    const existing = rows.find((l) => shotKey(l.shot) === shotKey(line.shot))
    update({ base: data, edits: { rows, previous, future, focused: existing || line } })
  }
  function edit(next: FinalLine[], at: number) {
    if (!data || writer.current || matches(rows, next)) return
    update({
      base: data,
      edits: {
        rows: next,
        focused: next[at] ?? focused,
        previous: [...previous.slice(-39), snapshot],
        future: [],
      },
    })
    tell('')
    if (!conflict) fail('')
  }
  function step(redo = false) {
    const next = redo ? future[0] : previous.at(-1)
    if (!data || writer.current || !next) return
    update({
      base: data,
      edits: {
        ...next,
        previous: redo ? [...previous, snapshot] : previous.slice(0, -1),
        future: redo ? future.slice(1) : [snapshot, ...future],
      },
    })
    tell('')
  }
  function move(from: number, to: number) {
    edit(moveLine(rows, from, to), to)
  }
  function place(c: FinalChoice, main = false) {
    if (!data) return
    const next = placeLine(rows, c, main, data.limit)
    edit(
      next,
      next.findIndex((row) => shotKey(row.shot) === shotKey(c.shot)),
    )
  }
  function remove(i: number) {
    const next = rows.filter((_, j) => i !== j)
    edit(next, Math.min(i, next.length - 1))
  }
  async function run(message: string, handler: () => Promise<void>) {
    if (writer.current) return
    writer.current = true
    lock(message)
    fail('')
    tell('')
    try {
      await handler()
    } catch (e) {
      if (!live.current) return
      if (e instanceof StudioError && unavailable.has(e.code)) block(true)
      fail(errMsg(e))
    } finally {
      writer.current = false
      if (live.current) lock('')
    }
  }
  function save(clear = false) {
    if (!data || (!clear && !canSave) || (clear && !data.item.count)) return
    return run(clear ? '正在解除定稿' : '正在核对图片', async () => {
      const result = await finalApi.save(data.item, rows, clear)
      if (!live.current) return
      update({ base: result, edits: initial(result) })
      changed(result.item)
      block(false)
      tell(clear ? '已解除定稿，原稿和交付包保留' : '定稿已保存')
    })
  }
  function gallery(offset: number) {
    if (!data) return
    return run('正在读取通过稿', async () => {
      const next = await finalApi.detail(data.item.id, offset)
      if (!live.current) return
      if (
        next.item.revision !== data.item.revision ||
        next.item.target !== data.item.target ||
        next.item.approved !== data.item.approved ||
        !matches(data.lines, next.lines)
      )
        throw new StudioError('FINAL_CHANGED', '通过稿、定稿或目标价已变动，请刷新后核对')
      update({ base: next, edits: { rows, focused, previous, future } })
    })
  }
  function deliver(list: FinalSummary[], resume = false) {
    if (
      dirty ||
      (!resume && (pending || !list.length || list.some((s) => s.state !== 'ready') || conflict))
    )
      return
    const request = resume
      ? pending
      : { request_id: nextId(), plans: list.map(({ id, revision }) => ({ id, revision })) }
    if (!request) return
    return run('正在核对定稿', async () => {
      remember(request)
      setPending(request)
      try {
        const rec = resume
          ? await catalogApi.receipt(request.request_id).catch((e: unknown) => {
              if (e instanceof StudioError && ['ACTION_MISSING', 'ACTION_PENDING'].includes(e.code))
                return finalApi.start(request)
              throw e
            })
          : await finalApi.start(request)
        if (rec.action !== 'delivery') throw Error('交付清单不符，请重新核对')
        if (!live.current) return
        remember()
        setPending(undefined)
        open(rec.id, request.plans[0].id)
      } catch (e) {
        if (!uncertain(e) && live.current) {
          remember()
          setPending(undefined)
        }
        throw e
      }
    })
  }
  return {
    data,
    item,
    rows,
    focused,
    index,
    dirty,
    invalid,
    conflict,
    canSave,
    busy,
    issue,
    loadError: source.issue,
    notice,
    pending,
    undo: !!previous.length,
    redo: !!future.length,
    focus,
    reset,
    refresh,
    step,
    move,
    place,
    remove,
    save,
    gallery,
    deliver,
    dismiss: () => fail(''),
    abandon: () => {
      remember()
      setPending(undefined)
      fail('')
    },
  }
}
export type FinalEditor = ReturnType<typeof useFinalEditor>
