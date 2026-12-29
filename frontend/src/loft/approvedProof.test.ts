// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { makeScene } from './model'
import {
  jpegDimensions,
  loadApprovedProof,
  sha256Hex,
} from './approvedProof'
import { slotFingerprint } from './state'
import { FORMAT_SIZE, type Format, type Product, type Scene } from './api'

const h64 = (seed: string) => createHash('sha256').update(seed).digest('hex')
const id = (n: number) => n.toString(16).padStart(32, '0')
const digest = async (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const BG = h64('bg')
const OVERLAY = h64('overlay')

const product: Product = {
  id: id(1),
  sku: 'SKU-1',
  name: '商品 1',
  image: h64('image'),
  original: h64('original'),
  shape: 'tall',
  unit: null,
  stamp: '',
  protect: null,
}

function scene(): Scene {
  return makeScene(BG, OVERLAY)
}

function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ])
}

function blobOf(bytes: Uint8Array, type = 'image/jpeg') {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type })
}

describe('既有批准成片直接读取', () => {
  it('解析真实 JPEG 的尺寸，并在摘要、类型与尺寸校验通过后复用原字节', async () => {
    for (const format of ['sq', 'pt'] as Format[]) {
      const size = FORMAT_SIZE[format]
      const bytes = jpeg(size.width, size.height)
      expect(jpegDimensions(bytes)).toEqual(size)
      const hash = await digest(bytes)
      const media = vi.fn(async () => blobOf(bytes))
      const objectUrl = vi.fn(() => 'blob:approved')
      const diagnose = vi.fn(() => ({
        box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
        issues: ['标签被前景挡住'],
      }))
      const override = { x: 0.42, y: 0.03, s: 0.8 }
      const proof = await loadApprovedProof(
        {
          slot: product.id + '-' + format,
          scene: scene(),
          product,
          format,
          override,
          productShade: 0.25,
          art: {},
          hash,
        },
        { media, digest, objectUrl, diagnose },
      )
      expect(media).toHaveBeenCalledWith(hash)
      expect(objectUrl).toHaveBeenCalledTimes(1)
      expect(proof.hash).toBe(hash)
      expect(proof.blob).toBeInstanceOf(Blob)
      expect(proof.url).toBe('blob:approved')
      expect(proof.width).toBe(size.width)
      expect(proof.height).toBe(size.height)
      expect(proof.box).toEqual({ x: 0.2, y: 0.3, w: 0.4, h: 0.5 })
      expect(proof.issues).toEqual(['标签被前景挡住'])
      expect(proof.fingerprint).toBe(
        slotFingerprint(scene(), product, format, override, 0.25),
      )
      expect(diagnose).toHaveBeenCalledWith(scene(), product, format, {}, override)
      const args = diagnose.mock.calls[0] as unknown[]
      expect(args[4]).toEqual(override)
    }
  })

  it('识别真实类型：PNG/文本/截断或无 SOF 的文件一律拒绝', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(jpegDimensions(png)).toBeNull()
    expect(jpegDimensions(new TextEncoder().encode('not an image'))).toBeNull()
    expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull()
    expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]))).toBeNull()
    // SOI 后不是标记字节
    expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0]))).toBeNull()
    // 尺寸为 0
    expect(jpegDimensions(jpeg(0, 1080))).toBeNull()
  })

  it('摘要不符、尺寸不符、空文件、缺文件与伪类型都拒绝，且不泄漏对象 URL', async () => {
    const bytes = jpeg(1080, 1080)
    const hash = await digest(bytes)
    const base = {
      slot: product.id + '-sq',
      scene: scene(),
      product,
      format: 'sq' as const,
      override: undefined,
      productShade: undefined,
      art: {},
      hash,
    }
    const objectUrl = vi.fn(() => 'blob:should-not-leak')
    const diagnose = vi.fn(() => ({ box: { x: 0, y: 0, w: 0, h: 0 }, issues: [] }))

    await expect(
      loadApprovedProof(
        { ...base, hash: h64('other') },
        { media: async () => blobOf(bytes), digest, objectUrl, diagnose },
      ),
    ).rejects.toThrow(/摘要/)
    await expect(
      loadApprovedProof(
        { ...base, format: 'pt' },
        { media: async () => blobOf(bytes), digest, objectUrl, diagnose },
      ),
    ).rejects.toThrow(/尺寸/)
    await expect(
      loadApprovedProof(
        { ...base, hash: h64('empty') },
        {
          media: async () => new Blob([], { type: 'image/jpeg' }),
          digest: async () => h64('empty'),
          objectUrl,
          diagnose,
        },
      ),
    ).rejects.toThrow(/缺失或为空/)
    await expect(
      loadApprovedProof(base, {
        media: async () => {
          throw Error('本机找不到原批准成片')
        },
        digest,
        objectUrl,
        diagnose,
      }),
    ).rejects.toThrow('本机找不到原批准成片')
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const pngHash = await digest(pngBytes)
    await expect(
      loadApprovedProof(
        { ...base, hash: pngHash },
        {
          media: async () => blobOf(pngBytes, 'image/jpeg'),
          digest,
          objectUrl,
          diagnose,
        },
      ),
    ).rejects.toThrow(/JPEG/)
    await expect(
      loadApprovedProof(
        { ...base, hash: 'bad-hash' },
        { media: async () => blobOf(bytes), digest, objectUrl, diagnose },
      ),
    ).rejects.toThrow(/编号无效/)
    expect(objectUrl).not.toHaveBeenCalled()
    expect(diagnose).not.toHaveBeenCalled()
  })

  it('SHA-256 计算与标准一致，并只读诊断不重绘', async () => {
    const bytes = new TextEncoder().encode('abc')
    const expected = createHash('sha256').update(bytes).digest('hex')
    expect(await sha256Hex(bytes)).toBe(expected)
    const jpegBytes = jpeg(1080, 1080)
    const hash = await digest(jpegBytes)
    const objectUrl = vi.fn(() => {
      throw Error('URL 不可用')
    })
    const proof = await loadApprovedProof(
      {
        slot: product.id + '-sq',
        scene: scene(),
        product,
        format: 'sq',
        art: {},
        hash,
      },
      { media: async () => blobOf(jpegBytes), digest, objectUrl, diagnose: () => ({ box: { x: 1, y: 2, w: 3, h: 4 }, issues: [] }) },
    )
    expect(proof.url).toBe('')
    expect(proof.blob.size).toBe(jpegBytes.length)
  })
})
