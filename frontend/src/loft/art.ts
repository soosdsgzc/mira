import { mediaPath, type Art } from '../event/api'

export type ArtDeps = {
  media?: (hash: string) => Promise<Blob>
  decode?: (blob: Blob, hash: string) => Promise<HTMLImageElement>
}

const cache = new Map<string, Promise<HTMLImageElement>>()
const HASH = /^[a-f0-9]{64}$/

async function defaultDecode(blob: Blob) {
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL)
    throw Error('当前环境无法载入图片')
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

function loadOne(hash: string, deps: ArtDeps): Promise<HTMLImageElement> {
  if (!HASH.test(hash)) return Promise.reject(Error('图片摘要无效'))
  if (!deps.media && !deps.decode) {
    const existing = cache.get(hash)
    if (existing) return existing
    const pending = (async () => {
      const blob = await mediaPath(hash)
      return await defaultDecode(blob)
    })()
    cache.set(hash, pending)
    pending.catch(() => {
      if (cache.get(hash) === pending) cache.delete(hash)
    })
    return pending
  }
  const load = async () => {
    const blob = await (deps.media || mediaPath)(hash)
    return await (deps.decode || defaultDecode)(blob, hash)
  }
  return load()
}

export async function loadArt(
  hashes: (string | null | undefined)[],
  deps: ArtDeps = {},
): Promise<Art> {
  const unique = Array.from(new Set(hashes.filter((h): h is string => !!h)))
  const images = await Promise.all(unique.map((hash) => loadOne(hash, deps)))
  const art: Art = {}
  unique.forEach((hash, index) => {
    art[hash] = images[index]
  })
  return art
}

export function clearArtCache() {
  cache.clear()
}
