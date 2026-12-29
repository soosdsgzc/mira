// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Studio } from '../studio'
import type { Option } from '../event/api'
import {
  activeSlots,
  designSchema,
  type Design,
  type LoftKit,
  type LoftPack,
  type LoftState,
} from './api'
import { designFingerprint, slotFingerprint } from './state'
import { parseLocalIntent } from './intent'
import { PRACTICE_UID } from './practice'
import { readBackup, readDraft } from './drafts'
import LoftApp from './LoftApp'

const mix64 = (seed: string) => {
  let out = ''
  for (let lane = 0; lane < 8; lane++) {
    let h = (2166136261 ^ Math.imul(lane + 1, 0x9e3779b9)) >>> 0
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
      h ^= h >>> 13
    }
    h = (h + seed.length + lane) >>> 0
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
    h ^= h >>> 16
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return out
}
configure({ asyncUtilTimeout: 3000 })
const h64 = mix64
const id32 = (n: number) => n.toString(16).padStart(32, '0')
const cutOf = (source: string) =>
  'cf' + (source[2] === '0' ? '1' : '0') + source.slice(3)

vi.mock('./shape', async (origin) => {
  const real = await origin<typeof import('./shape')>()
  return {
    ...real,
    measureImage: vi.fn(async (blob: Blob) => {
      const text = await blob.text().catch(() => '')
      const match = /ratio:([0-9.]+):(opaque|transparent)/.exec(text)
      const ratio = match ? Number(match[1]) : 2.2
      const transparent = match ? match[2] === 'transparent' : true
      return {
        width: 100,
        height: Math.round(100 * ratio),
        ratio,
        transparent,
        content: { x: 0, y: 0, w: 1, h: 1 },
        coverage: 0.5,
      }
    }),
  }
})

vi.mock('./Stage', async () => {
  const React = await import('react')
  const Fake = (props: {
    scene: {
      light: number
      background?: string
      overlay: string | null
      frames: Record<
        string,
        { floor: number; head: number; poses: Record<string, { x: number; y: number; s: number }> }
      >
    }
    product: { name: string; shape: string; sku: string }
    format: string
    pose: { x: number; y: number; s: number }
    disabled: boolean
    onPose: (p: { x: number; y: number; s: number }) => void
    onScene: (s: unknown) => void
    onProtect: (r: { x: number; y: number; w: number; h: number }) => void
    onShape: (s: string) => void
    onFormat: (f: string) => void
    onUpload: (which: 'background' | 'overlay') => void
  }) => {
    const frame = props.scene.frames[props.format]
    return React.createElement(
      'div',
      {
        'data-testid': 'fake-stage',
        'data-product': props.product.name,
        'data-sku': props.product.sku,
        'data-shape': props.product.shape,
        'data-format': props.format,
        'data-light': String(props.scene.light),
        'data-floor': String(frame.floor),
        'data-head': String(frame.head),
        'data-pose-x': String(props.pose.x),
        'data-bg': String(props.scene.background || ''),
        'data-overlay': String(props.scene.overlay || ''),
        'data-disabled': String(props.disabled),
      },
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () => props.onPose({ x: 0.66, y: 0.05, s: props.product.shape === 'tall' ? 0.6 : 0.45 }),
        },
        '假画布调整姿势',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () =>
            props.onScene({ ...props.scene, light: Math.round((props.scene.light + 0.3) * 100) / 100 }),
        },
        '假画布调整光向',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () =>
            props.onScene({
              ...props.scene,
              frames: { ...props.scene.frames, sq: { ...frame, floor: 0.76 } },
            }),
        },
        '假画布调整桌面',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () => props.onProtect({ x: 0.2, y: 0.3, w: 0.5, h: 0.4 }),
        },
        '假画布圈保护区',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () => props.onShape('box'),
        },
        '假画布换组',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () => props.onFormat(props.format === 'sq' ? 'pt' : 'sq'),
        },
        '假画布换画幅',
      ),
      React.createElement(
        'button',
        { type: 'button', disabled: props.disabled, onClick: () => props.onUpload('background') },
        '假画布换空景',
      ),
      React.createElement(
        'button',
        { type: 'button', disabled: props.disabled, onClick: () => props.onUpload('overlay') },
        '假画布换前景',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: () =>
            props.onScene({
              ...props.scene,
              frames: {
                ...props.scene.frames,
                sq: {
                  ...props.scene.frames.sq,
                  poses: { ...props.scene.frames.sq.poses, tall: { x: 0.33, y: 0.04, s: 0.55 } },
                },
                pt: {
                  ...props.scene.frames.pt,
                  poses: { ...props.scene.frames.pt.poses, tall: { x: 0.33, y: 0.04, s: 0.55 } },
                },
              },
            }),
        },
        '假画布改整套姿势',
      ),
    )
  }
  return { default: Fake }
})

vi.mock('./proofs', async () => {
  const { slotFingerprint: fp } = await import('./state')
  return {
    renderProof: vi.fn(
      async (input: {
        slot: string
        scene: unknown
        product: {
          sku: string
          shape: string
          name: string
          image: string
          original: string
          protect: unknown
          id: string
          unit: null
          stamp: string
        }
        format: 'sq' | 'pt'
        override?: { x: number; y: number; s: number }
      }) => {
        const fingerprint = fp(input.scene as never, input.product as never, input.format, input.override)
        const hash = mix64(input.slot + '|' + fingerprint)
        const issues = input.product.sku === 'LFT-02' && input.format === 'sq' ? ['松枝挡住了标签保护区'] : []
        return {
          slot: input.slot,
          fingerprint,
          hash,
          blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
          url: 'data:image/jpeg;base64,' + input.slot,
          box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
          issues,
          width: 1080,
          height: input.format === 'sq' ? 1080 : 1440,
        }
      },
    ),
    revokeProof: vi.fn(),
  }
})

vi.mock('./SceneVersionPreview', async () => {
  const React = await import('react')
  return {
    SceneVersionPreview: ({
      onStatusChange,
    }: {
      onStatusChange?: (ready: boolean) => void
    }) => {
      const report = React.useRef(onStatusChange)
      report.current = onStatusChange
      React.useEffect(() => {
        report.current?.(true)
      }, [])
      return null
    },
  }
})

vi.mock('./art', () => ({
  loadArt: vi.fn(async (hashes: (string | null | undefined)[]) => {
    const art: Record<string, { width: number; height: number }> = {}
    for (const hash of hashes) if (hash) art[hash] = { width: 100, height: 100 }
    return art
  }),
  clearArtCache: vi.fn(),
}))

vi.mock('../desk', async (origin) => {
  const real = await origin<typeof import('../desk')>()
  let serial = 500
  return {
    ...real,
    stage: vi.fn(async (file: File) => ({
      key: h64(file.name + ':' + file.size + ':' + file.lastModified),
      width: 800,
      height: 800,
      size: file.size,
      mime: 'image/png',
    })),
    nextId: () => id32(++serial),
  }
})

vi.mock('../api', async (origin) => {
  const real = await origin<typeof import('../api')>()
  return {
    ...real,
    download: vi.fn(async (_blob: Blob, name: string) => '已开始下载 · ' + name),
  }
})

import { download } from '../api'

type ServerProject = {
  id: string
  revision: number
  updated: string
  design: Design
  signatures: Record<string, string>
  approved: Record<string, string>
  last: LoftPack | null
  packs: LoftPack[]
  history: Record<number, LoftState>
}

type ServerKit = {
  id: string
  revision: number
  updated: string
  name: string
  scene: Design['scene']
  history: Record<number, LoftKit>
}

type IntentRecord = {
  id: string
  status: string
  digest: string
  text: string
  model: string
  suggestion: ReturnType<typeof parseLocalIntent>['suggestion'] | null
  error: string
  cost: number | null
  polls: number
}

type Call = { url: string; method: string; body: unknown }

const state: {
  projects: Map<string, ServerProject>
  kits: Map<string, ServerKit>
  intents: Map<string, IntentRecord>
  calls: Call[]
  quoteAvailable: boolean
  failNextSave: { status: number; code: string; message: string } | null
  holdSave: { promise: Promise<void>; release: () => void } | null
  intentPolls: number
  intentSuggestion: ReturnType<typeof parseLocalIntent>['suggestion'] | null
  intentIdOverride: string | null
  eventOptions: Option[]
  sourceBodies: Map<string, string>
  cutCalls: number
  offline: boolean
  saveDropsApproval: boolean
} = {
  projects: new Map(),
  kits: new Map(),
  intents: new Map(),
  calls: [],
  quoteAvailable: true,
  failNextSave: null,
  holdSave: null,
  intentPolls: 0,
  intentSuggestion: null,
  intentIdOverride: null,
  eventOptions: [],
  sourceBodies: new Map(),
  cutCalls: 0,
  offline: false,
  saveDropsApproval: false,
}

function sourceBody(hash: string) {
  if (state.sourceBodies.has(hash)) return state.sourceBodies.get(hash)!
  if (hash.startsWith('cf')) return 'ratio:0.7:transparent'
  return 'ratio:2.2:transparent'
}

function signaturesOf(design: Design) {
  const signatures: Record<string, string> = {}
  for (const view of activeSlots(design)) {
    signatures[view.slot] = h64(slotFingerprint(design.scene, view.product, view.format, view.override))
  }
  return signatures
}

function projectState(project: ServerProject): LoftState {
  const signatures = signaturesOf(project.design)
  const active = Object.keys(signatures)
  const approved: Record<string, string> = {}
  for (const slot of active) if (project.approved[slot]) approved[slot] = project.approved[slot]
  const base = project.last?.signatures || {}
  const changed = active.filter(
    (slot) =>
      base[slot] !== signatures[slot] ||
      (project.last && approved[slot] && project.last.files[slot] !== approved[slot]),
  )
  return {
    id: project.id,
    revision: project.revision,
    updated: project.updated,
    design: project.design,
    signatures,
    approved,
    changed,
    last: project.last ? { ...project.last } : null,
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
function fail(status: number, code: string, message: string) {
  return json({ error: { code, message } }, status)
}
function png(body = 'img') {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'image/png' } })
}
function now() {
  return new Date(Date.now() + state.calls.length).toISOString()
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method || 'GET'
  const body =
    typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body instanceof FormData ? init.body : undefined
  if (!url.startsWith('/loft/') || !url.includes('.')) state.calls.push({ url, method, body })
  if (state.offline && url.startsWith('/api/v1/')) throw new TypeError('Failed to fetch')
  if (url.startsWith('/loft/') && url.endsWith('.png')) return png('png')
  const eventsPrefix = '/api/v1/studio-batch/events'
  if (url === eventsPrefix + '/options' && method === 'GET') return json(state.eventOptions)
  if (url === eventsPrefix + '/cut' && method === 'POST') {
    state.cutCalls++
    if (!body?.source) return fail(422, 'UNPROCESSABLE_ENTITY', '缺少原图')
    return json({ image: cutOf(body.source), method: 'auto' })
  }
  const evSource = new RegExp('^' + eventsPrefix + '/options/([a-f0-9]{32})$').exec(url)
  if (evSource && method === 'POST') {
    return json({ image: h64('approved:' + evSource[1]), method: 'approved' })
  }
  if (url.startsWith('/api/v1/studio-batch/sources/') && method === 'GET') {
    return png(sourceBody(url.split('/').pop() || ''))
  }
  if (url.includes('/api/v1/studio-batch/catalog/images/') && method === 'GET') return png('ratio:2.2:transparent')
  const path = url.replace('/api/v1/studio-batch/loft', '')
  if (path === '/projects' && method === 'GET') {
    return json(
      Array.from(state.projects.values())
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .map((p) => ({ id: p.id, revision: p.revision, updated: p.updated, name: p.design.name })),
    )
  }
  if (path === '/sets' && method === 'GET') {
    return json(Array.from(state.kits.values()).map((kit) => kitSnapshot(kit)))
  }
  const setVersionMatch = /^\/sets\/([a-f0-9]{32})\/versions\/(\d+)$/.exec(path)
  if (setVersionMatch && method === 'GET') {
    const kit = state.kits.get(setVersionMatch[1])
    const snapshot = kit?.history[Number(setVersionMatch[2])]
    if (!snapshot) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚场景版本')
    return json(snapshot)
  }
  const setPut = /^\/sets\/([a-f0-9]{32})$/.exec(path)
  if (setPut && method === 'PUT') {
    const uid = setPut[1]
    const existing = state.kits.get(uid)
    if (body.revision === 0) {
      if (existing) return fail(409, 'LOFT_CHECK', '该摄影棚场景编号已存在，请重新打开原场景')
    } else {
      if (!existing) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚场景')
      if (existing.revision !== body.revision)
        return fail(409, 'LOFT_CHECK', '摄影棚场景已在其他窗口更新，请重新打开核对后再保存')
    }
    const revision = body.revision + 1
    const updated = now()
    const kit: ServerKit = existing || {
      id: uid,
      revision: 0,
      updated,
      name: body.name,
      scene: body.scene,
      history: {},
    }
    kit.revision = revision
    kit.updated = updated
    kit.name = body.name
    kit.scene = body.scene
    const snapshot: LoftKit = { id: uid, revision, updated, name: body.name, scene: body.scene }
    kit.history[revision] = snapshot
    state.kits.set(uid, kit)
    return json(snapshot)
  }
  if (path === '/intent/quote' && method === 'POST') {
    const local = parseLocalIntent(body.text).suggestion
    return json({
      available: state.quoteAvailable,
      estimate: state.quoteAvailable ? 0.01 : 0,
      model: state.quoteAvailable ? '测试模型' : '',
      digest: h64('quote:' + body.text),
      local,
      reason: state.quoteAvailable ? '' : '当前可用本机解析和手动选择',
    })
  }
  if (path === '/intent' && method === 'POST') {
    if (body.confirmed !== true) return fail(409, 'CONFIRMATION_REQUIRED', '请先确认')
    const returnedId = state.intentIdOverride || body.request_id
    const record: IntentRecord = {
      id: returnedId,
      status: 'queued',
      digest: body.digest,
      text: body.text,
      model: body.model,
      suggestion: state.intentSuggestion || parseLocalIntent(body.text).suggestion,
      error: '',
      cost: 0.0095,
      polls: state.intentPolls,
    }
    state.intents.set(record.id, record)
    return json({
      id: returnedId,
      status: 'queued',
      digest: record.digest,
      text: record.text,
      model: record.model,
      suggestion: null,
      error: '',
      cost: null,
    })
  }
  const intentGet = /^\/intent\/([a-f0-9]{32})$/.exec(path)
  if (intentGet && method === 'GET') {
    const record = state.intents.get(intentGet[1])
    if (!record) return fail(404, 'LOFT_NOT_FOUND', '没有找到该解析记录')
    if (record.polls > 0) {
      record.polls--
      return json({
        id: record.id,
        status: 'running',
        digest: record.digest,
        text: record.text,
        model: record.model,
        suggestion: null,
        error: '',
        cost: null,
      })
    }
    record.status = 'succeeded'
    return json({
      id: record.id,
      status: 'succeeded',
      digest: record.digest,
      text: record.text,
      model: record.model,
      suggestion: record.suggestion,
      error: '',
      cost: record.cost,
    })
  }
  const versionMatch = /^\/projects\/([a-f0-9]{32})\/versions\/(\d+)$/.exec(path)
  if (versionMatch && method === 'GET') {
    const project = state.projects.get(versionMatch[1])
    const snapshot = project?.history[Number(versionMatch[2])]
    if (!snapshot) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚版本')
    return json(snapshot)
  }
  const packZipMatch = /^\/projects\/([a-f0-9]{32})\/packs\/([a-f0-9]{32})$/.exec(path)
  if (packZipMatch && method === 'GET') {
    const project = state.projects.get(packZipMatch[1])
    if (!project?.packs.some((pack) => pack.id === packZipMatch[2]))
      return fail(404, 'LOFT_NOT_FOUND', '没有找到对应的交付包')
    return new Response('PK-zip-content', { status: 200 })
  }
  const packsMatch = /^\/projects\/([a-f0-9]{32})\/packs$/.exec(path)
  if (packsMatch && method === 'GET') {
    const project = state.projects.get(packsMatch[1])
    if (!project) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚项目')
    return json(project.packs)
  }
  if (packsMatch && method === 'POST') {
    const project = state.projects.get(packsMatch[1])
    if (!project) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚项目')
    if (project.revision !== body.revision)
      return fail(409, 'LOFT_CHECK', '摄影棚项目已在其他窗口更新，请重新打开核对后再保存')
    const current = projectState(project)
    if (!current.design.expanded)
      return fail(409, 'LOFT_CHECK', '请先确认三类试样并展开整批，再生成交付包')
    if (Object.keys(current.approved).length !== Object.keys(current.signatures).length)
      return fail(409, 'LOFT_CHECK', '请先复核所有当前画面，再生成交付包')
    const last = current.last
    const removed = Object.keys(last?.files || {}).filter((slot) => !current.signatures[slot])
    if (body.mode === 'delta') {
      if (!last) return fail(409, 'LOFT_CHECK', '请先生成完整包，再补发有变化的画面')
      if (!current.changed.length && !removed.length)
        return fail(409, 'LOFT_CHECK', '本次没有画面变化，无需补发')
    }
    const pack: LoftPack = {
      id: body.request_id,
      version: project.revision,
      time: now(),
      mode: body.mode,
      changed: [...current.changed],
      removed,
      files: { ...current.approved },
      signatures: { ...current.signatures },
      names: Object.fromEntries(Object.keys(current.signatures).map((slot) => [slot, slot + '.jpg'])),
    }
    project.approved = { ...current.approved }
    project.signatures = { ...current.signatures }
    project.last = pack
    project.packs.unshift(pack)
    project.revision += 1
    project.updated = now()
    project.history[project.revision] = projectState(project)
    return json(projectState(project))
  }
  const reviewMatch = /^\/projects\/([a-f0-9]{32})\/review$/.exec(path)
  if (reviewMatch && method === 'POST') {
    const project = state.projects.get(reviewMatch[1])
    if (!project) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚项目')
    if (project.revision !== body.revision)
      return fail(409, 'LOFT_CHECK', '摄影棚项目已在其他窗口更新，请重新打开核对后再保存')
    if (body.confirmed !== true) return fail(409, 'CONFIRMATION_REQUIRED', '请核对后明确确认这一步')
    const current = projectState(project)
    const active = new Set(Object.keys(current.signatures))
    for (const slot of [...Object.keys(body.proofs), ...body.revoke]) {
      if (!active.has(slot)) return fail(409, 'LOFT_CHECK', '画面已变化，请重新核对当前待审画面后再审稿')
    }
    const approved = { ...current.approved }
    for (const slot of body.revoke) delete approved[slot]
    for (const [slot, proof] of Object.entries(body.proofs as Record<string, string>)) {
      if (!/^[a-f0-9]{64}$/.test(proof))
        return fail(409, 'LOFT_CHECK', '复审稿必须是由画布导出的 JPEG 成片')
      approved[slot] = proof
    }
    project.approved = approved
    project.design = current.design
    project.signatures = current.signatures
    project.revision += 1
    project.updated = now()
    project.history[project.revision] = projectState(project)
    return json(projectState(project))
  }
  const projectMatch = /^\/projects\/([a-f0-9]{32})$/.exec(path)
  if (projectMatch) {
    const uid = projectMatch[1]
    if (method === 'GET') {
      const project = state.projects.get(uid)
      if (!project) return fail(404, 'LOFT_NOT_FOUND', '没有找到该摄影棚项目，请重新打开摄影棚列表')
      return json(projectState(project))
    }
    if (method === 'PUT') {
      if (state.holdSave) {
        await state.holdSave.promise
        state.holdSave = null
      }
      if (state.failNextSave) {
        const problem = state.failNextSave
        state.failNextSave = null
        return fail(problem.status, problem.code, problem.message)
      }
      const design = designSchema.parse(body.design)
      const existing = state.projects.get(uid)
      if (body.revision === 0) {
        if (existing) return fail(409, 'LOFT_CHECK', '该摄影棚编号已存在，请新建或重新打开原项目')
      } else if (!existing || existing.revision !== body.revision) {
        return fail(409, 'LOFT_CHECK', '摄影棚项目已在其他窗口更新，请重新打开核对后再保存')
      }
      const signatures = signaturesOf(design)
      const old = existing ? projectState(existing) : null
      const approved: Record<string, string> = {}
      if (old) {
        for (const [slot, hash] of Object.entries(old.approved)) {
          if (signatures[slot] && old.signatures[slot] === signatures[slot]) approved[slot] = hash
        }
      }
      if (state.saveDropsApproval && Object.keys(approved).length) {
        delete approved[Object.keys(approved)[0]]
      }
      const project: ServerProject = existing || {
        id: uid,
        revision: 0,
        updated: now(),
        design,
        signatures,
        approved,
        last: null,
        packs: [],
        history: {},
      }
      project.design = design
      project.signatures = signatures
      project.approved = approved
      project.revision = body.revision + 1
      project.updated = now()
      project.history[project.revision] = projectState(project)
      state.projects.set(uid, project)
      return json(projectState(project))
    }
  }
  return fail(404, 'LOFT_NOT_FOUND', '未匹配的测试接口：' + method + ' ' + url)
}

function kitSnapshot(kit: ServerKit): LoftKit {
  return { id: kit.id, revision: kit.revision, updated: kit.updated, name: kit.name, scene: kit.scene }
}

function studioMock() {
  return {
    showHome: vi.fn(),
    showWork: vi.fn(),
    setPage: vi.fn(),
    toastFor: vi.fn(),
  } as unknown as Studio
}

const originalFetch = globalThis.fetch
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const originalInnerWidth = window.innerWidth

beforeEach(() => {
  state.projects.clear()
  state.kits.clear()
  state.intents.clear()
  state.calls.length = 0
  state.quoteAvailable = true
  state.failNextSave = null
  state.holdSave = null
  state.intentPolls = 0
  state.intentSuggestion = null
  state.intentIdOverride = null
  state.eventOptions = []
  state.sourceBodies.clear()
  state.cutCalls = 0
  state.offline = false
  state.saveDropsApproval = false
  localStorage.clear()
  globalThis.fetch = vi.fn(fakeFetch) as typeof fetch
  URL.createObjectURL = vi.fn(() => 'blob:mock-url')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  history.replaceState(null, '', '/?home=loft')
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  globalThis.fetch = originalFetch
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function openPractice() {
  const studio = studioMock()
  const view = render(<LoftApp s={studio} />)
  const start = await screen.findByRole('button', { name: /试用 · 窗边石台/ })
  fireEvent.click(start)
  await screen.findByTestId('fake-stage')
  return { ...view, studio }
}

async function approveAllAndFullPack() {
  const opened = await openPractice()
  const { container } = opened
  fireEvent.click(screen.getByRole('button', { name: '先看 6 张试拍' }))
  await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(6))
  const confirmButtons = await screen.findAllByRole('button', { name: /确认试样 · 展开全部/ })
  fireEvent.click(confirmButtons[confirmButtons.length - 1])
  await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(40))
  await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(40))
  fireEvent.click(
    await screen.findByRole('button', { name: /通过全部待审 40 张（含 1 张提醒）/ }),
  )
  const dialog = await screen.findByRole('dialog', { name: '确认通过含提醒的画面' })
  expect(within(dialog).getByText(/本次仅通过全部待审 40 张（含 1 张提醒）/)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: /我已逐张核对，仅通过这 40 张/ }))
  await waitFor(() => expect(Object.keys(state.projects.get(PRACTICE_UID)!.approved)).toHaveLength(40))
  fireEvent.click(screen.getByRole('button', { name: '交付' }))
  const fullButton = await screen.findByRole('button', { name: /保存完整包（40 张 JPEG）/ })
  await waitFor(() => expect((fullButton as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(fullButton)
  await waitFor(() => expect(state.projects.get(PRACTICE_UID)!.packs).toHaveLength(1))
  return opened
}

describe('摄影棚首屏与主流程', () => {
  it('?home=loft 首屏有真实练习图片、缩略图与明确主操作，一键进入编辑器', async () => {
    const { container } = render(<LoftApp s={studioMock()} />)
    const start = await screen.findByRole('button', { name: /试用 · 窗边石台/ })
    const heroImages = Array.from(container.querySelectorAll('.loft-hero-piece')) as HTMLImageElement[]
    expect(heroImages.map((img) => img.getAttribute('src'))).toEqual([
      '/loft/stone.png',
      '/loft/bottle.png',
      '/loft/jar.png',
      '/loft/box.png',
      '/loft/pine.png',
    ])
    const chips = Array.from(container.querySelectorAll('.loft-hero-chip-art img')) as HTMLImageElement[]
    expect(chips.map((img) => img.getAttribute('src'))).toEqual([
      '/loft/bottle.png',
      '/loft/jar.png',
      '/loft/box.png',
    ])
    expect(screen.getByText('6 张试拍 · 40 张成片')).toBeTruthy()
    fireEvent.click(start)
    const stage = await screen.findByTestId('fake-stage')
    expect(stage.getAttribute('data-product')).toBe('山雾香氛')
    expect(stage.getAttribute('data-format')).toBe('sq')
    // 20 款练习商品（新名称）、3 款代表试样、6 张试拍；左栏主按钮先是「先看 6 张试拍」
    expect(container.querySelectorAll('.loft-sample-toggle')).toHaveLength(20)
    expect(container.querySelectorAll('.loft-sample-toggle[aria-pressed="true"]')).toHaveLength(3)
    expect(screen.getByText('栖木面霜')).toBeTruthy()
    expect(screen.getByText('冬杉礼盒')).toBeTruthy()
    const trialCta = screen.getByRole('button', { name: /先看 6 张试拍/ })
    expect(trialCta.className).toContain('loft-primary-btn')
    const confirmTrial = screen.getByRole('button', { name: /确认试样 · 展开全部/ })
    expect(confirmTrial.className).toContain('loft-secondary-btn')
    // 折叠按钮与保存按钮都在顶部独立空间，初始只高亮步骤 1
    expect(screen.getByRole('button', { name: '收起左栏' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存摄影棚到本机' })).toBeTruthy()
    expect(container.querySelectorAll('.loft-flow [aria-current="step"]')).toHaveLength(1)
    expect(container.querySelector('.loft-flow [aria-current="step"]')?.textContent).toContain('布景')
    expect(location.search).toContain('home=loft')
    expect(location.search).toContain('project=' + PRACTICE_UID)
  })

  it('入口返回映造首页时清理地址并通知外层路由', async () => {
    const studio = studioMock()
    const onLeave = vi.fn()
    render(<LoftApp s={studio} onLeave={onLeave} />)
    fireEvent.click(await screen.findByRole('button', { name: '返回映造首页' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(studio.showHome).toHaveBeenCalledWith('start')
    expect(location.search).not.toContain('home=loft')
  })

  it('试拍页横向 3 款、方图与竖版两行；提醒定位、Esc、只改这张与展开 40 张', async () => {
    const { container } = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '先看 6 张试拍' }))
    const matrix = await screen.findByTestId('trial-matrix')
    const rows = Array.from(matrix.querySelectorAll('.loft-matrix-row')) as HTMLElement[]
    expect(rows.map((row) => row.getAttribute('data-format'))).toEqual(['sq', 'pt'])
    for (const row of rows) {
      expect(row.querySelectorAll('.loft-proof-card')).toHaveLength(3)
      expect(row.querySelector('.loft-matrix-label')?.textContent).toContain(row.dataset.format === 'sq' ? '方图' : '竖版')
    }
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(6))
    expect(container.querySelectorAll('.loft-proof-flag')).toHaveLength(1)
    expect(container.querySelector('.loft-proof-flag')?.textContent).toContain('1 项提醒')
    // 只看有提醒
    const filters = screen.getByRole('navigation', { name: '成片筛选' })
    fireEvent.click(within(filters).getByRole('button', { name: /有提醒/ }))
    expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(1)
    // 点开定位放大；Esc 关闭
    fireEvent.click(screen.getByRole('button', { name: /放大查看 栖木面霜 方图/ }))
    let dialog = await screen.findByRole('dialog', { name: '栖木面霜 · 方图 1:1' })
    expect(within(dialog).getByText('松枝挡住了标签保护区')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /看整张/ }))
    expect(within(dialog).getByRole('button', { name: /放大重叠处/ })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // 先选同类商品范围，再打开弹窗点「只改这张」：范围必须切回只改这张
    const scopeGroup = screen.getByRole('group', { name: '修改范围' })
    fireEvent.click(within(scopeGroup).getByRole('button', { name: '同类商品' }))
    expect(within(scopeGroup).getByRole('button', { name: '同类商品' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /放大查看 栖木面霜 方图/ }))
    dialog = await screen.findByRole('dialog', { name: '栖木面霜 · 方图 1:1' })
    // 保护区属于这款商品的两幅画面，提示里明确说明不是只改这一张保护区
    expect(
      within(dialog).getByText('已圈选 · 属于这款商品，方图与竖版都会重新核对'),
    ).toBeTruthy()
    expect(within(dialog).getByText(/不是只改这一张保护区/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /只改这张/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(scopeGroup).getByRole('button', { name: '只改这张' }).getAttribute('aria-pressed')).toBe('true')
    const stage = await screen.findByTestId('fake-stage')
    expect(stage.getAttribute('data-product')).toBe('栖木面霜')
    expect(stage.getAttribute('data-format')).toBe('sq')
    // 回到看试样，确认试样展开全部 20 款 40 张；按画幅两行分组
    fireEvent.click(screen.getByRole('button', { name: /看试样 6/ }))
    const confirmButtons = await screen.findAllByRole('button', { name: /确认试样 · 展开全部/ })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(40))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(40))
    expect(container.querySelectorAll('[data-testid="format-row-sq"] .loft-proof-card')).toHaveLength(20)
    expect(container.querySelectorAll('[data-testid="format-row-pt"] .loft-proof-card')).toHaveLength(20)
    expect(screen.getByRole('button', { name: '回到编辑画布' })).toBeTruthy()
    expect(screen.getByText(/整批 20 款 · 40 张/)).toBeTruthy()
    expect(container.querySelectorAll('.loft-flow [aria-current="step"]')).toHaveLength(1)
    expect(container.querySelector('.loft-flow [aria-current="step"]')?.textContent).toContain('审批')
    // 展开后「看试样 40」改称「看成片 40」，流程短名也改为成片
    fireEvent.click(screen.getByRole('button', { name: '回到编辑画布' }))
    await screen.findByTestId('fake-stage')
    expect(screen.getByRole('button', { name: /看成片 40/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /看试样 40/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /看试样 6/ })).toBeNull()
    expect(
      Array.from(container.querySelectorAll('.loft-step-short')).map((node) => node.textContent),
    ).toEqual(['布景', '成片', '确认', '审批', '打包'])
  })

  it('审批 40 张、保存完整包、单张修改只补 1 张并支持重下 ZIP', async () => {
    const { container } = await openPractice()
    const project = () => state.projects.get(PRACTICE_UID)!
    fireEvent.click(screen.getByRole('button', { name: '先看 6 张试拍' }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(6))
    fireEvent.click(await screen.findByRole('button', { name: /通过无提醒的 5 张/ }))
    await waitFor(() => expect(Object.keys(project().approved)).toHaveLength(5))
    const confirmButtons = await screen.findAllByRole('button', { name: /确认试样 · 展开全部/ })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(40))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(40))
    const pendingBatch = await screen.findByRole('button', {
      name: /通过全部待审 35 张（含 1 张提醒）/,
    })
    fireEvent.click(pendingBatch)
    const confirmDialog = await screen.findByRole('dialog', { name: '确认通过含提醒的画面' })
    expect(within(confirmDialog).getByText('松枝挡住了标签保护区')).toBeTruthy()
    expect(within(confirmDialog).getByText(/成片不带辅助线/)).toBeTruthy()
    expect(within(confirmDialog).getByText(/都需要重新复审/)).toBeTruthy()
    expect(within(confirmDialog).queryByText(/清洁 JPEG|成片摘要/)).toBeNull()
    fireEvent.click(
      within(confirmDialog).getByRole('button', { name: /我已逐张核对，仅通过这 35 张/ }),
    )
    await waitFor(() => expect(Object.keys(project().approved)).toHaveLength(40))
    // 还没有首个完整包时，已通过画面不能算成「待补发」
    const filterNav = screen.getByRole('navigation', { name: '成片筛选' })
    const changedFilter = within(filterNav).getByRole('button', { name: /待补发/ })
    expect(changedFilter.textContent).toContain('0')
    expect(changedFilter.textContent).not.toContain('40')
    fireEvent.click(changedFilter)
    expect(await screen.findByText('这个筛选下没有画面')).toBeTruthy()
    fireEvent.click(within(filterNav).getByRole('button', { name: /全部/ }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(40))
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const fullButton = await screen.findByRole('button', { name: /保存完整包（40 张 JPEG）/ })
    await waitFor(() => expect((fullButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(fullButton)
    await waitFor(() => expect(project().packs).toHaveLength(1))
    expect(project().packs[0].mode).toBe('full')
    expect(Object.keys(project().packs[0].files)).toHaveLength(40)
    const downloadButton = await screen.findByRole('button', { name: /下载 ZIP（含清单与替换说明）/ })
    fireEvent.click(downloadButton)
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1))
    expect(vi.mocked(download).mock.calls[0][1]).toBe('映造-窗边石台-试用-V4-完整包.zip')
    expect(vi.mocked(download).mock.calls[0][0]).toBeInstanceOf(Blob)
    // 只改当前一张的姿势
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    const stage = await screen.findByTestId('fake-stage')
    expect(stage.getAttribute('data-product')).toBe('山雾香氛')
    fireEvent.click(screen.getByRole('button', { name: '假画布调整姿势' }))
    fireEvent.click(screen.getByRole('button', { name: /看成片 40/ }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(40))
    const oneButton = await screen.findByRole('button', { name: /通过无提醒的 1 张/ })
    await waitFor(() => expect((oneButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(oneButton)
    await waitFor(() => expect(Object.keys(project().approved)).toHaveLength(40))
    const reviews = state.calls.filter((call) => call.url.endsWith('/review'))
    expect(Object.keys((reviews.at(-1)!.body as { proofs: Record<string, string> }).proofs)).toEqual([
      '7a' + '0'.repeat(28) + '01-sq',
    ])
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const deltaButton = await screen.findByRole('button', { name: /补发变化（1 张）/ })
    await waitFor(() => expect((deltaButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(deltaButton)
    await waitFor(() => expect(project().packs).toHaveLength(2))
    const delta = project().packs[0]
    expect(delta.mode).toBe('delta')
    expect(delta.changed).toEqual(['7a' + '0'.repeat(28) + '01-sq'])
    expect(Object.keys(delta.files)).toHaveLength(40)
    expect(delta.removed).toEqual([])
    const redownloads = await screen.findAllByRole('button', { name: /重新下载 V\d+ 交付包/ })
    fireEvent.click(redownloads[0])
    await waitFor(() => expect(vi.mocked(download).mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(screen.getAllByText(/本包 40 张|本包 1 张/).length).toBeGreaterThanOrEqual(2)
  })

  it('纯删除也生成补发：删去一款后补发只标注移除项', async () => {
    const { container } = await approveAllAndFullPack()
    const project = () => state.projects.get(PRACTICE_UID)!
    expect(Object.keys(project().approved)).toHaveLength(40)
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    const removeButton = await screen.findByRole('button', { name: /移出/ })
    fireEvent.click(removeButton)
    const removeSheet = await screen.findByRole('dialog', { name: '移出已交付商品？' })
    const sheetText = removeSheet.textContent || ''
    expect(sheetText).toContain('方图、竖版两个画幅')
    expect(sheetText).toContain('商品原件')
    expect(sheetText).toContain('旧包')
    expect(sheetText).toContain('清单')
    expect(sheetText).toContain('核对移除')
    expect(sheetText).toContain('取消或按 Esc')
    expect(project().design.products).toHaveLength(20)
    fireEvent.click(within(removeSheet).getByRole('button', { name: /取消，保留商品/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '移出已交付商品？' })).toBeNull())
    expect(project().design.products).toHaveLength(20)
    fireEvent.click(await screen.findByRole('button', { name: /移出/ }))
    const removeSheetAgain = await screen.findByRole('dialog', { name: '移出已交付商品？' })
    fireEvent.click(within(removeSheetAgain).getByRole('button', { name: /确认移出商品/ }))
    expect(await screen.findByText(/已移出商品/)).toBeTruthy()
    // 审稿页的待补发统计包含纯删除项，明确只删除不补图
    fireEvent.click(screen.getByRole('button', { name: /看成片 38/ }))
    const filterNav = await screen.findByRole('navigation', { name: '成片筛选' })
    const removedFilter = within(filterNav).getByRole('button', { name: /待补发/ })
    expect(removedFilter.textContent).toContain('2')
    fireEvent.click(removedFilter)
    expect(await screen.findByText(/已删除画面 2 项，已计入待补发/)).toBeTruthy()
    expect(screen.getByText(/不会补图/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '去交付面板' }))
    const deltaButton = await screen.findByRole('button', { name: /补发移除（2 项）/ })
    await waitFor(() => expect((deltaButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(deltaButton)
    await waitFor(() => expect(project().packs).toHaveLength(2))
    const delta = project().packs[0]
    expect(delta.mode).toBe('delta')
    expect(delta.changed).toEqual([])
    expect(delta.removed.sort()).toEqual(
      ['7a' + '0'.repeat(28) + '01-sq', '7a' + '0'.repeat(28) + '01-pt'].sort(),
    )
    expect(Object.keys(delta.files)).toHaveLength(38)
    expect(container.querySelectorAll('.loft-proof-card').length).toBe(0)
  })

  it('撤销重做、忙碌锁、保存无改动不涨版本与失败保留编辑', async () => {
    await openPractice()
    const nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '窗边石台 · 改' } })
    fireEvent.blur(nameInput)
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() =>
      expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 试用'),
    )
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true })
    await waitFor(() =>
      expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 改'),
    )
    let release: () => void = () => {}
    state.holdSave = {
      promise: new Promise<void>((done) => {
        release = done
      }),
      release: () => release(),
    }
    const save = screen.getByRole('button', { name: '保存摄影棚到本机' }) as HTMLButtonElement
    fireEvent.click(save)
    await screen.findByText('正在保存')
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 改')
    expect(
      state.calls.filter((call) => call.method === 'PUT' && call.url.endsWith('/projects/' + PRACTICE_UID)),
    ).toHaveLength(1)
    release()
    await screen.findByText('已保存 V1')
    expect(save.disabled).toBe(false)
    // 没有改动再次保存：不提交、不产生新版本
    fireEvent.click(save)
    expect(await screen.findByText(/当前没有未保存的改动，已是最新版本 V1/)).toBeTruthy()
    expect(
      state.calls.filter((call) => call.method === 'PUT' && call.url.endsWith('/projects/' + PRACTICE_UID)),
    ).toHaveLength(1)
    // 版本冲突：服务端保持原样，直到用户明确选择
    fireEvent.change(nameInput, { target: { value: '窗边石台 · 保留' } })
    fireEvent.blur(nameInput)
    state.failNextSave = {
      status: 409,
      code: 'LOFT_CHECK',
      message: '摄影棚项目已在其他窗口更新，请重新打开核对后再保存',
    }
    fireEvent.click(save)
    expect(await screen.findByText('摄影棚已在其他窗口保存了新版本')).toBeTruthy()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 保留')
    expect(state.projects.get(PRACTICE_UID)!.design.name).toBe('窗边石台 · 改')
    await waitFor(() => {
      const draft = JSON.parse(localStorage.getItem('mira.loft.draft.v1.' + PRACTICE_UID) || 'null')
      expect(draft?.design?.name).toBe('窗边石台 · 保留')
    })
    fireEvent.click(screen.getByRole('button', { name: /用本机草稿保存为新版本/ }))
    await screen.findByText('已保存 V2')
    expect(screen.queryByText('摄影棚已在其他窗口保存了新版本')).toBeNull()
    fireEvent.change(nameInput, { target: { value: '窗边石台 · 再改' } })
    fireEvent.blur(nameInput)
    state.failNextSave = { status: 500, code: 'SERVER_ERROR', message: '保存失败，请稍后重试' }
    fireEvent.click(save)
    const alert = await screen.findByText('保存失败，请稍后重试')
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 再改')
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    await waitFor(() => expect(alert.isConnected).toBe(false))
    fireEvent.click(save)
    await screen.findByText('已保存 V3')
  })

  it('刷新可找回本机草稿，原件只读不写回原记录', async () => {
    const first = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '假画布调整姿势' }))
    expect(screen.getByTestId('fake-stage').getAttribute('data-pose-x')).toBe('0.66')
    expect(screen.queryByText('已保存 V1')).toBeNull()
    first.unmount()
    render(<LoftApp s={studioMock()} />)
    const restored = await screen.findByTestId('fake-stage')
    expect(restored.getAttribute('data-pose-x')).toBe('0.66')
    expect(screen.getByText(/已找回本机草稿/)).toBeTruthy()
    expect(state.calls.filter((call) => call.url.includes('/projects') && call.method === 'PUT')).toHaveLength(0)
  })
})

describe('焦点字段快捷键与陈旧提示', () => {
  it('焦点字段：Escape 取消不产生草稿变更；⌘/Ctrl+S 先提交合法值再保存，校验失败不误报', async () => {
    await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V1')
    const puts = () =>
      state.calls.filter(
        (call) => call.url.endsWith('/projects/' + PRACTICE_UID) && call.method === 'PUT',
      )
    expect(puts()).toHaveLength(1)
    // 1) 摄影棚名称：Escape 取消不产生草稿变更
    let nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '临时名称' } })
    fireEvent.keyDown(nameInput, { key: 'Escape' })
    await waitFor(() =>
      expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 试用'),
    )
    expect(screen.queryByText('有未保存的修改')).toBeNull()
    expect(screen.getByText('已保存 V1')).toBeTruthy()
    await waitFor(() => {
      const draft = JSON.parse(localStorage.getItem('mira.loft.draft.v1.' + PRACTICE_UID) || 'null')
      expect(draft?.design?.name).toBe('窗边石台 · 试用')
    })
    // 2) 焦点在名称时按 ⌘S：先提交名称合法值再保存（不再误报没有修改）
    nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '窗边石台 · 快捷保存' } })
    fireEvent.keyDown(nameInput, { key: 's', metaKey: true })
    await screen.findByText('已保存 V2')
    expect(state.projects.get(PRACTICE_UID)!.design.name).toBe('窗边石台 · 快捷保存')
    expect(puts()).toHaveLength(2)
    expect(screen.queryByText(/当前没有未保存的改动/)).toBeNull()
    // 3) 名称校验失败时 Ctrl+S 不保存、不误报成功
    const nameNow = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    nameNow.focus()
    fireEvent.change(nameNow, { target: { value: '   ' } })
    fireEvent.keyDown(nameNow, { key: 's', ctrlKey: true })
    expect(await screen.findByText('摄影棚名称不能为空')).toBeTruthy()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 快捷保存')
    expect(puts()).toHaveLength(2)
    expect(state.projects.get(PRACTICE_UID)!.revision).toBe(2)
    expect(screen.queryByText(/已保存 V3|当前没有未保存的改动/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    // 4) 商品名称：Escape 取消；⌘S 提交合法商品名再保存 V3
    let productName = screen.getByLabelText('商品名称') as HTMLInputElement
    productName.focus()
    fireEvent.change(productName, { target: { value: '临时商品名' } })
    fireEvent.keyDown(productName, { key: 'Escape' })
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('山雾香氛'),
    )
    expect(screen.queryByText('有未保存的修改')).toBeNull()
    productName = screen.getByLabelText('商品名称') as HTMLInputElement
    productName.focus()
    fireEvent.change(productName, { target: { value: '山雾香氛 · 改' } })
    fireEvent.keyDown(productName, { key: 's', metaKey: true })
    await screen.findByText('已保存 V3')
    expect(state.projects.get(PRACTICE_UID)!.design.products[0].name).toBe('山雾香氛 · 改')
    expect(puts()).toHaveLength(3)
    // 5) 货号：重复校验失败时 Ctrl+S 不保存；Escape 取消不产生草稿变更
    const sku = screen.getByLabelText('货号') as HTMLInputElement
    sku.focus()
    fireEvent.change(sku, { target: { value: 'LFT-02' } })
    fireEvent.keyDown(sku, { key: 's', ctrlKey: true })
    expect(await screen.findByText(/货号「LFT-02」已被另一款商品使用/)).toBeTruthy()
    expect((screen.getByLabelText('货号') as HTMLInputElement).value).toBe('LFT-01')
    expect(puts()).toHaveLength(3)
    expect(state.projects.get(PRACTICE_UID)!.revision).toBe(3)
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    const skuNow = screen.getByLabelText('货号') as HTMLInputElement
    skuNow.focus()
    fireEvent.change(skuNow, { target: { value: 'TEMP-SKU' } })
    fireEvent.keyDown(skuNow, { key: 'Escape' })
    await waitFor(() =>
      expect((screen.getByLabelText('货号') as HTMLInputElement).value).toBe('LFT-01'),
    )
    expect(screen.queryByText('有未保存的修改')).toBeNull()
    // Enter 仍正常确认货号并保存
    const skuEnter = screen.getByLabelText('货号') as HTMLInputElement
    skuEnter.focus()
    fireEvent.change(skuEnter, { target: { value: 'LFT-01-NEW' } })
    fireEvent.keyDown(skuEnter, { key: 'Enter' })
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V4')
    expect(state.projects.get(PRACTICE_UID)!.design.products[0].sku).toBe('LFT-01-NEW')
  })

  it('新建空摄影棚添加商品后自动清掉「请添加商品」陈旧提示', async () => {
    render(<LoftApp s={studioMock()} />)
    const startInput = (await screen.findByLabelText('选择空景照片')) as HTMLInputElement
    fireEvent.change(startInput, {
      target: { files: [new File(['bg-new'], '新空景.png', { type: 'image/png' })] },
    })
    await waitFor(() =>
      expect(document.querySelector('.loft-warning-bar')?.textContent).toContain('添加商品'),
    )
    fireEvent.change(screen.getByLabelText('添加本地商品图片'), {
      target: {
        files: [new File(['ratio:0.7:transparent'], '新品面霜.png', { type: 'image/png' })],
      },
    })
    await waitFor(() => expect(screen.getByTestId('fake-stage')).toBeTruthy())
    await waitFor(() =>
      expect(document.querySelector('.loft-warning-bar')?.textContent || '').not.toContain('添加商品'),
    )
    expect(screen.getByText(/1 \/ 20 款/)).toBeTruthy()
    expect(state.calls.filter((call) => call.url.includes('/events/cut'))).toHaveLength(0)
  })
})

describe('字段校验旧错误清理边界', () => {
  async function openCatalogIntake() {
    const ref = (n: number) => ({
      selection_id: id32(n),
      candidate_id: id32(n + 1),
      revision: 1,
      sha256: h64('field-shot' + n),
    })
    const view = render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: {
            kind: 'catalog',
            items: [
              { unit: id32(1), sku: 'UP-01', name: '商品一', ref: ref(1) },
              { unit: id32(2), sku: 'UP-02', name: '商品二', ref: ref(2) },
              { unit: id32(3), sku: 'UP-03', name: '商品三', ref: ref(3) },
            ],
          },
        }}
      />,
    )
    await screen.findByTestId('fake-stage')
    return view
  }

  const writes = () =>
    state.calls.filter((call) => call.method === 'PUT' || call.method === 'POST')

  it('货号重复报错后改为合法新值回车：只清货号旧错误并更新本地，不额外写入', async () => {
    const { container } = await openCatalogIntake()
    const skuInput = () => screen.getByLabelText('货号') as HTMLInputElement
    const firstPick = () => container.querySelectorAll('.loft-product-pick')[0]
    expect(firstPick().textContent).toContain('UP-01')
    // 改成已有货号 UP-02 回车：报错并恢复原值，本地不改
    skuInput().focus()
    fireEvent.change(skuInput(), { target: { value: 'UP-02' } })
    fireEvent.keyDown(skuInput(), { key: 'Enter' })
    expect(await screen.findByText('货号「UP-02」已被另一款商品使用，请换一个')).toBeTruthy()
    expect(skuInput().value).toBe('UP-01')
    expect(firstPick().textContent).toContain('UP-01')
    expect(writes()).toHaveLength(0)
    // 再改成 UP-04 回车：输入正确更新，旧的重复红字自动清掉
    skuInput().focus()
    fireEvent.change(skuInput(), { target: { value: 'UP-04' } })
    fireEvent.keyDown(skuInput(), { key: 'Enter' })
    await waitFor(() =>
      expect(screen.queryByText('货号「UP-02」已被另一款商品使用，请换一个')).toBeNull(),
    )
    expect(container.querySelector('.loft-alert.is-error')).toBeNull()
    expect(skuInput().value).toBe('UP-04')
    expect(firstPick().textContent).toContain('UP-04')
    expect(firstPick().textContent).not.toContain('UP-01')
    // 字段修对确认本身不触发保存或任何请求
    expect(writes()).toHaveLength(0)
    expect(state.projects.size).toBe(0)
    // 之后用户主动保存只写一次，且写入的是修正后的货号
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    expect(Array.from(state.projects.values())[0].design.products[0].sku).toBe('UP-04')
    expect(state.calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('货号与商品名错误互不清除：只清各自字段刚修对的旧错误', async () => {
    const { container } = await openCatalogIntake()
    // 1) 货号报重复错
    let skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'UP-03' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    expect(await screen.findByText('货号「UP-03」已被另一款商品使用，请换一个')).toBeTruthy()
    // 2) 修对商品名并确认：不是本字段的错误，货号红字仍在
    let nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '商品一 · 改名' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('商品一 · 改名'),
    )
    expect(container.querySelectorAll('.loft-product-pick')[0].textContent).toContain('商品一 · 改名')
    expect(screen.getByText('货号「UP-03」已被另一款商品使用，请换一个')).toBeTruthy()
    // 3) 修对货号：只清货号旧错误，商品名修改保留
    skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'UP-05' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    await waitFor(() =>
      expect(screen.queryByText('货号「UP-03」已被另一款商品使用，请换一个')).toBeNull(),
    )
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('商品一 · 改名')
    expect(container.querySelectorAll('.loft-product-pick')[0].textContent).toContain('UP-05')
    // 4) 商品名为空报错；此时修对货号不应清掉商品名错误
    nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '   ' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    expect(await screen.findByText('商品名称不能为空')).toBeTruthy()
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('商品一 · 改名')
    skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'UP-06' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    expect(screen.getByText('商品名称不能为空')).toBeTruthy()
    // 5) 修对商品名：清掉旧错误，货号修改保留
    nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '商品一 · 再改名' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByText('商品名称不能为空')).toBeNull())
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('商品一 · 再改名')
    expect(container.querySelectorAll('.loft-product-pick')[0].textContent).toContain('UP-06')
    expect(writes()).toHaveLength(0)
  })

  it('摄影棚名称空值报错后修对确认只清该旧错误并更新名称，不触发额外写入', async () => {
    const { container } = await openCatalogIntake()
    let nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '   ' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    expect(await screen.findByText('摄影棚名称不能为空')).toBeTruthy()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('商品中心 · 摄影棚')
    expect(container.querySelector('.loft-alert.is-error')).toBeTruthy()
    nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '商品中心 · 新名称' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByText('摄影棚名称不能为空')).toBeNull())
    expect(container.querySelector('.loft-alert.is-error')).toBeNull()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('商品中心 · 新名称')
    expect(writes()).toHaveLength(0)
    // 用户主动保存时才写入一次新名称
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    expect(Array.from(state.projects.values())[0].design.name).toBe('商品中心 · 新名称')
    expect(state.calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('字段修对不会清掉真实保存失败或版本冲突，也不引起额外写入', async () => {
    await openCatalogIntake()
    // 先保存 V1
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    const puts = () => state.calls.filter((call) => call.method === 'PUT')
    expect(puts()).toHaveLength(1)
    // 真实保存失败
    state.failNextSave = { status: 500, code: 'SERVER_ERROR', message: '保存失败，请稍后重试' }
    let productName = screen.getByLabelText('商品名称') as HTMLInputElement
    productName.focus()
    fireEvent.change(productName, { target: { value: '商品一 · 待保存' } })
    fireEvent.keyDown(productName, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    expect(await screen.findByText('保存失败，请稍后重试')).toBeTruthy()
    expect(puts()).toHaveLength(2)
    // 修对摄影棚名称与货号：真实保存失败红字必须保留，也不额外 PUT
    const studioName = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    studioName.focus()
    fireEvent.change(studioName, { target: { value: '商品中心 · 摄影棚改' } })
    fireEvent.keyDown(studioName, { key: 'Enter' })
    expect(screen.getByText('保存失败，请稍后重试')).toBeTruthy()
    const skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'UP-04' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    expect(screen.getByText('保存失败，请稍后重试')).toBeTruthy()
    expect(puts()).toHaveLength(2)
    // 关闭保存失败提示，随后触发版本冲突
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    state.failNextSave = {
      status: 409,
      code: 'LOFT_CHECK',
      message: '摄影棚项目已在其他窗口更新，请重新打开核对后再保存',
    }
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    expect(await screen.findByText('摄影棚已在其他窗口保存了新版本')).toBeTruthy()
    expect(screen.getByText('摄影棚项目已在其他窗口更新，请重新打开核对后再保存')).toBeTruthy()
    expect(puts()).toHaveLength(3)
    // 修对商品名不得清除冲突或冲突错误，也不额外写入
    productName = screen.getByLabelText('商品名称') as HTMLInputElement
    productName.focus()
    fireEvent.change(productName, { target: { value: '商品一 · 冲突后' } })
    fireEvent.keyDown(productName, { key: 'Enter' })
    expect(screen.getByText('摄影棚已在其他窗口保存了新版本')).toBeTruthy()
    expect(screen.getByText('摄影棚项目已在其他窗口更新，请重新打开核对后再保存')).toBeTruthy()
    expect(puts()).toHaveLength(3)
    // 服务端仍保持 V1 原样
    expect(state.projects.get(Array.from(state.projects.keys())[0])!.design.name).toBe(
      '商品中心 · 摄影棚',
    )
  })
})

describe('交付面板状态准确性', () => {
  const panelOf = (container: HTMLElement) =>
    container.querySelector('.loft-panel-deliver') as HTMLElement
  const packsPosts = () =>
    state.calls.filter((call) => call.url.endsWith('/packs') && call.method === 'POST')
  const puts = () => state.calls.filter((call) => call.method === 'PUT')

  it('无变动且无待审：补发按钮禁用并显示「暂无变化，无需补发」，不显示移除 0', async () => {
    const { container } = await approveAllAndFullPack()
    const panel = panelOf(container)
    const delta = (await within(panel).findByRole('button', {
      name: '暂无变化，无需补发',
    })) as HTMLButtonElement
    expect(delta.disabled).toBe(true)
    expect(within(panel).queryByRole('button', { name: /补发移除（0 项）/ })).toBeNull()
    expect(panel.textContent).not.toContain('补发移除（0 项）')
    expect(within(panel).getByText('当前成片与上一包一致，没有需要补发的画面或移除项。')).toBeTruthy()
    // 旧包与重下入口保留；完整包按钮仍可按需生成
    expect(within(panel).getByRole('button', { name: /重新下载 V\d+ 交付包/ })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: /下载 ZIP（含清单与替换说明）/ })).toBeTruthy()
    expect(
      (within(panel).getByRole('button', { name: /保存完整包（40 张 JPEG）/ }) as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(state.projects.get(PRACTICE_UID)!.packs).toHaveLength(1)
  })

  it('有上次包时改图未审：只提示待审后核对变化，不保证沿用、不显示移除 0 或原包一致', async () => {
    const { container } = await approveAllAndFullPack()
    const project = () => state.projects.get(PRACTICE_UID)!
    const packsBefore = project().packs.length
    const postsBefore = packsPosts().length
    const revBefore = project().revision
    // 回到编辑改当前一张的姿势（未保存也未审）
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    await screen.findByTestId('fake-stage')
    fireEvent.click(screen.getByRole('button', { name: '假画布调整姿势' }))
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    let panel = panelOf(container)
    const delta = (await within(panel).findByRole('button', {
      name: '待审后核对变化',
    })) as HTMLButtonElement
    expect(delta.disabled).toBe(true)
    let note = panel.querySelector('.loft-panel-note')!.textContent || ''
    expect(note).toContain('还有 1 张画面待审，全部通过后再核对补发变化。')
    expect(note).not.toContain('沿用')
    expect(note).not.toContain('移除')
    expect(note).not.toContain('一致')
    expect(within(panel).queryByRole('button', { name: /补发移除（0 项）/ })).toBeNull()
    expect(panel.textContent).not.toContain('补发移除（0 项）')
    expect(
      (within(panel).getByRole('button', { name: /保存完整包（40 张 JPEG）/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // 此时即使点打包也不会新增请求或包
    fireEvent.click(delta)
    expect(project().packs).toHaveLength(packsBefore)
    expect(packsPosts()).toHaveLength(postsBefore)
    // 保存改动但不复审：服务端按新画面去掉该张审批，交付面板仍为待审状态
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(project().revision).toBe(revBefore + 1))
    expect(Object.keys(project().approved)).toHaveLength(39)
    await waitFor(() => {
      panel = panelOf(container)
      const button = within(panel).queryByRole('button', {
        name: '待审后核对变化',
      }) as HTMLButtonElement | null
      expect(button?.disabled).toBe(true)
    })
    note = panel.querySelector('.loft-panel-note')!.textContent || ''
    expect(note).toContain('还有 1 张画面待审，全部通过后再核对补发变化。')
    expect(note).not.toContain('一致')
    // 复审这一张后才变成实际补发 1 张
    fireEvent.click(within(panel).getByRole('button', { name: '去审批' }))
    const oneButton = await screen.findByRole('button', { name: /通过无提醒的 1 张/ })
    await waitFor(() => expect((oneButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(oneButton)
    await waitFor(() => expect(Object.keys(project().approved)).toHaveLength(40))
    panel = panelOf(container)
    const readyDelta = (await within(panel).findByRole('button', {
      name: '补发变化（1 张）',
    })) as HTMLButtonElement
    expect(readyDelta.disabled).toBe(false)
    expect(project().packs).toHaveLength(packsBefore)
  })

  it('已交付商品改货号/商品名未保存：提示可能改变交付文件名与保存并核对，保存前禁止打包', async () => {
    const { container } = await approveAllAndFullPack()
    const project = () => state.projects.get(PRACTICE_UID)!
    const packsBefore = project().packs.length
    const postsBefore = packsPosts().length
    // 回到商品面板修改已交付单品的货号 + 商品名（只改本地，未保存）
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    await screen.findByTestId('fake-stage')
    const skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'LFT-01-NEW' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    await waitFor(() =>
      expect((screen.getByLabelText('货号') as HTMLInputElement).value).toBe('LFT-01-NEW'),
    )
    const nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '山雾香氛 · 新' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('山雾香氛 · 新'),
    )
    expect(screen.getByText('有未保存的修改')).toBeTruthy()
    const putsBefore = puts().length
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const panel = panelOf(container)
    await waitFor(() => expect(panel.textContent).toContain('可能改变交付文件名'))
    expect(panel.textContent).toContain('货号「LFT-01」→「LFT-01-NEW」')
    expect(panel.textContent).toContain('商品名「山雾香氛」→「山雾香氛 · 新」')
    expect(panel.textContent).toContain('可能改变交付文件名。先保存，核对需要复审的图片。')
    expect(panel.textContent).not.toContain('服务端')
    expect(panel.textContent).not.toContain('断言')
    const note = panel.querySelector('.loft-panel-note')!.textContent || ''
    expect(note).toBe('核对后再打包，之前的交付包会保留。')
    expect(note).not.toContain('可能改变交付文件名')
    const saveCheck = within(panel).getByRole('button', { name: '保存并核对' }) as HTMLButtonElement
    expect(saveCheck.disabled).toBe(false)
    const blockedDelta = within(panel).getByRole('button', {
      name: '先保存名称/货号后核对补发',
    }) as HTMLButtonElement
    const fullButton = within(panel).getByRole('button', {
      name: /保存完整包（40 张 JPEG）/,
    }) as HTMLButtonElement
    expect(blockedDelta.disabled).toBe(true)
    expect(fullButton.disabled).toBe(true)
    expect(within(panel).queryByRole('button', { name: /补发移除（0 项）/ })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '暂无变化，无需补发' })).toBeNull()
    // 保存前点禁用的打包按钮不会打包或写服务端
    fireEvent.click(blockedDelta)
    fireEvent.click(fullButton)
    expect(puts()).toHaveLength(putsBefore)
    expect(packsPosts()).toHaveLength(postsBefore)
    expect(project().packs).toHaveLength(packsBefore)
    // 一键保存并核对：只保存一次，不自动打包；保存后按服务端返回状态重新显示
    fireEvent.click(saveCheck)
    await waitFor(() => expect(puts().length).toBe(putsBefore + 1))
    await waitFor(() =>
      expect(project().design.products[0].sku).toBe('LFT-01-NEW'),
    )
    expect(project().design.products[0].name).toBe('山雾香氛 · 新')
    expect(project().packs).toHaveLength(packsBefore)
    expect(packsPosts()).toHaveLength(postsBefore)
    await waitFor(() => expect(panel.textContent).not.toContain('可能改变交付文件名'))
    // 服务端保存后 approvals 仍为 40，此时才是暂无变化
    expect(Object.keys(project().approved)).toHaveLength(40)
    const noop = (await within(panel).findByRole('button', {
      name: '暂无变化，无需补发',
    })) as HTMLButtonElement
    expect(noop.disabled).toBe(true)
    expect((within(panel).getByRole('button', { name: /保存完整包（40 张 JPEG）/ }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(panel).getByText('当前成片与上一包一致，没有需要补发的画面或移除项。')).toBeTruthy()
    // 旧包和重下保持可用
    expect(within(panel).getByRole('button', { name: /重新下载 V\d+ 交付包/ })).toBeTruthy()
  })

  it('保存并核对失败时保留名称/货号提示和打包禁令，不产生额外写入；重试成功才解除', async () => {
    const { container } = await approveAllAndFullPack()
    const project = () => state.projects.get(PRACTICE_UID)!
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    await screen.findByTestId('fake-stage')
    const skuInput = screen.getByLabelText('货号') as HTMLInputElement
    skuInput.focus()
    fireEvent.change(skuInput, { target: { value: 'LFT-01-FAIL' } })
    fireEvent.keyDown(skuInput, { key: 'Enter' })
    await waitFor(() =>
      expect((screen.getByLabelText('货号') as HTMLInputElement).value).toBe('LFT-01-FAIL'),
    )
    const putsBefore = puts().length
    const packsBefore = project().packs.length
    const postsBefore = packsPosts().length
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const panel = panelOf(container)
    await waitFor(() => expect(panel.textContent).toContain('可能改变交付文件名'))
    state.failNextSave = { status: 500, code: 'SERVER_ERROR', message: '保存失败，请稍后重试' }
    fireEvent.click(within(panel).getByRole('button', { name: '保存并核对' }))
    expect(await screen.findByText('保存失败，请稍后重试')).toBeTruthy()
    await waitFor(() => expect(puts().length).toBe(putsBefore + 1))
    expect(panel.textContent).toContain('可能改变交付文件名')
    expect(
      (within(panel).getByRole('button', { name: '先保存名称/货号后核对补发' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(
      (within(panel).getByRole('button', { name: /保存完整包（40 张 JPEG）/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(packsPosts()).toHaveLength(postsBefore)
    expect(project().packs).toHaveLength(packsBefore)
    expect(project().design.products[0].sku).toBe('LFT-01')
    // 关闭失败提示后重试保存成功，提示解除
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    fireEvent.click(within(panel).getByRole('button', { name: '保存并核对' }))
    await waitFor(() => expect(puts().length).toBe(putsBefore + 2))
    await waitFor(() => expect(panel.textContent).not.toContain('可能改变交付文件名'))
    expect(project().design.products[0].sku).toBe('LFT-01-FAIL')
    expect(
      (within(panel).getByRole('button', { name: '暂无变化，无需补发' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(packsPosts()).toHaveLength(postsBefore)
  })

  it('名称修改保存后以服务端返回的 approvals 为准：少通过一张则进入待审而非暂无变化', async () => {
    const { container } = await approveAllAndFullPack()
    const project = () => state.projects.get(PRACTICE_UID)!
    fireEvent.click(screen.getByRole('button', { name: /回到编辑/ }))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    await screen.findByTestId('fake-stage')
    const nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    nameInput.focus()
    fireEvent.change(nameInput, { target: { value: '山雾香氛 · 服务端审批' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe(
        '山雾香氛 · 服务端审批',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const panel = panelOf(container)
    await waitFor(() => expect(panel.textContent).toContain('可能改变交付文件名'))
    const revBefore = project().revision
    state.saveDropsApproval = true
    fireEvent.click(within(panel).getByRole('button', { name: '保存并核对' }))
    await waitFor(() => expect(project().revision).toBe(revBefore + 1))
    // 服务端返回 39 个 approvals，前端必须按返回值显示待审
    expect(Object.keys(project().approved)).toHaveLength(39)
    await waitFor(() => expect(panel.textContent).not.toContain('可能改变交付文件名'))
    expect(panel.textContent).toContain('待审 1')
    const delta = (await within(panel).findByRole('button', {
      name: '待审后核对变化',
    })) as HTMLButtonElement
    expect(delta.disabled).toBe(true)
    expect(within(panel).queryByRole('button', { name: '暂无变化，无需补发' })).toBeNull()
    const note = panel.querySelector('.loft-panel-note')!.textContent || ''
    expect(note).toContain('还有 1 张画面待审，全部通过后再核对补发变化。')
    expect(note).not.toContain('一致')
    expect(project().packs).toHaveLength(1)
    expect(within(panel).getByRole('button', { name: /重新下载 V\d+ 交付包/ })).toBeTruthy()
  })

  it('未打包的试拍流程保持原样：不出现补发按钮或暂无变化提示，完整包仍受试拍展开约束', async () => {
    const { container } = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '交付' }))
    const panel = panelOf(container)
    expect(panel.textContent).toContain('还未确认试样')
    expect(within(panel).queryByRole('button', { name: /补发/ })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '暂无变化，无需补发' })).toBeNull()
    expect(within(panel).queryByText(/可能改变交付文件名/)).toBeNull()
    const full = within(panel).getByRole('button', {
      name: /保存完整包（6 张 JPEG）/,
    }) as HTMLButtonElement
    expect(full.disabled).toBe(true)
    expect(within(panel).getByText('还没有交付包。完成审批后点上方「保存完整包」。')).toBeTruthy()
    expect(panel.textContent).toContain('可用表格打开的清单')
    expect(panel.textContent).not.toContain('UTF-8 BOM')
    expect(panel.textContent).not.toContain('CSV')
  })
})

describe('草稿版本冲突门与离线恢复', () => {
  it('干净旧草稿遇到服务器新版时打开新版；脏草稿冲突时锁定并保留草稿', async () => {
    const serverDesign = { ...exampleDesignForServer(), name: '服务器新版' }
    const server = makeServerProjectState(serverDesign, 3)
    const baseDesign = { ...serverDesign, name: '旧版本' }
    const draftDesign = { ...serverDesign, name: '本机脏草稿' }
    const put = (id: string, design: Design, baseRevision: number, savedFp: string, dirty: boolean) =>
      localStorage.setItem(
        'mira.loft.draft.v1.' + id,
        JSON.stringify({
          id,
          design,
          baseRevision,
          updatedAt: '2026-12-29T10:05:00Z',
          savedAt: server.updated,
          savedFingerprint: savedFp,
          dirty,
        }),
      )
    // 干净旧草稿：直接打开服务器新版
    const cleanUid = id32(901)
    state.projects.set(cleanUid, projectFromState(cleanUid, server))
    state.projects.get(cleanUid)!.revision = 3
    put(cleanUid, baseDesign, 1, designFingerprint(baseDesign), false)
    history.replaceState(null, '', '/?home=loft&project=' + cleanUid)
    const clean = render(<LoftApp s={studioMock()} />)
    await screen.findByTestId('fake-stage')
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('服务器新版')
    expect(screen.queryByText('本机草稿基于旧版本')).toBeNull()
    clean.unmount()
    // 脏旧草稿：进入冲突门，服务器不被改写
    const conflictUid = id32(902)
    state.projects.set(conflictUid, projectFromState(conflictUid, server))
    state.projects.get(conflictUid)!.revision = 3
    put(conflictUid, draftDesign, 1, designFingerprint(baseDesign), true)
    history.replaceState(null, '', '/?home=loft&project=' + conflictUid)
    const conflicted = render(<LoftApp s={studioMock()} />)
    expect(await screen.findByText('本机草稿基于旧版本，尚未载入')).toBeTruthy()
    const conflictCard = document.querySelector('.loft-conflict-card') as HTMLElement
    expect(conflictCard.textContent).toContain('本机已保存 V3，这份草稿从 V1 开始编辑。')
    expect(conflictCard.textContent).toContain(
      '打开 V3 会保留草稿备份，也可以把草稿另存为新摄影棚。',
    )
    expect(conflictCard.textContent).not.toContain('服务器')
    expect(screen.queryByTestId('fake-stage')).toBeNull()
    expect(state.projects.get(conflictUid)!.design.name).toBe('服务器新版')
    expect(
      state.calls.filter((call) => call.method === 'PUT' && call.url.includes(conflictUid)),
    ).toHaveLength(0)
    // 明确选择打开已保存的版本：草稿另存备份
    fireEvent.click(screen.getByRole('button', { name: /打开已保存的版本 V3/ }))
    await screen.findByTestId('fake-stage')
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('服务器新版')
    expect(readBackup(conflictUid)?.design.name).toBe('本机脏草稿')
    expect(readDraft(conflictUid)?.design.name ?? null).not.toBe('本机脏草稿')
    expect(state.projects.get(conflictUid)!.design.name).toBe('服务器新版')
    conflicted.unmount()
  })

  it('冲突时选择把本机草稿另存为新摄影棚：原服务器稿不变', async () => {
    const serverDesign = { ...exampleDesignForServer(), name: '服务器新版' }
    const server = makeServerProjectState(serverDesign, 4)
    const draftDesign = { ...serverDesign, name: '我的本机草稿' }
    const uid = id32(903)
    state.projects.set(uid, projectFromState(uid, server))
    state.projects.get(uid)!.revision = 4
    localStorage.setItem(
      'mira.loft.draft.v1.' + uid,
      JSON.stringify({
        id: uid,
        design: draftDesign,
        baseRevision: 2,
        updatedAt: '2026-12-29T10:05:00Z',
        savedAt: server.updated,
        savedFingerprint: h64('old-fp'),
        dirty: true,
      }),
    )
    history.replaceState(null, '', '/?home=loft&project=' + uid)
    render(<LoftApp s={studioMock()} />)
    expect(await screen.findByText('本机草稿基于旧版本，尚未载入')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /把草稿另存为新摄影棚/ }))
    await screen.findByTestId('fake-stage')
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('我的本机草稿')
    const newUid = new URLSearchParams(location.search).get('project')!
    expect(newUid).not.toBe(uid)
    expect(state.projects.get(uid)!.design.name).toBe('服务器新版')
    expect(readBackup(uid)?.design.name).toBe('我的本机草稿')
    expect(readDraft(newUid)?.design.name).toBe('我的本机草稿')
    // 保存到新摄影棚，不影响原项目
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.has(newUid)).toBe(true))
    expect(state.projects.get(newUid)!.design.name).toBe('我的本机草稿')
    expect(state.projects.get(uid)!.design.name).toBe('服务器新版')
  })

  it('离线打开草稿后重连：保存遇到更新版本必须显式选择，不自动覆盖', async () => {
    // 先打开练习生成 V1 并改名保存 V2（服务器端）
    const { container } = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V1')
    const nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '服务器 V2' } })
    fireEvent.blur(nameInput)
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V2')
    // 保存一份离线草稿（基于 V1 的脏修改），模拟服务断开后重开
    localStorage.setItem(
      'mira.loft.draft.v1.' + PRACTICE_UID,
      JSON.stringify({
        id: PRACTICE_UID,
        design: { ...state.projects.get(PRACTICE_UID)!.design, name: '离线草稿' },
        baseRevision: 1,
        updatedAt: '2026-12-29T10:05:00Z',
        savedAt: '',
        savedFingerprint: h64('v1-fp'),
        dirty: true,
      }),
    )
    container.remove()
    history.replaceState(null, '', '/?home=loft&project=' + PRACTICE_UID)
    // 冲突门出现，不自动 PUT
    render(<LoftApp s={studioMock()} />)
    expect(await screen.findByText('本机草稿基于旧版本，尚未载入')).toBeTruthy()
    expect((state.calls.filter((call) => call.method === 'PUT')).length).toBe(2)
    expect(state.projects.get(PRACTICE_UID)!.design.name).toBe('服务器 V2')
  })
})

  it('离线打开草稿后重连：保存收到冲突提示且不自动覆盖，明确选择才另存新版本', async () => {
    const uid = id32(910)
    const serverDesign = { ...exampleDesignForServer(), name: '服务器新版' }
    const baseDesign = { ...exampleDesignForServer(), name: '旧版' }
    const draftDesign = { ...exampleDesignForServer(), name: '离线草稿' }
    const server = makeServerProjectState(serverDesign, 2)
    const project = projectFromState(uid, server)
    project.revision = 2
    project.history[2] = { ...server, id: uid }
    state.projects.set(uid, project)
    localStorage.setItem(
      'mira.loft.draft.v1.' + uid,
      JSON.stringify({
        id: uid,
        design: draftDesign,
        baseRevision: 1,
        updatedAt: '2026-12-29T10:05:00Z',
        savedAt: '',
        savedFingerprint: designFingerprint(baseDesign),
        dirty: true,
      }),
    )
    state.offline = true
    history.replaceState(null, '', '/?home=loft&project=' + uid)
    render(<LoftApp s={studioMock()} />)
    await screen.findByTestId('fake-stage')
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('离线草稿')
    expect(document.querySelector('.loft-warning-bar')?.textContent).toContain('本机服务暂时无法连接')
    // 重连后点击保存：不自动覆盖，服务端保持服务器新版
    state.offline = false
    const putsBefore = state.calls.filter((call) => call.method === 'PUT').length
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    expect(await screen.findByText('摄影棚已在其他窗口保存了新版本')).toBeTruthy()
    expect(state.projects.get(uid)!.design.name).toBe('服务器新版')
    expect(state.calls.filter((call) => call.method === 'PUT').length).toBe(putsBefore + 1)
    // 用户明确选择另存为新版本后才写入
    fireEvent.click(screen.getByRole('button', { name: /用本机草稿保存为新版本/ }))
    expect(await screen.findByText('已保存 V3')).toBeTruthy()
    expect(state.projects.get(uid)!.design.name).toBe('离线草稿')
    expect(state.projects.get(uid)!.history[2].design.name).toBe('服务器新版')
  })

function exampleDesignForServer(): Design {
  const product = (index: number, shape: 'tall' | 'jar' | 'box') => ({
    id: id32(index),
    sku: 'S-' + index,
    name: '商品' + index,
    image: h64('img' + index),
    original: h64('orig' + index),
    shape,
    unit: null,
    stamp: '测试',
    protect: null,
  })
  const scene = {
    background: h64('bg'),
    overlay: h64('pine'),
    overlayBox: { x: 0.542, y: 0.67, w: 0.66, h: 0.44 },
    strokes: [],
    light: -0.66,
    shade: 0.89,
    soft: 0.55,
    length: 0.61,
    frames: {
      sq: {
        floor: 0.815,
        head: 0.16,
        left: 0.08,
        right: 0.92,
        poses: {
          tall: { x: 0.468, y: 0, s: 0.925 },
          jar: { x: 0.468, y: 0, s: 0.675 },
          box: { x: 0.468, y: 0, s: 0.747 },
        },
      },
      pt: {
        floor: 0.815,
        head: 0.18,
        left: 0.08,
        right: 0.92,
        poses: {
          tall: { x: 0.468, y: 0, s: 0.94 },
          jar: { x: 0.468, y: 0, s: 0.75 },
          box: { x: 0.468, y: 0, s: 0.71 },
        },
      },
    },
  }
  const products = [product(1, 'tall'), product(2, 'jar'), product(3, 'box')]
  return {
    name: '服务器稿',
    scene,
    products,
    overrides: {},
    samples: products.map((p) => p.id),
    expanded: false,
    libraryId: null,
    libraryRevision: 0,
  }
}

function makeServerProjectState(design: Design, revision: number): LoftState {
  return {
    id: id32(1),
    revision,
    updated: '2026-12-29T10:00:00Z',
    design,
    signatures: signaturesOf(design),
    approved: {},
    changed: Object.keys(signaturesOf(design)),
    last: null,
  }
}

function projectFromState(uid: string, stateValue: LoftState): ServerProject {
  return {
    id: uid,
    revision: stateValue.revision,
    updated: stateValue.updated,
    design: stateValue.design,
    signatures: stateValue.signatures,
    approved: {},
    last: null,
    packs: [],
    history: { [stateValue.revision]: { ...stateValue, id: uid } },
  }
}

describe('共享布景确认、场景库 V1/V2', () => {
  it('改共享布景先列影响并确认；场景库版本互不改写旧稿', async () => {
    await openPractice()
    const stage = () => screen.getByTestId('fake-stage')
    const initialLight = stage().getAttribute('data-light')!
    const round2 = (value: number) => String(Math.round(value * 100) / 100)
    const afterFirst = round2(Number(initialLight) + 0.3)
    const afterSecond = round2(Number(afterFirst) + 0.3)
    fireEvent.click(screen.getByRole('button', { name: '假画布调整光向' }))
    let dialog = await screen.findByRole('dialog', { name: '应用到共享布景' })
    expect(within(dialog).getByText(/将变动 6 张/)).toBeTruthy()
    expect(within(dialog).getByText('光向')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /取消，不改动/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(stage().getAttribute('data-light')).toBe(initialLight)
    fireEvent.click(screen.getByRole('button', { name: '假画布调整光向' }))
    dialog = await screen.findByRole('dialog', { name: '应用到共享布景' })
    fireEvent.click(within(dialog).getByRole('button', { name: /确认应用共享布景/ }))
    await waitFor(() => expect(stage().getAttribute('data-light')).toBe(afterFirst))
    fireEvent.click(screen.getByRole('button', { name: '场景库' }))
    const nameInput = (await screen.findByLabelText('场景库名称')) as HTMLInputElement
    expect(nameInput.value).toBe('窗边石台 · 试用')
    fireEvent.change(nameInput, { target: { value: '窗边石台' } })
    fireEvent.click(screen.getByRole('button', { name: /保存为场景库 V1/ }))
    await waitFor(() => expect(state.kits.size).toBe(1))
    const kit = Array.from(state.kits.values())[0]
    expect(kit.revision).toBe(1)
    expect(Object.keys(kit).sort()).toEqual(['history', 'id', 'name', 'revision', 'scene', 'updated'])
    expect('products' in (kit.scene as unknown as Record<string, unknown>)).toBe(false)
    await waitFor(() => expect(state.projects.get(PRACTICE_UID)?.design.libraryRevision).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    fireEvent.click(screen.getByRole('button', { name: '假画布调整光向' }))
    dialog = await screen.findByRole('dialog', { name: '应用到共享布景' })
    fireEvent.click(within(dialog).getByRole('button', { name: /确认应用共享布景/ }))
    await waitFor(() => expect(stage().getAttribute('data-light')).toBe(afterSecond))
    fireEvent.click(screen.getByRole('button', { name: '场景库' }))
    const versionButton = await screen.findByRole('button', { name: /存为新版本 V2/ })
    fireEvent.click(versionButton)
    await waitFor(() => expect(kit.revision).toBe(2))
    await waitFor(() => expect(state.projects.get(PRACTICE_UID)?.design.libraryRevision).toBe(2))
    expect(kit.history[1].scene.light).toBe(Number(afterFirst))
    expect(kit.history[2].scene.light).toBe(Number(afterSecond))
    fireEvent.click(await screen.findByRole('button', { name: '载入 窗边石台 V1' }))
    dialog = await screen.findByRole('dialog', { name: '载入场景库「窗边石台」V1' })
    expect(within(dialog).getByText(/将变动 6 张/)).toBeTruthy()
    // 预览生成完成前「确认应用共享布景」保持禁用；等它真正可用再点，避免点空
    await waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: /确认应用共享布景/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: /确认应用共享布景/ }))
    // 确认后等对话框关闭，并确认 V1 旧布景确实已应用，再切换面板
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(stage().getAttribute('data-light')).toBe(afterFirst))
    fireEvent.click(screen.getByRole('button', { name: '商品' }))
    expect(stage().getAttribute('data-light')).toBe(afterFirst)
    fireEvent.click(screen.getByRole('button', { name: '场景库' }))
    // 当前摄影棚仍绑定 V1，并提示存在更新的 V2
    expect(await screen.findByText('已关联 · V1')).toBeTruthy()
    expect(await screen.findByText('场景库有新版本 V2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /查看更新对照/ }))
    dialog = await screen.findByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    fireEvent.click(within(dialog).getByRole('button', { name: /取消，不改动/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('场景库有新版本 V2')).toBeTruthy()
    // 取消 V2 后仍保留 V1，不误改当前绑定或布景
    expect(screen.getByText('已关联 · V1')).toBeTruthy()
    expect(stage().getAttribute('data-light')).toBe(afterFirst)
  })
})

describe('指令解析、范围与在线确认', () => {
  it('原始需求实测：默认只改这张不越权，明确切换整套场景后才按方图/竖版分别生效', async () => {
    const { container } = await openPractice()
    const intent = screen.getByLabelText('摆放指令') as HTMLTextAreaElement
    const text =
      '用这张窗边石台照片，光从左上来。让右下角的松枝挡住一点瓶底，别挡标签。方图居中，竖版上方留标题。先试高瓶、矮罐和礼盒，已经通过的白底主图别动。'
    fireEvent.change(intent, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    await within(preview).findByText(/可选在线解析：测试模型 · 预计 ¥0\.0100/)
    // 识别项按分画幅展示，不误显示单一画幅/单一外形
    expect(within(preview).getByText('光向：左侧来光')).toBeTruthy()
    expect(within(preview).getByText('水平摆放（方图 1:1）：水平居中')).toBeTruthy()
    expect(within(preview).getByText('上方留白（竖版 3:4）：留出标题空间')).toBeTruthy()
    expect(within(preview).queryByText(/画幅：/)).toBeNull()
    expect(within(preview).queryByText(/外形：/)).toBeNull()
    // 未解析项与保留项明确提示手动
    expect(within(preview).getByText(/前景素材的位置、遮挡或画笔需要/)).toBeTruthy()
    expect(within(preview).getByText(/标签保护区需要/)).toBeTruthy()
    expect(within(preview).getByText(/已经通过的原始主图/)).toBeTruthy()
    // 默认「只改这张」：预告只改当前 1 张，且明确提示竖版留白需要整套场景，不能悄悄扩大
    expect(within(preview).getByText(/当前 6 张：将变动 1 张，保留 5 张/)).toBeTruthy()
    expect(within(preview).getByText(/确认试样后其余 34 张：将变动 0 张，保留 34 张/)).toBeTruthy()
    expect(within(preview).getByRole('alert').textContent).toContain('以下要求需要切换到「整套场景」')
    expect(within(preview).getByRole('alert').textContent).toContain('竖版 3:4 上方留白')
    expect(within(preview).getByText(/已经是左侧来光，光向保持不变/)).toBeTruthy()
    expect(within(preview).queryByText(/光向：左侧来光 → 左侧来光/)).toBeNull()
    // 不显示旧的冗长重复说明
    expect(within(preview).queryByText(/各自只按对应画幅生效/)).toBeNull()
    // 确认与取消常显；需先切换整套场景，应用按钮才可用
    expect((within(preview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(true)
    // 一键在预览内明确切换整套场景重新计算，原输入保留
    fireEvent.click(within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }))
    await waitFor(() =>
      expect(within(preview).getByText(/当前 6 张：将变动 6 张，保留 0 张/)).toBeTruthy(),
    )
    expect(within(preview).getByText(/确认试样后其余 34 张：将变动 34 张，保留 0 张/)).toBeTruthy()
    expect(within(preview).queryByText(/以下要求需要切换到/)).toBeNull()
    expect((within(preview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(false)
    expect(intent.value).toBe(text)
    const scopeGroup = screen.getByRole('group', { name: '修改范围' })
    expect(within(scopeGroup).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(
      screen.getByText(
        /已应用建议：当前 6 张变动 6 张、保留 0 张；确认试样后其余 34 张：变动 34 张、保留 0 张/,
      ),
    ).toBeTruthy()
    const stage = screen.getByTestId('fake-stage')
    // 方图：居中生效，留白保持 16%；光向保持原照度 -0.66
    expect(stage.getAttribute('data-format')).toBe('sq')
    expect(stage.getAttribute('data-light')).toBe('-0.66')
    expect(Number(stage.getAttribute('data-pose-x'))).toBeCloseTo(0.5, 3)
    expect(stage.getAttribute('data-head')).toBe('0.16')
    // 切到竖版：留白升到 24%，水平位置保持原默认（未被方图居中影响）
    fireEvent.click(screen.getByRole('button', { name: '假画布换画幅' }))
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-format')).toBe('pt'))
    expect(screen.getByTestId('fake-stage').getAttribute('data-head')).toBe('0.24')
    expect(Number(screen.getByTestId('fake-stage').getAttribute('data-pose-x'))).toBeCloseTo(0.468, 3)
  })

  it('默认只改这张（含方图居中）只改当前格；同类只改当前类并传给其余 17 款', async () => {
    const { container } = await openPractice()
    const stage = () => screen.getByTestId('fake-stage')
    const solve = async (text: string) => {
      fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
      const preview = await screen.findByRole('region', { name: '指令建议预览' })
      await within(preview).findByText(/可选在线解析/)
      return preview
    }
    // 1) 默认只改这张：即使输入“方图居中”，也只覆盖当前槽位，不改共享方图摆法
    let preview = await solve('方图居中')
    expect(within(preview).getByText(/当前 6 张：将变动 1 张，保留 5 张/)).toBeTruthy()
    expect(within(preview).getByText(/确认试样后其余 34 张：将变动 0 张，保留 34 张/)).toBeTruthy()
    expect(within(preview).queryByRole('alert')).toBeNull()
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(
      screen.getByText(/已应用建议：当前 6 张变动 1 张、保留 5 张；确认试样后其余 34 张：变动 0 张、保留 34 张/),
    ).toBeTruthy()
    expect(stage().getAttribute('data-pose-x')).toBe('0.5')
    // 切到另一款：不受当前单张覆盖影响（共享方图摆法仍是原值 .468）
    const picks = container.querySelectorAll<HTMLButtonElement>('.loft-product-pick')
    fireEvent.click(picks[1])
    await waitFor(() => expect(stage().getAttribute('data-product')).toBe('栖木面霜'))
    expect(Number(stage().getAttribute('data-pose-x'))).toBeCloseTo(0.468, 3)
    // 2) 同类商品 + 靠左：只改当前画幅的当前外形，影响当前 1 张与将来同类 6 张
    const scopeGroup = screen.getByRole('group', { name: '修改范围' })
    fireEvent.click(within(scopeGroup).getByRole('button', { name: '同类商品' }))
    preview = await solve('靠左')
    expect(within(preview).getByText(/当前 6 张：将变动 1 张，保留 5 张/)).toBeTruthy()
    expect(within(preview).getByText(/确认试样后其余 34 张：将变动 6 张，保留 28 张/)).toBeTruthy()
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(stage().getAttribute('data-pose-x')).toBe('0.32')
    // 3) 整套场景 + 靠右：当前唯一覆盖（山雾方图）保留，其余 5 张改变，将来 34 张全变
    fireEvent.click(within(scopeGroup).getByRole('button', { name: '整套场景' }))
    preview = await solve('靠右')
    expect(within(preview).getByText(/当前 6 张：将变动 5 张，保留 1 张/)).toBeTruthy()
    expect(within(preview).getByText(/确认试样后其余 34 张：将变动 34 张，保留 0 张/)).toBeTruthy()
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    // 确认试样展开后：04 高瓶保持 .468；05 矮罐沿用同类靠左 .32
    const confirms = await screen.findAllByRole('button', { name: /确认试样 · 展开全部/ })
    fireEvent.click(confirms[confirms.length - 1])
    await waitFor(() => expect(container.querySelectorAll('.loft-sample-toggle')).toHaveLength(20))
    const picksAfter = container.querySelectorAll<HTMLButtonElement>('.loft-product-pick')
    fireEvent.click(picksAfter[3])
    await waitFor(() => expect(stage().getAttribute('data-product')).toBe('绛果香氛'))
    expect(Number(stage().getAttribute('data-pose-x'))).toBeCloseTo(0.468, 3)
    fireEvent.click(picksAfter[4])
    await waitFor(() => expect(stage().getAttribute('data-product')).toBe('青苔面霜'))
    expect(Number(stage().getAttribute('data-pose-x'))).toBeCloseTo(0.32, 3)
  })

  it('同向光 / 无变化不提交；切换整套后取消会恢复原范围；改文字后旧报价与建议禁用', async () => {
    const { container } = await openPractice()
    const scopeGroup = screen.getByRole('group', { name: '修改范围' })
    const putCalls = () =>
      state.calls.filter((call) => call.url.endsWith('/projects/' + PRACTICE_UID) && call.method === 'PUT')
    // 1) 光向属于共享布景：默认只改这张提示整套场景；取消后恢复原范围，不误用预览里切过的范围
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '光从右上来' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    let preview = await screen.findByRole('region', { name: '指令建议预览' })
    await within(preview).findByText(/可选在线解析/)
    expect(within(preview).getByText(/当前 6 张：将变动 0 张，保留 6 张/)).toBeTruthy()
    expect(within(preview).getByRole('alert').textContent).toContain('光向改为右侧来光')
    fireEvent.click(within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }))
    await waitFor(() =>
      expect(within(preview).getByText(/当前 6 张：将变动 6 张，保留 0 张/)).toBeTruthy(),
    )
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(within(scopeGroup).getByRole('button', { name: '只改这张' }).getAttribute('aria-pressed')).toBe('true')
    // 2) 同方向光：没有实际变化，按钮禁用，取消不写入版本
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '光从左边来' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    preview = await screen.findByRole('region', { name: '指令建议预览' })
    expect(await within(preview).findByText(/当前 6 张：将变动 0 张，保留 6 张/)).toBeTruthy()
    expect(within(preview).getByText(/不会改变任何画面/)).toBeTruthy()
    expect((within(preview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(putCalls()).toHaveLength(0)
    // 3) 编辑中改文字：旧建议与旧报价必须标为过期并禁用应用/在线按钮
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '方图居中' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    preview = await screen.findByRole('region', { name: '指令建议预览' })
    await within(preview).findByText(/可选在线解析/)
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '靠左' } })
    expect(within(preview).getByText(/文字已修改，当前建议与报价对应之前的输入/)).toBeTruthy()
    expect((within(preview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(
      (within(preview).getByRole('button', { name: /在线解析（需确认）/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    // 重开预览时已保留输入“靠左”；重新本机解析先按默认只改这张生效
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    preview = await screen.findByRole('region', { name: '指令建议预览' })
    await within(preview).findByText(/可选在线解析/)
    expect(within(preview).queryByText(/文字已修改/)).toBeNull()
    expect(within(preview).getByText(/当前 6 张：将变动 1 张，保留 5 张/)).toBeTruthy()
    expect(within(preview).getAllByText(/靠左对齐/).length).toBeGreaterThan(0)
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
  })

  it('在线报价确认后才发送文字，旧画幅建议不越权；结果按摘要核对', async () => {
    const { container } = await openPractice()
    fireEvent.change(screen.getByLabelText('摆放指令'), {
      target: { value: '光从左边来，竖版上方留白，高瓶居中' },
    })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    const offer = await within(preview).findByText(/可选在线解析：测试模型 · 预计 ¥0\.0100/)
    expect(offer).toBeTruthy()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(0)
    fireEvent.click(within(preview).getByRole('button', { name: /在线解析（需确认）/ }))
    const confirm = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    expect(within(confirm).getByText(/光从左边来，竖版上方留白，高瓶居中/)).toBeTruthy()
    expect(within(confirm).getByText(/确认后发送下方整段文字及固定解析指令/)).toBeTruthy()
    expect(
      within(confirm).getByText(/不会自动附加照片、空景照片、商品档案、价格表或项目文件/),
    ).toBeTruthy()
    expect(within(confirm).getByText(/文字中手输的货号、价格等也会随文字一起发送/)).toBeTruthy()
    expect(within(confirm).queryByText(/不发送图片/)).toBeNull()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(0)
    fireEvent.click(within(confirm).getByRole('button', { name: /确认发送并解析（¥0\.0100）/ }))
    await waitFor(() => expect(state.intents.size).toBe(1))
    const submit = state.calls.find((call) => call.url.endsWith('/intent') && call.method === 'POST')
    expect(submit?.body).toMatchObject({
      text: '光从左边来，竖版上方留白，高瓶居中',
      model: '测试模型',
      estimate: 0.01,
      confirmed: true,
    })
    await within(preview).findByText(/在线解析完成/, undefined, { timeout: 2500 })
    expect(within(preview).getByText(/在线解析建议（已约束到明确要求）/)).toBeTruthy()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    // 竖版留白是共享项，恢复后的建议也仍需确认范围，先切整套场景
    expect(within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ })).toBeTruthy()
    fireEvent.click(within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }))
    await waitFor(() =>
      expect(within(preview).getByRole('button', { name: /应用到布景/ })).toBeTruthy(),
    )
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    const stage = await screen.findByTestId('fake-stage')
    // 光向左本来就是默认方向，不产生微调；高瓶居中与竖版留白生效
    expect(stage.getAttribute('data-light')).toBe('-0.66')
    expect(stage.getAttribute('data-format')).toBe('pt')
    expect(stage.getAttribute('data-product')).toBe('山雾香氛')
    expect(stage.getAttribute('data-head')).toBe('0.24')
    expect(Number(stage.getAttribute('data-pose-x'))).toBeCloseTo(0.5, 3)
  })

  it('在线发送边界文案准确：整段原文含手输货号/价格会随文字发送，不自动附加档案', async () => {
    const { container } = await openPractice()
    const raw = '光从右边来，货号 TEST-99，单价 ¥128'
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: raw } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    const offer = await within(preview).findByRole('button', { name: /在线解析（需确认）/ })
    expect(
      within(preview).getByText(/确认后将发送下方整段文字及固定解析指令/),
    ).toBeTruthy()
    expect(
      within(preview).getByText(/不会自动附加照片、商品档案或项目文件/),
    ).toBeTruthy()
    expect(within(preview).queryByText(/不发送图片、商品、货号或价格/)).toBeNull()
    fireEvent.click(offer)
    const confirm = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    // 原文预览保留整段输入，明确提示手输的货号与价格也会一起发送
    expect(within(confirm).getByText(`「${raw}」`)).toBeTruthy()
    expect(within(confirm).getByText(/整段原样发送；文字中手输的货号、价格等也会随文字一起发送/)).toBeTruthy()
    expect(within(confirm).queryByText(/不发送图片/)).toBeNull()
    fireEvent.click(within(confirm).getByRole('button', { name: /确认发送并解析/ }))
    await waitFor(() => expect(state.intents.size).toBe(1))
    const submit = state.calls.find((call) => call.url.endsWith('/intent') && call.method === 'POST')
    expect((submit!.body as { text: string }).text).toBe(raw)
    await within(preview).findByText(/在线解析完成/, undefined, { timeout: 2500 })
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
  })

  it('在线不可用或文字未识别时仍可用本机建议与手动调整', async () => {
    await openPractice()
    state.quoteAvailable = false
    const scopeGroup = screen.getByRole('group', { name: '修改范围' })
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '光从右边来，矮罐靠右' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    expect(await within(preview).findByText(/在线解析暂不可用/)).toBeTruthy()
    expect(within(preview).queryByRole('button', { name: /在线解析（需确认）/ })).toBeNull()
    // 默认只改这张：光向与矮罐都不在当前高瓶方图授权内，必须提示整套场景
    expect(within(preview).getByText(/当前 6 张：将变动 0 张，保留 6 张/)).toBeTruthy()
    expect(within(preview).getByRole('alert').textContent).toContain('光向改为右侧来光')
    expect(within(preview).getByRole('alert').textContent).toContain('矮罐')
    expect((within(preview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }))
    await waitFor(() =>
      expect(within(preview).getByText(/当前 6 张：将变动 6 张，保留 0 张/)).toBeTruthy(),
    )
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-light')).toBe('0.6'))
    // 未识别说明：保持原样且不能应用；手动选择画幅后可切换查看
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '随便看看这张图' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const blankPreview = await screen.findByRole('region', { name: '指令建议预览' })
    expect(await within(blankPreview).findByText(/没有识别到明确要求/)).toBeTruthy()
    expect(within(blankPreview).getByText(/当前 6 张：将变动 0 张，保留 6 张/)).toBeTruthy()
    expect((within(blankPreview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(blankPreview).getByLabelText('建议画幅'), { target: { value: 'pt' } })
    expect((within(blankPreview).getByRole('button', { name: /应用到布景/ }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(within(blankPreview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-format')).toBe('pt'))
    expect(screen.getByTestId('fake-stage').getAttribute('data-light')).toBe('0.6')
    expect(within(scopeGroup).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('在线解析可停止等待并查询原任务，不重复提交', async () => {
    await openPractice()
    state.intentPolls = 3
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '光从右边来，矮罐靠右' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    const offer = await within(preview).findByRole('button', { name: /在线解析（需确认）/ })
    fireEvent.click(offer)
    const confirm = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    fireEvent.click(within(confirm).getByRole('button', { name: /确认发送并解析/ }))
    await within(preview).findByText(/在线解析进行中/, undefined, { timeout: 2500 })
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    fireEvent.click(within(preview).getByRole('button', { name: '停止等待' }))
    expect(await within(preview).findByText(/已停止等待/)).toBeTruthy()
    state.intentPolls = 0
    fireEvent.click(within(preview).getByRole('button', { name: '查询原任务' }))
    await within(preview).findByText(/在线解析完成/, undefined, { timeout: 2500 })
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    expect(state.intents.size).toBe(1)
  })

  it('收费操作恢复：提交前只记单号与摘要，刷新/断网后只查询原任务，绝不自动重复提交', async () => {
    const opened = await openPractice()
    state.intentIdOverride = id32(777)
    state.intentPolls = 2
    fireEvent.change(screen.getByLabelText('摆放指令'), {
      target: { value: '光从右边来，矮罐靠右' },
    })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    fireEvent.click(await within(preview).findByRole('button', { name: /在线解析（需确认）/ }))
    const confirm = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    fireEvent.click(within(confirm).getByRole('button', { name: /确认发送并解析/ }))
    await within(preview).findByText(/在线解析进行中/, undefined, { timeout: 2500 })
    const key = 'mira.loft.intent.v1.' + PRACTICE_UID
    await waitFor(() => expect(JSON.parse(localStorage.getItem(key) || 'null')?.id).toBe(id32(777)))
    const savedRecord = localStorage.getItem(key)!
    expect(Object.keys(JSON.parse(savedRecord)).sort()).toEqual(['digest', 'id'])
    expect(savedRecord).not.toContain('光从右边')
    expect(savedRecord).not.toContain('¥')
    expect(savedRecord).not.toContain('测试模型')
    expect(state.intents.has(id32(777))).toBe(true)
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    opened.unmount()
    // 刷新后断网：只读查询失败提示，不自动 POST；仍可按单号再次查询
    state.offline = true
    state.intentPolls = 0
    history.replaceState(null, '', '/?home=loft')
    render(<LoftApp s={studioMock()} />)
    fireEvent.click(await screen.findByRole('button', { name: /试用 · 窗边石台/ }))
    await screen.findByTestId('fake-stage')
    expect(await screen.findByText(/查询原任务失败，可能网络断开或任务尚未建立/)).toBeTruthy()
    expect(screen.getByText(/上次在线解析任务 · 单号尾号/)).toBeTruthy()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    state.offline = false
    fireEvent.click(screen.getByRole('button', { name: '查询原任务' }))
    const recovered = await screen.findByRole('region', { name: '指令建议预览' })
    await within(recovered).findByText(/在线解析建议（已约束到明确要求）/)
    expect(within(recovered).getByText(/已找回上次在线解析结果，请核对影响范围后再应用/)).toBeTruthy()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    // 恢复的旧建议同样不会越权：默认只改这张，需明确切换整套场景后才能应用
    expect(within(recovered).getByRole('button', { name: /切换到「整套场景」并重新计算/ })).toBeTruthy()
    fireEvent.click(within(recovered).getByRole('button', { name: /切换到「整套场景」并重新计算/ }))
    fireEvent.click(within(recovered).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-light')).toBe('0.6'))
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull())
  })

  it('关闭预览或超时后仍保留只读查询入口，点击查询可恢复原任务结果', async () => {
    const { container } = await openPractice()
    state.intentPolls = 2
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '光从右边来，矮罐靠右' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    fireEvent.click(await within(preview).findByRole('button', { name: /在线解析（需确认）/ }))
    const confirm = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    fireEvent.click(within(confirm).getByRole('button', { name: /确认发送并解析/ }))
    await within(preview).findByText(/在线解析进行中/, undefined, { timeout: 2500 })
    fireEvent.click(within(preview).getByRole('button', { name: '不应用' }))
    await waitFor(() => expect(container.querySelector('.loft-intent-preview')).toBeNull())
    expect(await screen.findByText(/上次在线解析任务 · 单号尾号/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '查询原任务' })).toBeTruthy()
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
    state.intentPolls = 0
    fireEvent.click(screen.getByRole('button', { name: '查询原任务' }))
    const recovered = await screen.findByRole('region', { name: '指令建议预览' })
    await within(recovered).findByText(/在线解析建议（已约束到明确要求）/)
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(1)
  })

  it('离线时本机解析、手动调整与应用仍正常，不产生费用或错误提交', async () => {
    await openPractice()
    state.offline = true
    fireEvent.change(screen.getByLabelText('摆放指令'), { target: { value: '方图居中' } })
    fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
    const preview = await screen.findByRole('region', { name: '指令建议预览' })
    expect(await within(preview).findByText(/在线报价暂不可用/)).toBeTruthy()
    expect(within(preview).getByText(/当前 6 张：将变动 1 张，保留 5 张/)).toBeTruthy()
    expect(within(preview).getByRole('button', { name: /应用到布景/ })).toBeTruthy()
    fireEvent.click(within(preview).getByRole('button', { name: /应用到布景/ }))
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-pose-x')).toBe('0.5'))
    expect(state.calls.filter((call) => call.url.endsWith('/intent') && call.method === 'POST')).toHaveLength(0)
  })
})

describe('商品素材、抠图与商品库', () => {
  it('上传空景与前景素材、换图与撤销都可用；默认保护区来自样例', async () => {
    const { container } = await openPractice()
    const stage = () => screen.getByTestId('fake-stage')
    const initialBg = stage().getAttribute('data-bg')
    const initialOverlay = stage().getAttribute('data-overlay')
    const sceneInput = screen.getByLabelText('选择空景照片或前景素材') as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: '假画布换空景' }))
    fireEvent.change(sceneInput, {
      target: { files: [new File(['bg-new'], 'new-bg.png', { type: 'image/png' })] },
    })
    let dialog = await screen.findByRole('dialog', { name: '更换空景照片' })
    expect(within(dialog).getByText(/将变动 6 张/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /确认应用共享布景/ }))
    await waitFor(() => expect(stage().getAttribute('data-bg')).not.toBe(initialBg))
    const updatedBg = stage().getAttribute('data-bg')
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(stage().getAttribute('data-bg')).toBe(initialBg))
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(stage().getAttribute('data-bg')).toBe(updatedBg))
    fireEvent.click(screen.getByRole('button', { name: '假画布换前景' }))
    fireEvent.change(sceneInput, {
      target: { files: [new File(['pine-2'], 'pine-2.png', { type: 'image/png' })] },
    })
    dialog = await screen.findByRole('dialog', { name: '放入前景素材' })
    fireEvent.click(within(dialog).getByRole('button', { name: /确认应用共享布景/ }))
    await waitFor(() => expect(stage().getAttribute('data-overlay')).not.toBe(initialOverlay), {
      timeout: 3000,
    })
    // 换图：透明新图自动识别外形、清空保护区
    fireEvent.click(screen.getByRole('button', { name: '假画布圈保护区' }))
    await screen.findByText(/已更新标签保护区/)
    fireEvent.click(screen.getByRole('button', { name: /换图片/ }))
    const replaceInput = screen.getByLabelText('更换当前商品图片') as HTMLInputElement
    fireEvent.change(replaceInput, {
      target: {
        files: [new File(['ratio:0.7:transparent'], 'swap.png', { type: 'image/png' })],
      },
    })
    expect(await screen.findByText(/已更换商品图片，按画面识别为「矮罐」并清空旧保护区/)).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('fake-stage').getAttribute('data-shape')).toBe('jar'))
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    const saved = state.projects.get(PRACTICE_UID)!
    expect(saved.design.scene.background).toBe(updatedBg)
    expect(saved.design.scene.overlay).not.toBe(initialOverlay)
    expect(saved.design.products[0].protect).toBeNull()
    expect(saved.design.products[0].shape).toBe('jar')
    expect(container.querySelector('.loft-root')).toBeTruthy()
  })

  it('有底色照片上传沿用 events.cut 本机试抠，失败保留原图并提示', async () => {
    await openPractice()
    // 移出一款腾出位置，同时让 samples 有位置
    fireEvent.click(await screen.findByRole('button', { name: /移出/ }))
    const addInput = screen.getByLabelText('添加本地商品图片') as HTMLInputElement
    // 有底色照片：试抠成功 -> 抠图作为 image，原图保留，外形按抠图内容识别
    fireEvent.change(addInput, {
      target: {
        files: [new File(['ratio:0.5:opaque'], 'photo.jpg', { type: 'image/jpeg' })],
      },
    })
    await waitFor(() => expect(screen.getByText(/已加入 1 款商品/)).toBeTruthy())
    expect(state.cutCalls).toBeGreaterThanOrEqual(1)
    // 保存并核对商品：image 是抠图摘要，original 是原图摘要
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    const saved = state.projects.get(PRACTICE_UID)!
    const added = saved.design.products.find((p) => p.name === 'photo')!
    expect(added.image).toBe(cutOf(added.original))
    expect(added.image).not.toBe(added.original)
    expect(added.shape).toBe('jar')
    // 试抠失败：保留原图并明确提示
    state.projects.clear()
    cleanup()
    localStorage.clear()
    history.replaceState(null, '', '/?home=loft')
    const again = await openPractice()
    const fetchMock = globalThis.fetch as unknown as {
      getMockImplementation: () => ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined
      mockImplementation: (fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => void
    }
    const original = fetchMock.getMockImplementation() || fakeFetch
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/events/cut')) return fail(422, 'EMPTY_CUT', '没有可见的商品')
      return original(input, init)
    })
    fireEvent.click(await screen.findByRole('button', { name: /移出/ }))
    fireEvent.change(screen.getByLabelText('添加本地商品图片'), {
      target: {
        files: [new File(['ratio:1:opaque'], 'flat.jpg', { type: 'image/jpeg' })],
      },
    })
    await waitFor(() => expect(screen.getByText(/已加入 1 款商品/)).toBeTruthy())
    expect(await screen.findByText(/本机试抠未成功/)).toBeTruthy()
    again.unmount()
  })

  it('从商品库带入仅建档有正面照商品：可本机试抠并切回原图', async () => {
    const photo = h64('archived-jar-photo')
    const opaque = h64('archived-tall-photo')
    state.sourceBodies.set(photo, 'ratio:0.7:transparent')
    state.sourceBodies.set(opaque, 'ratio:2.8:opaque')
    state.sourceBodies.set(cutOf(opaque), 'ratio:2.8:transparent')
    state.eventOptions = [
      {
        unit: id32(51),
        sku: 'ARCH-1',
        name: '仅建档面霜',
        stamp: h64('s1'),
        photos: [photo],
        shots: 0,
      },
      {
        unit: id32(52),
        sku: 'ARCH-2',
        name: '有底色高瓶',
        stamp: h64('s2'),
        photos: [opaque],
        shots: 0,
      },
      {
        unit: id32(53),
        sku: 'NO-PIC',
        name: '缺照片档案',
        stamp: h64('s3'),
        photos: [],
        shots: 0,
      },
    ]
    // 从一个真实商品中心带入的草稿开始（1 款，剩余 19 个位置）
    const ref = { selection_id: id32(1), candidate_id: id32(2), revision: 1, sha256: h64('seed-shot') }
    const seeded = render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: {
            kind: 'catalog',
            items: [{ unit: id32(1), sku: 'SEED-1', name: '起始商品', ref }],
          },
        }}
      />,
    )
    await screen.findByTestId('fake-stage')
    fireEvent.click(await screen.findByRole('button', { name: /从商品库选/ }))
    const sheet = await screen.findByRole('dialog', { name: '从商品库选择真实商品' })
    expect(await within(sheet).findByText('仅建档面霜')).toBeTruthy()
    expect(within(sheet).getAllByText(/仅建档 · 有正面照片/)).toHaveLength(2)
    expect(within(sheet).getByText(/缺少可用的正面照片/)).toBeTruthy()
    expect(
      (within(sheet).getByLabelText('选择 缺照片档案 NO-PIC') as HTMLInputElement).disabled,
    ).toBe(true)
    fireEvent.click(within(sheet).getByLabelText('选择 仅建档面霜 ARCH-1'))
    fireEvent.click(within(sheet).getByLabelText('选择 有底色高瓶 ARCH-2'))
    fireEvent.click(within(sheet).getByRole('button', { name: /带入所选 2 款/ }))
    await waitFor(() => expect(screen.getByText(/已从商品库加入 2 款商品/)).toBeTruthy())
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '从商品库选择真实商品' })).toBeNull(),
    )
    // 保存并检查真实摘要与外形
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    const saved = Array.from(state.projects.values())[0]
    const jar = saved.design.products.find((p) => p.sku === 'ARCH-1')!
    const tall = saved.design.products.find((p) => p.sku === 'ARCH-2')!
    expect(jar).toMatchObject({ image: photo, original: photo, shape: 'jar', unit: id32(51) })
    expect(tall.original).toBe(opaque)
    expect(tall.image).toBe(cutOf(opaque))
    expect(tall.shape).toBe('tall')
    expect(tall.unit).toBe(id32(52))
    expect(state.cutCalls).toBeGreaterThanOrEqual(1)
    // 选中仅建档面霜，试抠并切回原图
    const picks = Array.from(seeded.container.querySelectorAll<HTMLButtonElement>('.loft-product-pick'))
    const target = picks.find((btn) => btn.textContent?.includes('仅建档面霜'))!
    fireEvent.click(target)
    await waitFor(() =>
      expect(screen.getByTestId('fake-stage').getAttribute('data-product')).toBe('仅建档面霜'),
    )
    expect(screen.getByText('当前：原图')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /本机试抠/ }))
    expect(await screen.findByText(/已按本机试抠更新商品图并识别为「矮罐」/)).toBeTruthy()
    expect(screen.getByText('当前：本机抠图')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /切回原图/ }))
    expect(await screen.findByText(/已切回原图并清空旧保护区/)).toBeTruthy()
    expect(screen.getByText('当前：原图')).toBeTruthy()
  })

  it('商品面板可改名、添加本地商品、移出与切换代表试样', async () => {
    const ref = { selection_id: id32(1), candidate_id: id32(2), revision: 1, sha256: h64('shot-one') }
    render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: { kind: 'catalog', items: [{ unit: id32(1), sku: 'ONE-1', name: '原商品', ref }] },
        }}
      />,
    )
    await screen.findByTestId('fake-stage')
    expect(screen.getByText(/1 \/ 20 款/)).toBeTruthy()
    const nameInput = screen.getByLabelText('商品名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '改名商品' } })
    fireEvent.blur(nameInput)
    expect(await screen.findByText('改名商品')).toBeTruthy()
    const skuInput = screen.getByLabelText('货号') as HTMLInputElement
    fireEvent.change(skuInput, { target: { value: '  ' } })
    fireEvent.blur(skuInput)
    expect(await screen.findByText('货号不能为空')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    fireEvent.change(screen.getByLabelText('添加本地商品图片'), {
      target: {
        files: [
          new File(['ratio:2.2:transparent'], '补水喷雾.png', { type: 'image/png' }),
          new File(['ratio:2.2:transparent'], '晚安面膜.png', { type: 'image/png' }),
        ],
      },
    })
    await waitFor(() => expect(screen.getByText(/3 \/ 20 款/)).toBeTruthy())
    expect(screen.getByText(/已加入 2 款商品/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /看试样 6/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /移出/ }))
    await waitFor(() => expect(screen.getByText(/2 \/ 20 款/)).toBeTruthy())
    expect(await screen.findByText(/已移出商品/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /移出/ }))
    await waitFor(() => expect(screen.getByText(/1 \/ 20 款/)).toBeTruthy())
    const removeButton = screen.getByRole('button', { name: /移出/ }) as HTMLButtonElement
    expect(removeButton.disabled).toBe(true)
    const star = document.querySelector('.loft-sample-toggle[aria-pressed="true"]') as HTMLButtonElement
    fireEvent.click(star)
    expect(await screen.findByText('至少要保留 1 款代表试样')).toBeTruthy()
  })

  it('保护区与换组使用中文提示，换组清空旧单张调整', async () => {
    await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '假画布圈保护区' }))
    expect(await screen.findByText('已更新标签保护区，这 2 张需要重新复审')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '假画布换组' }))
    expect(await screen.findByText(/已换组为「盒装」，采用新组的摆放规则/)).toBeTruthy()
    expect(screen.getByTestId('fake-stage').getAttribute('data-product')).toBe('山雾香氛')
  })
})

describe('入口透传、缺项提示、窄窗与历史版本', () => {
  it('商品中心与系列入口透传选中/货号，失败与缺项明确提示且不混入样例', async () => {
    const close = vi.fn()
    const ref = (n: number) => ({
      selection_id: id32(n),
      candidate_id: id32(n + 1),
      revision: 2,
      sha256: h64('shot' + n),
    })
    const catalog = render(
      <LoftApp
        s={studioMock()}
        close={close}
        win={{
          view: 'loft',
          fromCatalog: true,
          catalogId: id32(9),
          loftIntake: {
            kind: 'catalog',
            items: [
              { unit: id32(1), sku: 'M-01', name: '高瓶商品', ref: ref(1) },
              { unit: id32(2), sku: 'M-02', name: '矮罐商品', ref: ref(2) },
              { sku: 'm-01', name: '重复商品', ref: ref(3) },
            ],
          },
        }}
      />,
    )
    const stage = await screen.findByTestId('fake-stage')
    expect(stage.getAttribute('data-product')).toBe('高瓶商品')
    expect(screen.getByText('高瓶商品')).toBeTruthy()
    expect(screen.getByText('矮罐商品')).toBeTruthy()
    expect(screen.queryByText('重复商品')).toBeNull()
    expect(document.querySelector('.loft-warning-bar')?.textContent).toContain('已跳过重复货号')
    // 真实外来资料不会被替换成练习样例商品
    expect(screen.queryByText('山雾香氛')).toBeNull()
    expect(screen.getByRole('button', { name: /看试样 4/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(1))
    const saved = Array.from(state.projects.values())[0]
    expect(saved.design.products).toHaveLength(2)
    expect(saved.design.products.every((p) => p.sku.startsWith('M-0'))).toBe(true)
    for (const product of saved.design.products) {
      expect(product.image).toMatch(/^[a-f0-9]{64}$/)
      expect(product.original).toMatch(/^[a-f0-9]{64}$/)
      expect(product.unit).toMatch(/^[a-f0-9]{32}$/)
    }
    fireEvent.click(screen.getByRole('button', { name: '关闭摄影棚' }))
    expect(close).toHaveBeenCalledTimes(1)
    catalog.unmount()

    // 系列出图直接沿用本机源图摘要；选中货号优先按真实 unit/唯一 SKU 解析
    const source = h64('series-photo')
    const media = h64('series-media')
    const series = render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          fromSeries: true,
          loftIntake: {
            kind: 'series',
            items: [
              { unit: id32(21), sku: 'S-01', name: '系列高瓶', source_photo: source },
              { unit: id32(22), sku: 'S-02', name: '系列矮罐', media },
            ],
          },
        }}
      />,
    )
    const seriesStage = await screen.findByTestId('fake-stage')
    expect(seriesStage.getAttribute('data-product')).toBe('系列高瓶')
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await waitFor(() => expect(state.projects.size).toBe(2))
    const seriesProject = Array.from(state.projects.values()).find((project) =>
      project.design.products.some((product) => product.sku === 'S-01'),
    )!
    expect(seriesProject.design.products[0].image).toBe(source)
    expect(seriesProject.design.products[0].original).toBe(source)
    expect(seriesProject.design.products[1].image).toBe(media)
    expect(seriesProject.design.products[1].original).toBe(media)
    series.unmount()
  })

  it('来源不可读时明确标缺报错；超过 20 款在入口拒绝不无声截断', async () => {
    // 可读的成功、不可读的标缺：部分失败时保留有效素材并列出缺项
    state.eventOptions = [
      {
        unit: id32(31),
        sku: 'OK-1',
        name: '可读商品',
        stamp: h64('s'),
        photos: [h64('ok-photo')],
        shots: 0,
      },
      {
        unit: id32(32),
        sku: 'BAD-1',
        name: '缺照片商品',
        stamp: h64('s2'),
        photos: [],
        shots: 0,
      },
    ]
    const partial = render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: {
            kind: 'series',
            items: [
              { unit: id32(31), sku: 'OK-1', name: '可读商品' },
              { unit: id32(32), sku: 'BAD-1', name: '缺照片商品' },
            ],
          },
        }}
      />,
    )
    await screen.findByTestId('fake-stage')
    const banner = document.querySelector('.loft-warning-bar')?.textContent || ''
    expect(banner).toContain('已标缺')
    expect(banner).toContain('缺照片商品')
    expect(banner).toContain('缺少可用的正面照片')
    expect(screen.getByText('可读商品')).toBeTruthy()
    expect(screen.queryByText('缺照片商品')).toBeNull()
    partial.unmount()
    // 全部不可读：错误页明确展示原因，不会悄悄变成样例
    localStorage.clear()
    render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: {
            kind: 'series',
            items: [{ unit: id32(32), sku: 'BAD-1', name: '缺照片商品' }],
          },
        }}
      />,
    )
    expect(await screen.findByText('暂时无法打开')).toBeTruthy()
    expect(screen.getByText(/缺少可用的正面照片/)).toBeTruthy()
    cleanup()
    // 超过 20 款：入口拒绝
    render(
      <LoftApp
        s={studioMock()}
        close={vi.fn()}
        win={{
          view: 'loft',
          loftIntake: {
            kind: 'series',
            items: Array.from({ length: 21 }, (_, i) => ({
              sku: 'S-' + i,
              name: '商品' + i,
            })),
          },
        }}
      />,
    )
    expect(await screen.findByText('暂时无法打开')).toBeTruthy()
    expect(screen.getByText(/实景摄影棚最多 20 款/)).toBeTruthy()
  })

  it('未确认不发送、提示保存按钮与折叠按钮独立，窄窗可完整走完流程', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const { container } = await openPractice()
    // 折叠图标与保存按钮都在顶部独立格子，不压画布
    const header = container.querySelector('.loft-top') as HTMLElement
    expect(within(header).getByRole('button', { name: '展开左栏' })).toBeTruthy()
    const saveButton = within(header).getByRole('button', { name: '保存摄影棚到本机' })
    expect(saveButton.className).toContain('loft-save-btn')
    expect(container.querySelector('.loft-left-open')).toBeNull()
    // 顶部工具整排都在顶栏内（含「看试样 6」），窄屏压紧间距不再挤掉文字
    const topTools = container.querySelector('.loft-top-tools') as HTMLElement
    expect(within(topTools).getAllByRole('button')).toHaveLength(6)
    expect(within(topTools).getByRole('button', { name: /看试样 6/ })).toBeTruthy()
    // 窄窗流程 5 步精简名称齐全且没有副标题外露依赖
    const flow = screen.getByRole('list', { name: '摄影棚流程' })
    const flowButtons = within(flow).getAllByRole('button')
    expect(flowButtons).toHaveLength(5)
    expect(
      Array.from(container.querySelectorAll('.loft-step-short')).map((node) => node.textContent),
    ).toEqual(['布景', '试拍', '确认', '审批', '打包'])
    fireEvent.click(within(header).getByRole('button', { name: '展开左栏' }))
    expect(await screen.findByText('代表试样')).toBeTruthy()
    fireEvent.click(within(header).getByRole('button', { name: '收起左栏' }))
    await waitFor(() => expect(screen.queryByText('代表试样')).toBeNull())
    // 后几步可点击（审批成片按钮）
    fireEvent.click(within(flow).getByRole('button', { name: /审批成片/ }))
    expect(await screen.findByRole('navigation', { name: '成片筛选' })).toBeTruthy()
    fireEvent.click(within(flow).getByRole('button', { name: /打包交付/ }))
    expect(await screen.findByText('交付前核对')).toBeTruthy()
  })

  it('历史版本快照只读查看，可载入为新草稿且不改动旧版本', async () => {
    const { container } = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V1')
    const nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '窗边石台 · 第二版' } })
    fireEvent.blur(nameInput)
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V2')
    fireEvent.click(screen.getByRole('button', { name: '历史版本与交付包' }))
    const dialog = await screen.findByRole('dialog', { name: '历史版本与交付包' })
    fireEvent.click(within(dialog).getByRole('button', { name: /V1/ }))
    expect(await within(dialog).findByText('窗边石台 · 试用')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /载入 V1 为草稿/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 试用')
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
    expect(state.projects.get(PRACTICE_UID)?.history[2].design.name).toBe('窗边石台 · 第二版')
    expect(container.querySelector('.loft-toast')).toBeTruthy()
  })
})

describe('交互保护与筛选批量回归', () => {
  it('筛选有提醒时批量通过只处理当前可见画面，不会顺手通过隐藏稿件', async () => {
    const { container } = await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '先看 6 张试拍' }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(6))
    const nav = screen.getByRole('navigation', { name: '成片筛选' })
    fireEvent.click(within(nav).getByRole('button', { name: /有提醒/ }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(1))
    expect(screen.queryByRole('button', { name: /通过无提醒的/ })).toBeNull()
    const scopedBatch = await screen.findByRole('button', {
      name: /通过当前筛选 1 张（含 1 张提醒）/,
    })
    expect(scopedBatch.getAttribute('title')).toContain('隐藏画面保持不变')
    fireEvent.click(scopedBatch)
    const dialog = await screen.findByRole('dialog', { name: '确认通过含提醒的画面' })
    expect(
      within(dialog).getByText(/本次仅通过当前筛选可见待审 1 张（含 1 张提醒）/),
    ).toBeTruthy()
    expect(within(dialog).getByText(/只作用于当前筛选下的这 1 张/)).toBeTruthy()
    expect(within(dialog).getByText(/其他隐藏画面保持不变/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /我已逐张核对，仅通过这 1 张/ }))
    await waitFor(() =>
      expect(Object.keys(state.projects.get(PRACTICE_UID)!.approved)).toHaveLength(1),
    )
    fireEvent.click(within(nav).getByRole('button', { name: /全部/ }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card')).toHaveLength(6))
    expect(await screen.findByRole('button', { name: /通过无提醒的 5 张/ })).toBeTruthy()
  })

  it('有未保存修改时载入历史快照先确认，取消保留修改，确认后才替换草稿', async () => {
    await openPractice()
    fireEvent.click(screen.getByRole('button', { name: '保存摄影棚到本机' }))
    await screen.findByText('已保存 V1')
    const nameInput = screen.getByLabelText('摄影棚名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '尚未保存的新名称' } })
    fireEvent.blur(nameInput)
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '历史版本与交付包' }))
    const dialog = await screen.findByRole('dialog', { name: '历史版本与交付包' })
    fireEvent.click(within(dialog).getByRole('button', { name: /V1/ }))
    expect(await within(dialog).findByText('窗边石台 · 试用')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /载入 V1 为草稿/ }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('当前有未保存的修改')
    expect(screen.getByRole('dialog', { name: '历史版本与交付包' })).toBeTruthy()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('尚未保存的新名称')
    fireEvent.click(within(alert).getByRole('button', { name: '取消' }))
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('尚未保存的新名称')
    fireEvent.click(within(dialog).getByRole('button', { name: /载入 V1 为草稿/ }))
    const again = await within(dialog).findByRole('alert')
    fireEvent.click(
      within(again).getByRole('button', { name: /放弃未保存修改并载入 V1/ }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByLabelText('摄影棚名称') as HTMLInputElement).value).toBe('窗边石台 · 试用')
  })

  it('共享布景确认弹窗打开时忽略撤销快捷键，关闭后撤销仍可用', async () => {
    await openPractice()
    const stage = () => screen.getByTestId('fake-stage')
    const before = stage().getAttribute('data-pose-x')
    fireEvent.click(screen.getByRole('button', { name: '假画布调整姿势' }))
    await waitFor(() => expect(stage().getAttribute('data-pose-x')).not.toBe(before))
    const changed = stage().getAttribute('data-pose-x')
    fireEvent.click(screen.getByRole('button', { name: '假画布调整光向' }))
    await screen.findByRole('dialog', { name: '应用到共享布景' })
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(stage().getAttribute('data-pose-x')).toBe(changed)
    expect(screen.getByRole('dialog', { name: '应用到共享布景' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(stage().getAttribute('data-pose-x')).toBe(before))
  })
})

describe('代表试样数量、类型与余量动态提示', () => {
  async function cancelSamples(names: string[]) {
    for (const name of names) {
      fireEvent.click(screen.getByRole('button', { name: '取消代表试样 ' + name }))
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: '取消代表试样 ' + name })).toBeNull(),
      )
    }
  }

  it('20 款只选 1 款试样：显示 2 张试拍、1 款试拍与其余 19 款，不再写死 6 张/3 款', async () => {
    const { container } = await openPractice()
    await cancelSamples(['栖木面霜', '冬杉礼盒'])
    const panel = container.querySelector('.loft-panel-products')!.textContent!
    expect(panel).toContain('已选 1 款代表试样（2 张）')
    expect(panel).toContain('其余 19 款')
    expect(panel).not.toContain('6 张试拍')
    const previewBtn = screen.getByRole('button', { name: '先看 2 张试拍' })
    expect(previewBtn.getAttribute('title')).toContain('1 款代表试样的 2 张试拍')
    expect(
      within(container.querySelector('.loft-bottom')!).getByText('试拍 2 张'),
    ).toBeTruthy()
    expect(
      within(container.querySelector('.loft-bottom')!).getByText('展开其余 19 款 · 共 40 张'),
    ).toBeTruthy()
    fireEvent.click(previewBtn)
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(2))
    expect(screen.getByRole('heading', { name: '1 款试拍' })).toBeTruthy()
    const hint = container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('横向对比 1 款')
    expect(hint).toContain('展开其余 19 款')
    expect(hint).toContain('未入样的矮罐、盒装按默认摆法生成')
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('当前是 2 张试拍')
    expect(banner).toContain('已选代表试样 1 款：高瓶（2 张）')
    expect(banner).toContain('展开其余 19 款商品，共 40 张成片')
    expect(banner).not.toContain('其余 17 款')
  })

  it('只选 2 款试样：显示 4 张试拍与其余 18 款', async () => {
    const { container } = await openPractice()
    await cancelSamples(['冬杉礼盒'])
    const panel = container.querySelector('.loft-panel-products')!.textContent!
    expect(panel).toContain('已选 2 款代表试样（4 张）')
    expect(panel).toContain('其余 18 款')
    expect(screen.getByRole('button', { name: '先看 4 张试拍' })).toBeTruthy()
    expect(
      within(container.querySelector('.loft-bottom')!).getByText('试拍 4 张'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '先看 4 张试拍' }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(4))
    expect(screen.getByRole('heading', { name: '2 款试拍' })).toBeTruthy()
    const hint = container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('横向对比 2 款')
    expect(hint).toContain('展开其余 18 款')
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('当前是 4 张试拍')
    expect(banner).toContain('已选代表试样 2 款：高瓶、矮罐（4 张）')
    expect(banner).toContain('展开其余 18 款商品，共 40 张成片')
  })

  it('3 款试样覆盖三类外形：显示三类试拍与其余 17 款', async () => {
    const { container } = await openPractice()
    const panel = container.querySelector('.loft-panel-products')!.textContent!
    expect(panel).toContain('已选 3 款代表试样（6 张）')
    expect(panel).toContain('其余 17 款')
    expect(
      within(container.querySelector('.loft-bottom')!).getByText('试拍 6 张'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '先看 6 张试拍' }))
    await waitFor(() => expect(container.querySelectorAll('.loft-proof-card img')).toHaveLength(6))
    expect(screen.getByRole('heading', { name: '三类试拍' })).toBeTruthy()
    const hint = container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('横向对比 3 款')
    expect(hint).toContain('展开其余 17 款')
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('当前是 6 张试拍')
    expect(banner).toContain('已选代表试样 3 款：高瓶、矮罐、盒装（6 张）')
    expect(banner).toContain('展开其余 17 款商品，共 40 张成片')
  })
})
