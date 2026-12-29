import { draftDesignSchema, type Design } from './api'

const PREFIX = 'mira.loft.draft.v1.'
const BACKUP = 'mira.loft.backup.v1.'
const RECENT = 'mira.loft.recent.v1'
const LIMIT = 16

export type DraftRecord = {
  id: string
  design: Design
  baseRevision: number
  updatedAt: string
  savedAt: string
  savedFingerprint: string
  dirty: boolean
}

export type RecentDraft = {
  id: string
  name: string
  updatedAt: string
  baseRevision: number
  dirty: boolean
  practice?: boolean
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function store(storage?: StorageLike): StorageLike | null {
  if (storage) return storage
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const draftKey = (id: string) => PREFIX + id

export function readDraft(id: string, storage?: StorageLike): DraftRecord | null {
  const target = store(storage)
  if (!target) return null
  try {
    const raw = target.getItem(draftKey(id))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DraftRecord>
    const design = draftDesignSchema.safeParse(parsed.design)
    if (!design.success) return null
    const revision = Number(parsed.baseRevision)
    return {
      id,
      design: design.data as Design,
      baseRevision: Number.isFinite(revision) && revision >= 0 ? Math.trunc(revision) : 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      savedFingerprint: typeof parsed.savedFingerprint === 'string' ? parsed.savedFingerprint : '',
      dirty: parsed.dirty !== false,
    }
  } catch {
    return null
  }
}

export function writeDraft(record: DraftRecord, storage?: StorageLike) {
  const target = store(storage)
  if (!target) return
  try {
    target.setItem(draftKey(record.id), JSON.stringify(record))
    const list = listRecent(storage).filter((row) => row.id !== record.id)
    list.unshift({
      id: record.id,
      name: record.design.name,
      updatedAt: record.updatedAt,
      baseRevision: record.baseRevision,
      dirty: record.dirty,
      practice: record.id === '7a' + '0'.repeat(30),
    })
    target.setItem(RECENT, JSON.stringify(list.slice(0, LIMIT)))
  } catch {
    /* Storage may be full or disabled; editing still works in memory. */
  }
}

export function removeDraft(id: string, storage?: StorageLike) {
  const target = store(storage)
  if (!target) return
  try {
    target.removeItem(draftKey(id))
    target.setItem(RECENT, JSON.stringify(listRecent(storage).filter((row) => row.id !== id)))
  } catch {
    /* ignore */
  }
}

export function listRecent(storage?: StorageLike): RecentDraft[] {
  const target = store(storage)
  if (!target) return []
  try {
    const raw = target.getItem(RECENT)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (row): row is RecentDraft =>
          !!row &&
          typeof row.id === 'string' &&
          /^[a-f0-9]{32}$/.test(row.id) &&
          typeof row.name === 'string' &&
          typeof row.updatedAt === 'string',
      )
      .map((row) => ({
        id: row.id,
        name: row.name || '未命名摄影棚',
        updatedAt: row.updatedAt,
        baseRevision: Number.isFinite(row.baseRevision) ? row.baseRevision : 0,
        dirty: row.dirty !== false,
        practice: row.id === '7a' + '0'.repeat(30),
      }))
  } catch {
    return []
  }
}

export function clearDrafts(storage?: StorageLike) {
  const target = store(storage)
  if (!target) return
  for (const row of listRecent(storage)) {
    try {
      target.removeItem(draftKey(row.id))
    } catch {
      /* ignore */
    }
  }
  try {
    target.removeItem(RECENT)
  } catch {
    /* ignore */
  }
}

/** 冲突时保留的本机草稿备份，不会自动覆盖任何正式稿。 */
export function writeBackup(record: DraftRecord, storage?: StorageLike) {
  const target = store(storage)
  if (!target) return
  try {
    target.setItem(BACKUP + record.id, JSON.stringify(record))
  } catch {
    /* ignore */
  }
}

export function readBackup(id: string, storage?: StorageLike): DraftRecord | null {
  const target = store(storage)
  if (!target) return null
  try {
    const raw = target.getItem(BACKUP + id)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DraftRecord>
    const design = draftDesignSchema.safeParse(parsed.design)
    if (!design.success) return null
    return {
      id,
      design: design.data as Design,
      baseRevision: Number.isFinite(Number(parsed.baseRevision)) ? Number(parsed.baseRevision) : 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      savedFingerprint: typeof parsed.savedFingerprint === 'string' ? parsed.savedFingerprint : '',
      dirty: true,
    }
  } catch {
    return null
  }
}
