import { StudioError } from './api'
import { details, type SavedPage, type Sheet } from './detail'

const recentKey = 'mira.detail.last'
export function lastDetail() {
  try {
    const id = localStorage.getItem(recentKey)
    return id && /^[a-f0-9]{32}$/.test(id) ? id : undefined
  } catch {
    return undefined
  }
}
export function rememberDetail(id: string) {
  try {
    localStorage.setItem(recentKey, id)
  } catch {
    /* All drafts can also be opened from the local library. */
  }
}

export type SaveState = {
  mode: 'clean' | 'sample' | 'empty' | 'pending' | 'saving' | 'error' | 'conflict'
  problem?: string
}
export type Session = {
  id: string
  revision: number
  page: Sheet
  origin: 'sample' | 'blank' | 'loaded' | 'incoming'
}
export function loaded({ id, data, revision }: SavedPage): Session {
  return { id, page: data, revision, origin: 'loaded' }
}

// One in-flight revision per document. Changes during a PUT are coalesced into
// its successor. A conflict retains the local version until the user chooses.
export class PageWriter {
  private version: number
  private committed: Sheet | undefined
  private pending: Sheet | undefined
  private sending: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private failure: unknown
  constructor(
    private session: Session,
    private notify: (s: SaveState) => void,
    private write = details.save,
  ) {
    this.version = session.revision
    this.committed = session.revision ? session.page : undefined
  }
  get dirty() {
    return !!(this.pending || this.sending)
  }
  get revision() {
    return this.version
  }
  schedule(page: Sheet) {
    if (!this.dirty && page === this.committed) return
    this.pending = page
    clearTimeout(this.timer)
    if (this.failure || this.sending) return
    this.notify({ mode: 'pending' })
    this.timer = setTimeout(() => void this.flush().catch(() => {}), 300)
  }
  async flush(ensure?: Sheet, retry = false): Promise<number> {
    clearTimeout(this.timer)
    if (retry) this.failure = undefined
    if (ensure && (!this.version || ensure !== this.committed || this.dirty)) this.pending = ensure
    if (this.failure) throw this.failure
    if (this.sending) await this.sending
    else if (this.pending) {
      this.sending = this.drain().finally(() => {
        this.sending = undefined
      })
      await this.sending
    }
    if (this.pending) return await this.flush()
    return this.version
  }
  private async drain() {
    this.notify({ mode: 'saving' })
    while (this.pending) {
      const current: Sheet = this.pending
      this.pending = undefined
      if (current === this.committed) continue
      try {
        const result = await this.write(this.session.id, this.version, current)
        this.version = result.revision
        this.committed = current
        rememberDetail(this.session.id)
      } catch (e) {
        this.pending ??= current
        this.failure = e
        this.notify({
          mode: e instanceof StudioError && e.code === 'REVISION_CONFLICT' ? 'conflict' : 'error',
          problem: e instanceof Error ? e.message : '暂时无法保存，请重试',
        })
        throw e
      }
    }
    this.notify({ mode: 'clean' })
  }
}
