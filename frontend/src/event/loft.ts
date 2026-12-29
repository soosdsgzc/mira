import { initialPage, slots, type Design, type LoftKit, type LoftRef } from './api'

/** Activity formats reuse the scene's square frame or portrait frame baseline. */
export const loftFormat = (r: number): 'sq' | 'pt' => (r === 1 || r === 2 ? 'pt' : 'sq')

/** Only the scene fields that actually change this activity slot's pixels. */
export function loftVisible(loft: LoftRef | null | undefined, r: number) {
  if (!loft) return null
  const scene = loft.scene
  return {
    background: scene.background,
    overlay: scene.overlay,
    overlayBox: scene.overlayBox,
    strokes: scene.strokes,
    light: scene.light,
    shade: scene.shade,
    soft: scene.soft,
    length: scene.length,
    floor: scene.frames[loftFormat(r)].floor,
  }
}

/** A saved loft version is copied into the activity as an immutable snapshot. */
export function loftSnapshot(kit: LoftKit): LoftRef {
  return {
    id: kit.id,
    revision: kit.revision,
    name: kit.name,
    scene: structuredClone(kit.scene),
  }
}

function pickedKeys(d: Design, keys: string[]) {
  const valid = new Set(slots(d))
  return [...new Set(keys)].filter((k) => valid.has(k))
}

/**
 * Apply one saved loft scene revision to the current page or selected pages.
 * The activity keeps prices, titles, product swap and all hand-made moves.
 */
export function applyLoft(d: Design, keys: string[], kit: LoftKit): Design {
  const targets = pickedKeys(d, keys)
  if (!targets.length) throw Error('请先选择要使用摄影棚的稿件')
  const next = structuredClone(d)
  const ref = loftSnapshot(kit)
  for (const k of targets) {
    const page = next.pages[k] ?? initialPage()
    next.pages[k] = { ...page, loft: structuredClone(ref) }
  }
  return next
}

/** Remove the loft scene from the chosen pages; every other field stays put. */
export function removeLoft(d: Design, keys: string[]): Design {
  const next = structuredClone(d)
  for (const k of pickedKeys(d, keys)) {
    const page = next.pages[k]
    if (page && page.loft) delete page.loft
  }
  return next
}

/** Pages that would change when the same loft snapshot is applied. */
export function loftChanged(before: Design, after: Design) {
  return slots(after).filter((k) => {
    const r = +k[2]
    return (
      JSON.stringify(loftVisible(before.pages[k]?.loft ?? null, r)) !==
      JSON.stringify(loftVisible(after.pages[k]?.loft ?? null, r))
    )
  })
}
