import type { Art } from '../../src/event/api'
import stoneUrl from '../../public/loft/stone.png?inline'
import pineUrl from '../../public/loft/pine.png?inline'
import bottleUrl from '../../public/loft/bottle.png?inline'
import jarUrl from '../../public/loft/jar.png?inline'
import boxUrl from '../../public/loft/box.png?inline'
import markUrl from '../../public/mark.svg?inline'
import miraUrl from '../../public/mira.svg?inline'

export type AssetKey = 'stone' | 'pine' | 'bottle' | 'jar' | 'box'
export type DemoUrls = Record<AssetKey, string>
export type DemoHashes = Record<AssetKey, string>
export type PreparedDemo = { art: Art; urls: DemoUrls; hashes: DemoHashes }

/** 演示内嵌的本机素材（构建时转成 data URL，单文件离线可用） */
export const embeddedUrls: DemoUrls = {
  stone: stoneUrl,
  pine: pineUrl,
  bottle: bottleUrl,
  jar: jarUrl,
  box: boxUrl,
}

/** 项目原有品牌标志：蓝色光学图形与 MIRA 字标，构建时内嵌为 data URL */
export const brandUrls = { mark: markUrl, word: miraUrl }

/**
 * 演示本机占位摘要：把图片内容映射为 64 位小写十六进制，仅用于当前页面的素材索引，
 * 与正式版由 stage(File) 写入的源图摘要格式一致，不冒充后端存储。
 */
export function localHash(text: string): string {
  const seeds = [
    0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
  ]
  const parts: string[] = []
  for (const seed of seeds) {
    let h = seed >>> 0
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    parts.push(h.toString(16).padStart(8, '0'))
  }
  return parts.join('')
}

export function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => (img.naturalWidth > 0 ? resolve(img) : reject(new Error('图片尺寸无效')))
    img.onerror = () => reject(new Error('图片无法解码'))
    img.src = src
    if (typeof img.decode === 'function') {
      img.decode().then(
        () => resolve(img),
        () => {
          /* 某些内核在 onload 后才支持 decode，继续等 onload/onerror */
        },
      )
    }
  })
}

export async function prepareFromUrls(
  urls: DemoUrls,
  decode: (src: string) => Promise<HTMLImageElement> = decodeImage,
): Promise<PreparedDemo> {
  const keys: AssetKey[] = ['stone', 'pine', 'bottle', 'jar', 'box']
  const images = await Promise.all(keys.map((key) => decode(urls[key])))
  const art: Art = {}
  const hashes = {} as DemoHashes
  keys.forEach((key, index) => {
    const hash = localHash(urls[key])
    hashes[key] = hash
    art[hash] = images[index]
  })
  return { art, urls, hashes }
}

export function loadEmbeddedAssets(): Promise<PreparedDemo> {
  return prepareFromUrls(embeddedUrls)
}
