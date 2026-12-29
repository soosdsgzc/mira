import { stage as deskStage } from '../desk'
import type { Art } from '../event/api'
import { paint } from './render'
import { FORMAT_SIZE, type Format, type Pose, type Product, type Scene } from './api'
import type { Rect } from './model'
import { slotFingerprint } from './state'

export type Proof = {
  slot: string
  fingerprint: string
  hash: string
  blob: Blob
  url: string
  box: Rect
  issues: string[]
  width: number
  height: number
}

export type ProofCanvas = {
  width: number
  height: number
  getContext: (id: '2d') => CanvasRenderingContext2D | null
  toBlob: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void
}

export type ProofInput = {
  slot: string
  scene: Scene
  product: Product
  format: Format
  override?: Pose
  art: Art
  /** 单张商品阴影强度 0~1；不传跟随共享 scene.shade */
  productShade?: number
}

export type ProofDeps = {
  createCanvas?: (width: number, height: number) => ProofCanvas
  stageFn?: (file: File) => Promise<{ key: string }>
  objectUrl?: (blob: Blob) => string
}

function defaultCanvas(width: number, height: number): ProofCanvas {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('无法创建成片画布')
  return {
    width,
    height,
    getContext: (id) => (id === '2d' ? context : null),
    toBlob: (callback, type, quality) => canvas.toBlob(callback, type, quality),
  }
}

export async function renderProof(input: ProofInput, deps: ProofDeps = {}): Promise<Proof> {
  const size = FORMAT_SIZE[input.format]
  const make = deps.createCanvas || defaultCanvas
  const canvas = make(size.width, size.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法创建成片画布')
  const output = paint(
    ctx,
    input.scene,
    input.product,
    input.format,
    input.art,
    input.override,
    input.productShade,
  )
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), 'image/jpeg', 0.92)
  })
  if (!blob || !blob.size) throw Error('成片绘制失败，请重试')
  const file = new File([blob], input.slot + '.jpg', { type: 'image/jpeg' })
  const hash = (await (deps.stageFn || deskStage)(file)).key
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
    hash,
    blob,
    url,
    box: output.box,
    issues: output.issues,
    width: size.width,
    height: size.height,
  }
}

export function revokeProof(proof: Proof | undefined) {
  if (proof?.url && typeof URL !== 'undefined' && URL.revokeObjectURL) {
    try {
      URL.revokeObjectURL(proof.url)
    } catch {
      /* already released */
    }
  }
}

export function proofFile(proof: Proof) {
  return new File([proof.blob], proof.slot + '.jpg', { type: 'image/jpeg' })
}

export function issueSummary(issues: string[]) {
  return issues.length ? issues.join('；') : '没有发现遮挡、悬空或留白冲突'
}
