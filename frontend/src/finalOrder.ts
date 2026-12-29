export const roleName = (index: number) =>
  index === 0 ? '主图' : '副图 ' + String(index).padStart(2, '0')

// A SKU occurs in one contiguous group. Its first source is always the cover.
export function ordered(skus: string[], positions: (number | undefined | null)[]) {
  if (positions.length !== skus.length || !positions.length || positions.length > 360) return false
  const seen = new Set<string>()
  let index = 0
  let last = ''
  for (const [i, raw] of skus.entries()) {
    const sku = raw.trim()
    if (!sku) return false
    if (sku !== last) {
      if (seen.has(sku)) return false
      seen.add(sku)
      last = sku
      index = 0
    }
    if (positions[i] !== ++index) return false
  }
  return true
}
