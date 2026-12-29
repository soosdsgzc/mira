import { mediaPath, type Art } from '../event/api'
import { FORMAT_SIZE, type Format, type Pose, type Product, type Scene } from './api'
import type { Proof } from './proofs'
import { diagnose } from './render'
import { slotFingerprint } from './state'

export type ApprovedProofInput = {
  slot: string
  scene: Scene
  product: Product
  format: Format
  override?: Pose
  productShade?: number
  art: Art
  hash: string
}

export type ApprovedProofDeps = {
  media?: (hash: string) => Promise<Blob>
  digest?: (bytes: Uint8Array) => Promise<string>
  objectUrl?: (blob: Blob) => string
  diagnose?: typeof diagnose
}

function toHex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

/** SHA-256 of a byte array as lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw Error('当前环境无法校验成片摘要')
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return toHex(await subtle.digest('SHA-256', body))
}

/**
 * Parse JPEG SOI/SOF markers and return the frame dimensions. This validates
 * the real file type from bytes rather than trusting Blob.type or a file name.
 */
export function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null
  let offset = 2
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) return null
    const marker = bytes[offset]
    offset++
    if (marker === 0xd9 || marker === 0xda) return null
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return null
    const length = (bytes[offset] << 8) | bytes[offset + 1]
    if (length < 2 || offset + length > bytes.length) return null
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof) {
      if (length < 7) return null
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4]
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6]
      if (!width || !height) return null
      return { width, height }
    }
    offset += length
  }
  return null
}

/**
 * Reuse an already-approved JPEG without repainting or re-staging it.
 * The caller must only invoke this for an unchanged saved slot with a server
 * approval. Any missing, corrupt, mismatched or wrong-size file throws so the
 * UI can show a failure and require an explicit retry/re-review.
 */
export async function loadApprovedProof(
  input: ApprovedProofInput,
  deps: ApprovedProofDeps = {},
): Promise<Proof> {
  if (!/^[a-f0-9]{64}$/.test(input.hash)) {
    throw Error('原批准成片编号无效')
  }
  const formatSize = FORMAT_SIZE[input.format]
  const blob = await (deps.media || mediaPath)(input.hash)
  if (!blob || !blob.size) throw Error('原批准成片文件缺失或为空')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (!bytes.length) throw Error('原批准成片文件为空')
  const actualHash = (await (deps.digest || sha256Hex)(bytes)).toLowerCase()
  if (actualHash !== input.hash.toLowerCase()) {
    throw Error('原批准成片摘要校验不一致')
  }
  const dims = jpegDimensions(bytes)
  if (!dims) throw Error('原批准成片不是有效的 JPEG 文件')
  if (dims.width !== formatSize.width || dims.height !== formatSize.height) {
    throw Error(
      '原批准成片尺寸不符（' +
        dims.width +
        '×' +
        dims.height +
        '，应为 ' +
        formatSize.width +
        '×' +
        formatSize.height +
        '）',
    )
  }
  const { box, issues } = (deps.diagnose || diagnose)(
    input.scene,
    input.product,
    input.format,
    input.art,
    input.override,
  )
  const makeUrl = deps.objectUrl || ((value: Blob) => URL.createObjectURL(value))
  let url = ''
  try {
    url = makeUrl(blob)
  } catch {
    url = ''
  }
  return {
    slot: input.slot,
    fingerprint: slotFingerprint(
      input.scene,
      input.product,
      input.format,
      input.override,
      input.productShade,
    ),
    hash: input.hash,
    blob,
    url,
    box,
    issues,
    width: formatSize.width,
    height: formatSize.height,
  }
}
