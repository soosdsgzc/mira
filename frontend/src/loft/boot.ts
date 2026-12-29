import { StudioError } from '../api'
import { activeSlots, draftDesignSchema, loftApi, type Design, type LoftState } from './api'
import { readDraft } from './drafts'
import { practiceDesign, loadPractice, type PracticeDeps } from './practice'
import { designFingerprint, productShadeOf, slotFingerprint } from './state'

export function slotFingerprintMap(design: Design): Record<string, string> {
  const map: Record<string, string> = {}
  for (const view of activeSlots(design)) {
    map[view.slot] = slotFingerprint(
      design.scene,
      view.product,
      view.format,
      view.override,
      productShadeOf(design, view.slot),
    )
  }
  return map
}

export type BootConflict = {
  draft: Design
  draftSavedFingerprint: string
  draftBaseRevision: number
  server: LoftState
}

export type LoftBoot = {
  uid: string
  design: Design
  state: LoftState | null
  savedFingerprint: string
  savedSlots: Record<string, string>
  recoveredDraft: boolean
  warning: string
  conflict: BootConflict | null
}

export function isNotFound(error: unknown) {
  return (
    (error instanceof StudioError &&
      (error.status === 404 || error.code === 'LOFT_NOT_FOUND' || error.code === 'PROJECT_NOT_FOUND')) ||
    (error instanceof Error && /没有找到该摄影棚/.test(error.message))
  )
}

export type BootOptions = {
  practice?: boolean
  practiceDeps?: PracticeDeps
  loadServer?: (uid: string) => Promise<LoftState>
  loadLocalDraft?: typeof readDraft
  loadPracticeFn?: typeof loadPractice
}

function parseDraftDesign(draft: { design: unknown }): Design {
  const parsed = draftDesignSchema.safeParse(draft.design)
  return (parsed.success ? parsed.data : draft.design) as Design
}

export async function bootProject(uid: string, options: BootOptions = {}): Promise<LoftBoot> {
  const loadServer = options.loadServer || loftApi.project
  const readLocal = options.loadLocalDraft || readDraft
  const draft = readLocal(uid)
  const draftDesign = draft ? parseDraftDesign(draft) : null
  let state: LoftState | null = null
  let serverError: unknown = null
  let warning = ''
  try {
    state = await loadServer(uid)
  } catch (error) {
    if (isNotFound(error)) state = null
    else serverError = error
  }
  if (state) {
    if (!draft || !draftDesign) {
      return {
        uid,
        design: state.design,
        state,
        savedFingerprint: designFingerprint(state.design),
        savedSlots: slotFingerprintMap(state.design),
        recoveredDraft: false,
        warning,
        conflict: null,
      }
    }
    const draftFp = designFingerprint(draftDesign)
    const serverFp = designFingerprint(state.design)
    if (draftFp === serverFp) {
      return {
        uid,
        design: state.design,
        state,
        savedFingerprint: serverFp,
        savedSlots: slotFingerprintMap(state.design),
        recoveredDraft: false,
        warning,
        conflict: null,
      }
    }
    const clean = !!draft.savedFingerprint && draftFp === draft.savedFingerprint
    const stale = draft.baseRevision < state.revision
    if (clean && stale) {
      return {
        uid,
        design: state.design,
        state,
        savedFingerprint: serverFp,
        savedSlots: slotFingerprintMap(state.design),
        recoveredDraft: false,
        warning:
          '本机草稿从更早版本开始，已打开已保存的版本 V' +
          state.revision +
          '；旧草稿可通过历史版本找回',
        conflict: null,
      }
    }
    if (stale) {
      return {
        uid,
        design: state.design,
        state,
        savedFingerprint: serverFp,
        savedSlots: slotFingerprintMap(state.design),
        recoveredDraft: false,
        warning: '',
        conflict: {
          draft: draftDesign,
          draftSavedFingerprint: draft.savedFingerprint,
          draftBaseRevision: draft.baseRevision,
          server: state,
        },
      }
    }
    // 同一版本上的未保存修改：正常恢复草稿
    return {
      uid,
      design: draftDesign,
      state,
      savedFingerprint: serverFp,
      savedSlots: slotFingerprintMap(state.design),
      recoveredDraft: true,
      warning,
      conflict: null,
    }
  }
  // 没有已保存记录（未保存或 404）
  if (draftDesign) {
    if (serverError) warning = '本机服务暂时无法连接，已先打开找回的草稿；连接恢复后请先核对再保存'
    const savedFp = draft?.savedFingerprint || designFingerprint(draftDesign)
    const clean = designFingerprint(draftDesign) === savedFp
    return {
      uid,
      design: draftDesign,
      state: null,
      savedFingerprint: savedFp,
      savedSlots: clean ? slotFingerprintMap(draftDesign) : {},
      recoveredDraft: !clean,
      warning,
      conflict: null,
    }
  }
  if (serverError) throw serverError
  if (options.practice) {
    const library = await (options.loadPracticeFn || loadPractice)(
      options.practiceDeps || {},
    )
    const design = practiceDesign(library)
    return {
      uid,
      design,
      state: null,
      savedFingerprint: designFingerprint(design),
      savedSlots: slotFingerprintMap(design),
      recoveredDraft: false,
      warning: '',
      conflict: null,
    }
  }
  throw Error('没有找到这个摄影棚草稿，可回到入口重新试用或新建')
}
