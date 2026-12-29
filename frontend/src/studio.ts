import type { DeskWindow, Seed as BatchSeed } from './desk'
import type { RepairRect } from './repair'
import { useDesign } from './design'
import { blank, defaultBoard } from './recipe'
import { backdrops } from './trialRender'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  api,
  StudioError,
  type Asset,
  type TrialDraft,
  type Layer,
  type Project,
  type Service,
  type Task,
  getBlob,
  validateImage,
} from './api'
import {
  useDocument,
  readState,
  type Doc,
  active,
  layout,
  fromAsset,
  fromVersion,
  samples,
  sampleFile,
  type Picture,
  payload,
  names,
} from './document'

export type Page =
  | 'home'
  | 'models'
  | 'queue'
  | 'batch'
  | 'compare'
  | 'export'
  | 'assets'
  | 'settings'
  | 'text'
  | 'help'
  | 'rename'
  | 'conflict'
  | 'confirm'
  | 'mask'
  | 'paint'
  | 'boards'
  | 'proof'
  | 'gallery'
  | 'scene'
  | 'trial'
  | null
type Seed = Awaited<ReturnType<typeof load>>
export async function load(id: string) {
  if (!id) return { catalog: null, canvas: { revision: 0, state: {} }, tasks: [] as Task[] }
  const [catalog, canvas, tasks] = await Promise.all([
    api.catalog(id),
    api.canvas(id),
    api.tasks(id),
  ])
  return { catalog, canvas, tasks }
}
// A home link is a one-time entry. A demo canvas has no project ID to restore.
export function startOnHome(id: string) {
  return (!id && !history.state?.demoCanvas) || new URLSearchParams(location.search).has('home')
}
export function rememberView(home: boolean, demo: boolean) {
  const url = new URL(location.href)
  if (!home && url.searchParams.has('home')) url.searchParams.delete('home')
  if (
    home &&
    ['trial', 'analysis', 'tools', 'copy', 'suite', 'detail', 'repair', 'templates', 'campaign', 'delivery', 'catalog', 'pricing', 'finals', 'launch', 'event'].includes(
      url.searchParams.get('home') ?? '',
    )
  )
    url.searchParams.set('home', '')
  const demoCanvas = !home && demo
  if (url.href !== location.href || demoCanvas !== !!history.state?.demoCanvas)
    history.replaceState({ ...history.state, demoCanvas }, '', url.href)
}
export async function loadProject(id: string) {
  try {
    return { id, seed: await load(id), missing: false }
  } catch (error) {
    // Only a project lookup can invalidate the remembered project, never a service outage.
    if (
      !id ||
      !(error instanceof StudioError) ||
      (error.code !== 'PROJECT_NOT_FOUND' && error.status !== 404)
    )
      throw error
    return { id: '', seed: await load(''), missing: true }
  }
}
export type CanvasEntry = 'mask' | 'boards' | 'light' | 'repair'
export type Startup = {
  entry?: CanvasEntry
  startAtHome?: boolean
  missing?: boolean
  id: string
  seed: Seed
  service: Service
  projects: Project[]
  open: (id: string, startAtHome?: boolean, entry?: CanvasEntry) => Promise<void>
}
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重试')
const nativeUndoInput = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
])
// Where the keyboard focus is decides whether workspace shortcuts may act:
// text fields keep their own typing/undo, sliders/buttons keep arrows/Enter,
// while non-text controls (range, checkbox, color, button…) still allow canvas undo.
export function shortcutContext(target: EventTarget | null) {
  const element = target instanceof Element ? target : null
  const field = element?.closest('input,textarea,select,[contenteditable]') ?? null
  const slider = element?.closest('[role="slider"]') ?? null
  const control = !!field || !!slider
  let nativeUndo = false
  if (typeof HTMLInputElement !== 'undefined' && field instanceof HTMLInputElement)
    nativeUndo = nativeUndoInput.has(field.type)
  else if (field) nativeUndo = true
  const interactive =
    !!element?.closest('button,a,summary,[role="button"],[role="option"],[role="slider"]')
  return { control, nativeUndo, interactive }
}
// Follow a relight/upscale chain back to its uploaded source without a network request.
export function originalId(tasks: Task[], id: string) {
  const visited = new Set<string>()
  while (id && !visited.has(id)) {
    visited.add(id)
    const task = tasks.find((t) => t.steps.some((step) => step.output?.version_id === id))
    if (typeof task?.payload.asset_id === 'string') return task.payload.asset_id
    if (typeof task?.payload.version_id !== 'string') break
    id = task.payload.version_id
  }
  return ''
}
export function inheritProtection(source = blank) {
  const { baseMask, edge, contract, protect } = source
  return {
    ...blank,
    baseMask,
    edge,
    contract,
    protect,
    autoOriginal: true,
    zones: source.zones.map((z) => ({ ...z, checked: false })),
    strokes: source.strokes.filter((t) => t.tool === 'keep' || t.tool === 'remove'),
  }
}
// A reply is only a proposal. Retain the active background until explicit adoption.
export function resolvedCandidate(e: typeof blank, id: string) {
  const chat = e.log.some((t) => t.task === e.job)
  return {
    ...e,
    job: '',
    candidate: chat ? e.candidate : id,
    log: e.log.map((t) => (t.task === e.job ? { ...t, candidate: id } : t)),
  }
}
export function useStudio(props: Startup) {
  const { seed, id, open } = props
  const state = useDocument(id, seed.canvas)
  const { doc, writer, edit } = state
  const [service, setService] = useState(props.service)
  const [projects, setProjects] = useState(props.projects)
  const [data, setData] = useState(seed.catalog)
  const [tasks, setTasks] = useState<Task[]>(seed.tasks)
  const [focusId, focus] = useState('')
  const [home, showHome] = useState<'start' | 'projects' | null>(props.startAtHome ? 'start' : null)
  const [page, setView] = useState<Page>(
    props.startAtHome
      ? 'home'
      : props.entry === 'repair'
        ? 'proof'
        : props.entry && props.entry !== 'light'
          ? props.entry
          : null,
  )
  const [repairAuto, setRepairAuto] = useState(props.entry === 'repair')
  const [batchStart, startBatch] = useState<
    'styles' | 'sizes' | 'consistent' | 'suite' | 'brand' | 'drafts'
  >()
  const [handoff, setHandoff] = useState<BatchSeed>()
  const [work, showWork] = useState<DeskWindow>()
  function openBatch(entry?: typeof batchStart, seed?: BatchSeed) {
    if (entry === 'sizes') {
      showWork({ view: 'tools', initialTool: 'size', seed })
      return
    }
    showWork(undefined)
    setHandoff(seed)
    startBatch(entry)
    setPage('batch')
  }
  async function processOutputs(
    outputs: { name: string; ratio: string; data: Blob | string }[],
    append?: DeskWindow['append'],
  ) {
    if (!outputs.length || outputs.length > 30)
      throw Error('本机工具一次可处理 1 至 30 张图片，请从预览单独打开')
    const { inGroups, withName } = await import('./desk')
    const files = await inGroups(outputs, async ({ name, data }) => {
      const blob = typeof data === 'string' ? await getBlob(data) : data
      if (blob.size > 20 * 1024 * 1024) throw Error('有图片超过 20 MB，无法直接带入工具箱')
      return withName(blob, name)
    })
    const ratio = outputs[0].ratio
    showWork({
      view: 'tools',
      initialTool: 'compress',
      append,
      seed: {
        files,
        prompt: '',
        ratio: ratio === '3:4' || ratio === '9:16' || ratio === '16:9' ? ratio : '1:1',
      },
    })
  }
  async function analyzeCanvas() {
    const { withName, productBrief } = await import('./desk')
    const file =
      demo && selected
        ? await sampleFile(selected)
        : asset
          ? withName(await getBlob(asset.preview_url), asset.original_filename)
          : undefined
    if (!file) throw Error('请先在画布添加商品原图')
    showWork({
      view: 'analysis',
      seed: { files: [file], ratio: doc.ratio, prompt: doc.prompt },
      target: 'canvas',
      apply: (profile) => {
        const prompt = productBrief(writer.current.prompt, profile)
        if (prompt.length > 2000) throw Error('加入资料后提示词超过 2000 字，请精简后再试')
        edit({ prompt })
        toastFor('商品资料已加入提示词，可用 ⌘Z 撤销')
      },
    })
  }
  const [offer, showOffer] = useState<{ candidate: string; local: boolean }>()
  function inspectCandidate(candidate: string, local: boolean) {
    showOffer({ candidate, local })
    setView('scene')
  }
  const [textLayer, setTextLayer] = useState<Layer>()
  function setPage(view: Page, layer?: Layer) {
    showOffer(undefined)
    if (view === 'home' && !home) showHome('start')
    if (view !== 'batch') {
      startBatch(undefined)
      setHandoff(undefined)
    }
    if (view === 'text') setTextLayer(layer)
    if (['paint', 'mask', 'boards'].includes(view || '')) {
      const target = layer?.asset_id ?? selected?.id
      if (!target) {
        choose()
        return
      }
      focus(target)
    }
    if (view === 'export') {
      if (doc.preview) {
        toastFor('请先应用或取消调光预览')
        inspect(2)
        return
      }
      focus(selected?.id || '')
    }
    if (!view || view === 'mask' || view === 'boards' || view === 'assets' || view === 'paint')
      showHome(null)
    setView(view)
  }
  const [tab, setTab] = useState(
    props.entry === 'light'
      ? 0
      : doc.chat || doc.preview || (doc.prompt && !seed.tasks.length)
        ? 2
        : 0,
  )
  const [inspector, showInspector] = useState(props.entry === 'light' || window.innerWidth > 900)
  const [tool, setTool] = useState<'pick' | 'hand'>('pick')
  const [busy, setBusy] = useState(false)
  const [offline, setOffline] = useState(false)
  const [toast, message] = useState(
    seed.tasks.some((t) => t.status === 'paused') ? '有暂停的任务，可在队列中继续' : '',
  )
  const notification = useRef(0)
  const lock = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const purpose = useRef<'product' | 'reference' | 'new'>('product')
  const [confirm, ask] = useState<{
    title: string
    detail: string
    accept: string
    run: () => Promise<void>
    back: Page
  } | null>(null)
  const demo = !id
  const asset =
    data?.assets.find((a) => a.id === doc.asset) ?? data?.assets.find((a) => a.id !== doc.ref)
  const versions = data?.versions.filter((v) => v.kind !== 'layout') ?? []
  const history = demo
    ? samples
    : versions.map((v, i) => fromVersion(v, versions.length - i)).reverse()
  const current = history.find((p) => p.version?.is_current)
  const a = demo
    ? (samples.find((p) => p.id === doc.left) ?? samples[1])
    : asset
      ? fromAsset(asset)
      : undefined
  const b =
    doc.pair && a ? a : (history.find((p) => p.id === doc.right) ?? current ?? history.at(-1))
  const selected = doc.selected === 'b' && b ? b : (a ?? b)
  const running = tasks.find(active)
  const refAsset = data?.assets.find((a) => a.id === doc.ref)
  function toastFor(text: string) {
    window.clearTimeout(notification.current)
    message(text)
    notification.current = window.setTimeout(() => message(''), 4300)
  }
  async function act(run: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await run()
    } catch (e) {
      toastFor(errMsg(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function question(title: string, detail: string, accept: string, run: () => Promise<void>) {
    ask({ title, detail, accept, run, back: page })
    setPage('confirm')
  }
  function close() {
    setPage(page === 'confirm' ? (confirm?.back ?? null) : home && page !== 'home' ? 'home' : null)
  }
  function authorize(run: () => Promise<void>, detail?: string) {
    if (!service.model.ready) {
      setPage('models')
      return
    }
    if (service.model.mode === 'api') {
      if (service.spending?.budget_exceeded) {
        toastFor('已达本机估算额度')
        return
      }
      question(
        '确认使用云端模型',
        detail ??
          '需要把本次商品图、所选参考图、提示词及必要参数发送给 DeepSeek 和 AIHubMix。一次完整流程预计约 1–1.5 元，实际以服务商账单为准。',
        '确认发送一次',
        run,
      )
    } else void act(run)
  }
  const refresh = async () => {
    const updated = await api.catalog(id)
    setData(updated)
    return updated
  }
  function changeProject(next: string) {
    if (writer.pending) {
      toastFor('请先完成画布保存再切换项目')
      return
    }
    void act(() => open(next))
  }
  function inspect(i: number) {
    if (i === 2 && !writer.current.chat) edit({ chat: true }, 'silent')
    setTab(i)
    showInspector(true)
  }
  const design = useDesign({
    state,
    a,
    b,
    selected,
    channels: service.channels,
    inspect,
    toast: toastFor,
  })
  const sync = useEffectEvent(async (fresh: Task[]) => {
    const finished = fresh.find((t) =>
      tasks.some((prev) => active(prev) && prev.id === t.id && !active(t)),
    )
    if (finished) {
      const catalog = await refresh()
      if (finished.status === 'succeeded') {
        const produced = finished.steps
          .flatMap((step) =>
            typeof step.output?.version_id === 'string' ? [step.output.version_id] : [],
          )
          .at(-1)
        const result = catalog.versions.find((v) => v.id === produced)
        if (produced && !result) throw Error('版本未就绪')
        if (result) {
          await getBlob(result.file_url)
          const editions = { ...writer.current.editions }
          const sourceId = originalId(fresh, result.id)
          if (sourceId && !editions[result.id]) {
            const protection = inheritProtection(editions[sourceId])
            // A local composition already contains the actual product at its new position.
            editions[result.id] = result.meta?.mock
              ? { ...protection, autoOriginal: false }
              : protection
          }
          const target = Object.entries(writer.current.editions).find(
            ([, e]) => e.job === finished.id,
          )
          if (target) {
            const [key, e] = target
            edit(
              {
                editions: { ...editions, [key]: resolvedCandidate(e, result.id) },
              },
              'silent',
            )
          } else
            edit(
              {
                right: result.id,
                pair: false,
                selected: 'b',
                previewLight: false,
                hidden: [],
                ...layout,
                editions,
              },
              'silent',
            )
        }
        if (finished.type === 'analyze_product_image') {
          const prompt = finished.steps[0]?.output?.prompt_zh
          if (typeof prompt === 'string' && !writer.current.prompt) edit({ prompt })
        }
        if (finished.type === 'extract_product_mask') inspect(0)
        toastFor((names[finished.type] || '任务') + '已完成')
        void api
          .service()
          .then(setService)
          .catch(() => setOffline(true))
      }
      if (finished.status === 'failed') toastFor(finished.error_message || '任务失败，请在队列重试')
    }
    setTasks(fresh)
    setOffline(false)
  })
  // A candidate can finish while the project is closed. Reconnect it without resubmitting.
  useEffect(() => {
    if (!seed.catalog) return
    const editions = { ...writer.current.editions }
    let changed = false
    for (const [key, e] of Object.entries(editions)) {
      if (!e.job) continue
      const task = seed.tasks.find((t) => t.id === e.job && t.status === 'succeeded')
      const id = task?.steps
        .map((step) => step.output?.version_id)
        .filter(Boolean)
        .at(-1)
      if (typeof id === 'string' && seed.catalog.versions.some((v) => v.id === id)) {
        editions[key] = resolvedCandidate(e, id)
        editions[id] ??= inheritProtection(e)
        changed = true
      }
    }
    if (changed) edit({ editions }, 'silent')
  }, [seed])
  const [requery, recheck] = useState(0)
  useEffect(() => {
    if (!id || (!running && !offline && !requery)) return
    let stop = false,
      timer = 0,
      delay = 500
    const poll = async () => {
      try {
        const fresh = await api.tasks(id)
        if (stop) return
        await sync(fresh)
        delay = document.hidden ? 3500 : 500
        if (!fresh.some(active)) {
          recheck(0)
          return
        }
      } catch {
        if (!stop) setOffline(true)
        delay = Math.min(delay * 2, 10000)
      }
      if (!stop) timer = window.setTimeout(poll, delay)
    }
    timer = window.setTimeout(poll, 350)
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [id, running?.id, offline, requery])
  // Opening the queue refreshes once; only active/offline tasks keep polling.
  useEffect(() => {
    if (!id || page !== 'queue' || running || offline || requery) return
    let live = true
    api
      .tasks(id)
      .then((fresh) => {
        if (live) void sync(fresh)
      })
      .catch(() => {
        if (live) setOffline(true)
      })
    return () => {
      live = false
    }
  }, [id, page, running?.id, offline, requery])
  useEffect(() => {
    if (page === 'home')
      api
        .projects()
        .then(setProjects)
        .catch(() => toastFor('项目列表刷新失败'))
    if (page === 'models')
      api
        .service()
        .then(setService)
        .catch(() => toastFor('模型状态获取失败'))
  }, [page])
  function choose(where: 'product' | 'reference' | 'new' = 'product') {
    if (lock.current || busy) {
      toastFor('正在处理中，请稍后再导入图片')
      return
    }
    purpose.current = where
    input.current?.click()
  }
  function trialSourceEdition() {
    const boards = Object.fromEntries(
      service.channels.map((c) => [
        c.key,
        { ...defaultBoard, fill: 'solid' as const, paper: '#ffffff' },
      ]),
    )
    return { ...blank, boards }
  }
  async function reviseTrial(file: File, trial: TrialDraft, sourceId?: string) {
    if (writer.pending) await writer.flush()
    if (writer.pending || writer.status === '版本冲突') throw Error('请先完成画布保存再继续')
    const ref = sourceId ?? (await api.upload(id, file)).id
    const version = await api.saveTrial(id, ref, trial)
    await refresh()
    const { channel_key: ratio, scene } = trial.options
    const current = writer.current
    const description = backdrops.find((b) => b.key === scene)!.prompt
    const previous = backdrops.find((b) => current.prompt.startsWith(b.prompt))
    edit({
      asset: ref,
      right: version.id,
      selected: 'b',
      pair: false,
      previewLight: false,
      ratio,
      ratios: { a: current.ratios?.a ?? current.ratio, b: ratio },
      prompt: previous
        ? description + current.prompt.slice(previous.prompt.length)
        : current.prompt || description,
      editions: { ...current.editions, [ref]: current.editions[ref] || trialSourceEdition() },
      ...layout,
    })
    setPage(null)
    toastFor('已保存新的试拍版本，原图和旧版本已保留')
  }
  async function createRepair(
    targetFile: File,
    referenceFile: File,
    options?: { name?: string; zones?: RepairRect[]; trustedSource?: boolean },
  ) {
    if (writer.pending) await writer.flush()
    if (writer.pending || writer.status === '版本冲突')
      throw Error('请先完成当前项目的画布保存，再新建原图修复项目')
    await validateImage(targetFile)
    await validateImage(referenceFile)
    const fallback = targetFile.name.replace(/\.[^.]*$/, '').slice(0, 150) + ' · 原图修复'
    const title = (options?.name || fallback).slice(0, 180) || '原图修复'
    const project = await api.create(title)
    const target = await api.upload(project.id, targetFile)
    const reference = await api.upload(project.id, referenceFile)
    const zones = (options?.zones ?? []).slice(0, 12).map((zone, i) => ({
      id: 'seed-' + project.id.slice(0, 8) + '-' + i,
      name: ['品牌标识', '包装小字'][i] || '细节 ' + (i + 1),
      checked: false,
      x: zone.x,
      y: zone.y,
      w: zone.w,
      h: zone.h,
    }))
    const seedEdition = zones.length
      ? {
          zones,
          ...(options?.trustedSource
            ? {
                sourceHints: zones.map((zone) => ({
                  zoneId: zone.id,
                  referenceAssetId: reference.id,
                  x: zone.x,
                  y: zone.y,
                  w: zone.w,
                  h: zone.h,
                })),
              }
            : {}),
        }
      : undefined
    const state = readState({
      asset: target.id,
      selected: 'a',
      ref: reference.id,
      left: '',
      right: '',
      ...(seedEdition ? { editions: { [target.id]: seedEdition } } : {}),
    })
    await api.save(project.id, 0, { studio: state })
    showWork(undefined)
    await open(project.id, false, 'repair')
  }
  async function create(
    name: string,
    sku?: string,
    file?: File,
    setup?: Pick<Doc, 'ratio' | 'prompt'> & { trial?: TrialDraft },
    entry?: CanvasEntry,
  ) {
    if (writer.pending) throw Error('请先完成画布保存再新建项目')
    if (file) await validateImage(file)
    const p = await api.create(name, sku)
    let error = ''
    if (file)
      try {
        const source = await api.upload(p.id, file)
        if (setup) {
          const { trial, ...initial } = setup
          const version = trial ? await api.saveTrial(p.id, source.id, trial) : undefined
          await api.save(p.id, 0, {
            studio: readState({
              ...initial,
              asset: source.id,
              ...(version
                ? {
                    right: version.id,
                    editions: { [source.id]: trialSourceEdition() },
                    selected: 'b',
                    ratios: { a: initial.ratio, b: initial.ratio },
                  }
                : { selected: 'a' }),
            }),
          })
        }
      } catch (e) {
        error = errMsg(e)
      }
    await open(p.id, false, error ? undefined : entry)
    if (error) window.dispatchEvent(new CustomEvent('studio-error', { detail: error }))
  }
  useEffect(() => {
    if (props.missing) toastFor('上次的项目已不存在，已返回创作首页')
    else if (seed.tasks.some((t) => t.status === 'paused')) toastFor('有暂停的任务，可在队列中继续')
    const alert = (e: Event) => toastFor((e as CustomEvent).detail)
    window.addEventListener('studio-error', alert)
    return () => window.removeEventListener('studio-error', alert)
  }, [seed.tasks, props.missing])
  function add(file: File, where = purpose.current) {
    void act(async () => {
      if (demo || where === 'new') {
        if (demo && where === 'reference') {
          const pic = selected!
          await validateImage(file)
          const p = await api.create('精华液 · ' + pic.name)
          await api.upload(p.id, await sampleFile(pic))
          const ref = await api.upload(p.id, file)
          await api.save(p.id, 0, { studio: { ...doc, ref: ref.id } })
          await open(p.id)
        } else
          await create(file.name.replace(/\.[^.]*$/, '').slice(0, 180) || '新项目', undefined, file)
        return
      }
      await validateImage(file)
      const asset = await api.upload(id, file)
      await refresh()
      useAsset(asset, where === 'reference')
    })
  }
  function useAsset(asset: Asset, ref = false) {
    if (ref) edit({ ref: asset.id })
    else
      edit({ asset: asset.id, selected: 'a', ...layout, ref: asset.id === doc.ref ? '' : doc.ref })
    setPage(null)
  }
  function preview(pic: Picture) {
    if (pic.asset) {
      useAsset(pic.asset)
      return
    }
    if (demo && pic.id === a?.id) edit({ selected: 'a' })
    else edit({ right: pic.id, pair: false, selected: 'b' })
  }
  function activate(pic: Picture) {
    if (!pic.version) {
      preview(pic)
      setPage(null)
      return
    }
    void act(async () => {
      await api.activate(id, pic.id)
      await refresh()
      preview(pic)
      setPage(null)
      toastFor('已设为当前版本')
    })
  }
  function submit(type = 'pipeline') {
    if (busy || running || offline) {
      setPage('queue')
      return
    }
    if (!selected) {
      choose()
      return
    }
    const byVersion = ['upscale_image', 'relight_image'].includes(type)
    if (byVersion && !selected.version) {
      toastFor('请先生成并选中一个版本')
      return
    }
    authorize(async () => {
      setPage(null)
      let pid = id,
        source = asset
      if (demo) {
        const p = await api.create('精华液 · ' + selected.name)
        pid = p.id
        source = await api.upload(pid, await sampleFile(selected))
        await api.save(pid, 0, {
          studio: {
            ...doc,
            asset: source.id,
            left: '',
            right: '',
            selected: 'a',
            draft: undefined,
            preview: undefined,
            editions: { [source.id]: design.edition },
            ratios: { a: design.ratio, b: design.ratio },
            ...layout,
          },
        })
      }
      if (!source) throw Error('请导入原图')
      try {
        const job = await api.submit(
          pid,
          type,
          payload({ ...doc, ...design.lightSettings }, source.id, type, selected.version?.id),
        )
        if (demo) {
          await open(pid)
          return
        }
        setTasks((prev) => [job, ...prev.filter((t) => t.id !== job.id)])
        recheck((n) => n + 1)
      } catch (e) {
        if (demo) await open(pid)
        else {
          setPage('queue')
          recheck((n) => n + 1)
        }
        throw e
      }
    })
  }
  function generatePatch(pic: Picture, prompt: string, chat = false) {
    if (!id || running || busy || offline || !prompt.trim()) {
      toastFor('请先打开项目，等待任务结束后再提交')
      return
    }
    authorize(
      async () => {
        setView(chat ? null : 'paint')
        const source =
          pic.asset ??
          (await api.upload(
            id,
            new File([await getBlob(pic.url)], 'candidate-source.png', { type: 'image/png' }),
          ))
        try {
          const job = await api.submit(id, 'generate_product_image', {
            asset_id: source.id,
            prompt: prompt.trim(),
            mode: 'refine',
            reference_asset_id: doc.ref || undefined,
          })
          const editions = writer.current.editions
          const ed = editions[pic.id] ?? blank
          const local = design.draft.local
          const log = chat
            ? [
                ...ed.log,
                {
                  prompt,
                  task: job.id,
                  local,
                  ratio: design.ratio,
                  reply: local ? '选区 01 · 候选' : '背景候选',
                },
              ]
            : ed.log
          edit(
            {
              ...(chat ? { draft: undefined } : {}),
              selected: chat ? design.side : pic.asset ? 'a' : 'b',
              editions: { ...editions, [pic.id]: { ...ed, log, job: job.id } },
            },
            'silent',
          )
          setTasks((prev) => [job, ...prev.filter((t) => t.id !== job.id)])
          recheck((n) => n + 1)
        } catch (e) {
          setPage('queue')
          recheck((n) => n + 1)
          throw e
        }
      },
      '将发送所选整张图片「' +
        pic.name +
        '」' +
        (doc.ref ? '、参考图「' + refAsset?.original_filename + '」' : '') +
        '和提示词「' +
        prompt +
        '」给 AIHubMix，精修生成一张候选图，预计约 0.25 元。手绘选区只在本机合成。',
    )
  }
  function send() {
    if (!doc.chat) return submit()
    if (running) return setPage('queue')
    if (!selected) return choose()
    if (doc.preview) {
      inspect(2)
      toastFor('请先应用或取消预览')
      return
    }
    if (!design.matches || !design.draft.prompt.trim()) {
      inspect(2)
      toastFor('请确认引用的画板并填写要求')
      return
    }
    if (design.previewTone()) return
    if (demo) {
      toastFor('示例可预览高光。请在项目中生成新背景')
      inspect(2)
      return
    }
    if (design.draft.local && !design.edition.strokes.some((l) => l.tool === 'paint'))
      return setPage('paint')
    inspect(2)
    generatePatch(selected, design.draft.prompt, true)
  }
  function command(t: Task, action: string) {
    const run = async () => {
      setPage('queue')
      const job = await api.command(t.id, action)
      setTasks((prev) => prev.map((item) => (item.id === t.id ? job : item)))
      recheck((n) => n + 1)
      if (job.status === 'canceled') await refresh()
    }
    if (action === 'cancel')
      question('取消这次任务？', '已生成的版本会保留。正在执行的步骤结束后停止。', '取消任务', run)
    else if (action === 'retry' || action === 'resume') authorize(run)
    else void act(run)
  }
  return {
    ...state,
    design,
    offer,
    inspectCandidate,
    focusId,
    focus,
    setView,
    generatePatch,
    reviseTrial,
    id,
    textLayer,
    service,
    projects,
    data,
    asset,
    refAsset,
    tasks,
    demo,
    a,
    b,
    selected,
    history,
    current,
    running,
    page,
    home,
    showHome,
    openBatch,
    handoff,
    work,
    showWork: (win?: DeskWindow) => showWork(win),
    analyzeCanvas,
    processOutputs,
    batchStart,
    setPage,
    tab,
    inspect,
    inspector,
    showInspector,
    tool,
    setTool,
    busy,
    offline,
    toast,
    toastFor,
    input,
    purpose,
    confirm,
    question,
    close,
    act,
    refresh,
    changeProject,
    choose,
    create,
    createRepair,
    repairAuto,
    consumeRepairAuto: () => setRepairAuto(false),
    startRepair: () => {
      setRepairAuto(true)
      setView('proof')
    },
    add,
    useAsset,
    preview,
    activate,
    submit,
    send,
    command,
  }
}
export type Studio = ReturnType<typeof useStudio>
