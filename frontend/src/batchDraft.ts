import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  packRow,
  draftApi,
  inGroups,
  nextId,
  restoreFile,
  type DraftHeader,
  type StoredDraft,
} from './desk'
import type { Entry } from './batch'
import { StudioError } from './api'
export type Change = Omit<StoredDraft, 'rows'> & { rows: Entry[] }
type Head = { id: string; revision: number }
type Phase = 'empty' | 'saving' | 'saved' | 'conflict' | 'failed'
type Saved = Awaited<ReturnType<typeof draftApi.save>>

// A single writer serializes revision changes. An edit during a transfer always
// queues the latest snapshot, never a second PUT for the same revision.
export class DraftWriter {
  private head?: Head
  private last?: StoredDraft
  private pending?: Change
  private writing?: Promise<void>
  private refs = new WeakMap<File, string>()
  private frozen = false
  private timer?: number
  private blocked = false
  private conflict = false
  constructor(
    private status: (phase: Phase, error?: string) => void,
    private saved: (row: DraftHeader) => void,
  ) {}
  get dirty() {
    return !!this.pending
  }
  get current() {
    return this.head
  }
  queue(value: Change) {
    if (!value.rows.length && !this.head) return
    this.head ??= { id: nextId(), revision: 0 }
    this.pending = value
    if (this.frozen || this.blocked) return
    this.status('saving')
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.background(), this.head.revision ? 235 : 0)
  }
  background() {
    if (this.dirty && !this.frozen && !this.blocked) void this.flush().catch(() => {})
  }
  private async drain() {
    while (this.pending && this.head && !this.frozen) {
      const change = this.pending
      const missing = change.rows
        .flatMap((r) => [r, ...(r.views || [])])
        .filter((r) => !this.refs.has(r.file))
      if (missing.length) {
        await inGroups(missing, async ({ file }) => {
          const { key } = await draftApi.source(file)
          this.refs.set(file, key)
        })
        if (this.pending !== change) continue
      }
      const data: StoredDraft = {
        ...change,
        rows: change.rows.map((row) => packRow(row, (file) => this.refs.get(file)!)),
      }
      if (!this.last || JSON.stringify(data) !== JSON.stringify(this.last)) {
        const result = await draftApi.save(this.head.id, this.head.revision, data)
        const { id, revision, updated } = result
        this.head = { id, revision }
        this.last = data
        this.saved({
          id,
          revision,
          updated,
          name: data.name,
          suite: data.story && data.story_active !== false ? 'storyboard' : data.suite,
          count: data.rows.length,
        })
      }
      if (this.pending === change) this.pending = undefined
    }
  }
  async flush(): Promise<Head | undefined> {
    clearTimeout(this.timer)
    if (this.conflict) throw Error('草稿有冲突，请另存副本或打开最新版本')
    if (this.frozen) return this.head
    this.blocked = false
    while (this.pending) {
      if (!this.writing) {
        this.status('saving')
        this.writing = this.drain()
          .catch((e) => {
            this.blocked = true
            this.conflict = e instanceof StudioError && e.code === 'REVISION_CONFLICT'
            this.status(
              this.conflict ? 'conflict' : 'failed',
              e instanceof Error ? e.message : '请重新保存草稿',
            )
            throw e
          })
          .finally(() => {
            this.writing = undefined
          })
      }
      await this.writing
      if (this.frozen) break
    }
    if (this.head && !this.pending) this.status('saved')
    return this.head
  }
  async forSubmit() {
    const head = await this.flush()
    if (!head || !head.revision) throw Error('草稿尚未保存，请稍后再试')
    this.frozen = true
    return { ...head }
  }
  release() {
    this.frozen = false
    this.background()
  }
  copy() {
    if (this.writing || !this.pending || this.frozen) throw Error('暂时无法另存，请稍后重试')
    this.head = { id: nextId(), revision: 0 }
    this.last = undefined
    this.conflict = false
    return this.flush()
  }
  reset() {
    clearTimeout(this.timer)
    this.head = undefined
    this.last = undefined
    this.pending = undefined
    this.frozen = false
    this.blocked = false
    this.conflict = false
    this.status('empty')
  }
  adopt(saved: Saved, rows: Entry[]) {
    this.reset()
    this.head = { id: saved.id, revision: saved.revision }
    this.last = saved.data
    rows.forEach((r, i) => {
      this.refs.set(r.file, saved.data.rows[i].key)
      r.views?.forEach((v, j) => this.refs.set(v.file, saved.data.rows[i].views![j].key))
    })
    this.status('saved')
  }
}

export async function loadRows(saved: StoredDraft): Promise<Entry[]> {
  const photos = saved.rows.flatMap((r) => [r, ...(r.views ?? [])])
  const files = await inGroups(photos, restoreFile)
  let n = 0
  return saved.rows.map(
    ({ name, views, sku_id, product_name, selling_point, price, facts, listing }, index) => ({
      sku_id,
      product_name,
      selling_point,
      price,
      facts,
      listing,
      index,
      filename: name,
      file: files[n++],
      ...(views?.length
        ? {
            views: views.map(
              ({ name, role, sku_id, product_name, selling_point, price, facts, listing }, i) => ({
                role,
                sku_id,
                product_name,
                selling_point,
                price,
                facts,
                listing,
                filename: name,
                index: i,
                file: files[n++],
              }),
            ),
          }
        : {}),
    }),
  )
}
export function useBatchDraft(snapshot: Change) {
  const [items, set] = useState<DraftHeader[]>([])
  const [state, update] = useState<{ phase: Phase; error?: string }>({ phase: 'empty' })
  const mounted = useRef(true)
  const version = useRef(0)
  const [writer] = useState(
    () =>
      new DraftWriter(
        (phase, error) => {
          if (mounted.current) update({ phase, error })
        },
        (item) => {
          version.current++
          if (mounted.current) set((old) => [item, ...old.filter((v) => v.id !== item.id)])
        },
      ),
  )
  function forget(id: string) {
    version.current++
    set((old) => old.filter((v) => v.id !== id))
  }
  async function refresh() {
    const n = ++version.current
    const list = await draftApi.list()
    if (mounted.current && n === version.current) set(list)
  }
  useLayoutEffect(() => {
    writer.queue(snapshot)
  }, [snapshot, writer])
  useEffect(() => {
    mounted.current = true
    const save = () => writer.background()
    const hidden = () => {
      if (document.visibilityState === 'hidden') save()
    }
    const protect = (e: BeforeUnloadEvent) => {
      if (writer.dirty) {
        save()
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('pagehide', save)
    window.addEventListener('beforeunload', protect)
    document.addEventListener('visibilitychange', hidden)
    void refresh().catch(() => {})
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', save)
      window.removeEventListener('beforeunload', protect)
      document.removeEventListener('visibilitychange', hidden)
      save()
    }
  }, [writer])
  return { writer, items, forget, refresh, ...state }
}
