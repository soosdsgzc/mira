import { BatchDrafts, type Operation } from './BatchDrafts'
import { loadRows, useBatchDraft } from './batchDraft'
import { draftApi, productRow, type DraftHeader, nextId, storyApi } from './desk'
import { StoryEditor, StoryReview, type Cursor } from './StoryEditor'
import { exportCopies } from './copywriting'
import {
  detachChangedCopy,
  joinViews,
  outputCount,
  photoCount,
  roles,
  shotCount,
  startStory,
  type Role,
  type Shot,
} from './story'
import { MockNotice } from './MockNotice'
import { useEffect, useMemo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Cloud,
  Download,
  FolderOpen,
  GalleryVertical,
  Grid2X2,
  HardDrive,
  ListChecks,
  LoaderCircle,
  Palette,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { download, getBlob, StudioError, type Output } from './api'
import { errMsg, type Studio } from './studio'
import { sampleFile, samples } from './document'
import { Photo } from './ui'
import { BrandPanel, useBrandLogo } from './BrandPanel'
import { BatchEditor } from './BatchEditor'
import { AutoPromptButton, AutoPromptPanel } from './BatchPrompts'
import {
  affordable,
  batchApi,
  brandConfigured,
  type Suite,
  type SceneTemplate,
  type BrandKit,
  csvFor,
  appendRows,
  defaults,
  labels,
  money,
  validateRows,
  working,
  retryPlan,
  type Command,
  type Consistency,
  type Entry,
  type Job,
  type Quote,
  type Recipe,
} from './batch'

type Prompt = {
  title: string
  body: ReactNode
  action: string
  run: () => Promise<void> | void
  danger?: boolean
}
function Sheet({
  title,
  close,
  children,
  large = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  large?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={'batch ' + (large ? 'bt-room' : 'bt-sheet glass')}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
      onDragEnter={(e) => e.stopPropagation()}
      onDragLeave={(e) => e.stopPropagation()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.stopPropagation()
        e.preventDefault()
      }}
    >
      {children}
    </dialog>
  )
}
function Miniature({ out }: { out: Output }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, set] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => set(entry.isIntersecting), {
      rootMargin: '160px',
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={ref} className="bt-mini">
      {visible && <Picture out={out} />}
    </span>
  )
}
function Picture({ out }: { out: Output }) {
  return <Photo pic={{ ...out, url: out.file_url, name: out.filename }} fit="contain" />
}
const storageKey = 'studio.batch.last'
function lastBatch() {
  try {
    return localStorage.getItem(storageKey) || ''
  } catch {
    return ''
  }
}
function rememberBatch(id: string) {
  try {
    localStorage.setItem(storageKey, id)
  } catch {
    /* 本机存储不可用时只影响“上次任务”快捷入口，不影响当前任务 */
  }
}
const modeNames = { api: '云端模型', mock: '模拟模式', local: '本地模型' }
export function BatchStudio({ s }: { s: Studio }) {
  const seed = s.handoff
  const [tab, go] = useState(
    s.batchStart === 'drafts'
      ? 3
      : !seed && !s.batchStart && lastBatch()
        ? 1
        : 0,
  )
  const [recipes, setRecipes] = useState<Recipe[]>([]),
    [draft, choose] = useState<Recipe>(() => ({
      ...defaults,
      ...(s.batchStart === 'consistent'
        ? { name: '统一柔光 · 多 SKU', seed: Math.floor(Math.random() * 2 ** 32) }
        : {}),
      ...(seed
        ? { channels: [seed.ratio], scene_description: seed.prompt || defaults.scene_description }
        : {}),
    }))
  const [jobs, setJobs] = useState<Job[]>([]),
    [id, target] = useState(lastBatch())
  const [rows, edit] = useState<Entry[]>([]),
    [csv, setCsv] = useState('')
  const [name, rename] = useState(
    (s.batchStart === 'suite' ? '商品套图 · ' : '新品主图 · ') +
      new Date().toLocaleDateString('zh-CN'),
  )
  const [story, setStory] = useState<Shot[] | undefined>(() =>
    s.batchStart === 'suite' ? startStory(seed?.ratio) : undefined,
  )
  const [active, activate] = useState(s.batchStart === 'suite')
  const [grouping, group] = useState(false)
  const [cursor, select] = useState<Cursor>({ product: 0, shot: '' })
  const [reuse, useProof] = useState(true)
  const arranging = !!story && active
  const [quote, price] = useState<Quote>(),
    [prompt, ask] = useState<Prompt>(),
    [out, preview] = useState<Output>()
  const [error, fail] = useState(''),
    [notice, tell] = useState(''),
    [lost, offline] = useState(false),
    [loading, load] = useState(true)
  const [busy, setBusy] = useState(false),
    lock = useRef(false),
    seq = useRef(0)
  const [suites, setSuites] = useState<Suite[]>([])
  const [scenes, setScenes] = useState<SceneTemplate[]>([])
  const [unavailable, setUnavailable] = useState('')
  const [suite, setSuite] = useState<Suite>()
  const [brief, chooseBrief] = useState(seed?.prompt || ''),
    [suiteRatio, chooseRatio] = useState<string>(seed?.ratio ?? '')
  const [beforeProfile, remember] = useState<{ old: Entry[]; applied: Entry[] }>()
  const [brand, setBrand] = useState<BrandKit>()
  const [inheritInk, setInheritInk] = useState(true)
  // The preview and persisted recipe must use the same effective ink.
  const recipe =
    inheritInk && !draft.id && brand
      ? { ...draft, overlay: { ...draft.overlay, ink: brand.text_color } }
      : draft
  const entry = useRef(s.batchStart)
  const [branding, setBranding] = useState(false)
  const [savingBrand, setSavingBrand] = useState(false)
  const [shot, setShot] = useState('')
  const [refreshKey, reloadLibrary] = useState(0)
  const image = useBrandLogo(brand)
  const [filter, filterBy] = useState(false)
  const [matrix, setMatrix] = useState(false)
  const [additional, setAdditional] = useState<string[]>([])
  const snapshot = useMemo(
    () => ({
      name,
      rows,
      csv,
      recipe: draft,
      ...(story ? { story, story_active: arranging } : {}),
      styles: additional,
      suite: suite?.id ?? '',
      inherit_ink: inheritInk,
      ratio: suiteRatio,
      brief,
    }),
    [name, rows, csv, draft, additional, suite, inheritInk, suiteRatio, brief, story, arranging],
  )
  const shelf = useBatchDraft(snapshot)
  const { writer } = shelf
  const trial = jobs.find((j) => j.story?.trial && j.story.draft_id === writer.current?.id)
  const trialDraft = currentDraft()
  function currentDraft() {
    const job = jobs.find((j) => j.id === id) ?? jobs[0]
    return job?.story?.trial ? shelf.items.find((d) => d.id === job.story?.draft_id) : undefined
  }
  const [report, setReport] = useState<Consistency[]>()
  const [promptItemId, showPrompt] = useState<string>()
  const mode = s.service.model.mode
  const current = jobs.find((j) => j.id === id) ?? jobs[0]
  // Resolve the item on every poll so an open panel follows the analysis step.
  const promptItem = current?.items.find((item) => item.id === promptItemId)
  const count = rows.length
  // The editor always represents the first style, even before its first save.
  const extras = additional.flatMap((sid) => {
    const v = recipes.find((x) => x.id === sid)
    return v && sid !== recipe.id && v.channels.join() === recipe.channels.join() ? [v] : []
  })
  const styleRecipes = [recipe, ...extras]
  const currentStyleIds = styleRecipes.map((v) => v.id)
  const styleCount = suite?.shots.length ?? styleRecipes.length
  const channels = suite?.channels.includes(suiteRatio)
    ? [suiteRatio]
    : (suite?.channels ?? recipe.channels)
  const unit = suite ? '个镜头' : '种风格'
  const total = count * styleCount * channels.length
  const isSuite = !!current?.workflow_id
  const pausing = !!current && working(current) && current.counts.paused > 0
  const previewItem =
    out && current?.items.find((item) => item.exports.some((e) => e.file_url === out.file_url))
  const reportNote = report?.every((r) => r.note === report[0].note) ? report[0]?.note : undefined
  const visibleItems = (current?.items || []).filter(
    (it) =>
      (!filter || !current.counts.failed || it.status === 'failed') &&
      (!shot || it.style_key === shot),
  )
  if (isSuite && !shot) {
    const order = (key?: string | null) => current.styles.findIndex((style) => style.key === key)
    visibleItems.sort((a, b) => order(a.style_key) - order(b.style_key))
  }
  const blocked = quote && !affordable(quote)
  const outputs = current?.items.flatMap((x) => x.exports) || []
  function problem(e: unknown) {
    fail(
      errMsg(e) +
        (e instanceof StudioError && e.code === 'BUDGET_EXCEEDED'
          ? '。可减少商品数量或切换到模拟模式。'
          : ''),
    )
  }
  async function run(action: () => Promise<void> | void) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    fail('')
    tell('')
    try {
      await action()
    } catch (e) {
      problem(e)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!seed?.files.length) return
    void run(async () => {
      const loaded = await batchApi.inspect(seed.files)
      const profile = seed.profile
      const rows = profile
        ? loaded.map((r, i) =>
            i === 0 ? { ...r, ...productRow(profile), facts: profile.facts } : r,
          )
        : loaded
      edit(rows)
      if (rows.length > 1 && rows.length <= 6) group(true)
      rename(
        (profile?.name || rows[0]?.product_name || '商品').slice(0, 88) +
          ' · ' +
          (s.batchStart === 'suite' ? '套图' : '新品主图'),
      )
      tell(
        '已带入 ' +
          rows.length +
          ' 张图片' +
          (seed.prompt ? '、场景' : '') +
          '和 ' +
          seed.ratio +
          ' 画幅',
      )
    })
  }, [seed])
  function selectSuite(suite?: Suite) {
    setSuite(suite)
    if (suite && suiteRatio && !suite.channels.includes(suiteRatio)) {
      chooseRatio('')
      tell('当前模板没有该规格，已改为全部画幅')
    }
  }
  function editProducts(next: Entry[]) {
    const revised = detachChangedCopy(rows, next)
    edit(revised)
    if (revised !== next) tell('商品资料已更改，请重新核对文案。原文案保留在文案记录中')
    return revised
  }
  function analyze(index: number) {
    const entry = rows[index]
    if (!entry) return
    s.showWork({
      view: 'analysis',
      target: 'batch',
      seed: { files: [entry.file], prompt: '', ratio: '1:1' },
      apply: (p) => {
        const applied = rows.map((row, i) =>
          i === index
            ? {
                ...row,
                product_name: p.name,
                facts: p.facts || row.facts,
                selling_point: productRow(p).selling_point || row.selling_point,
              }
            : row,
        )
        const revised = editProducts(applied)
        remember({ old: rows, applied: revised })
        if (revised === applied) tell('已更新第 ' + (index + 1) + ' 行的商品名和卖点，可撤回')
      },
    })
  }
  function clearEditor() {
    writer.reset()
    setStory(undefined)
    activate(false)
    select({ product: 0, shot: '' })
    useProof(true)
    choose(defaults)
    setSuite(undefined)
    chooseRatio('')
    chooseBrief('')
    edit([])
    setCsv('')
    setAdditional([])
    remember(undefined)
    setInheritInk(true)
    rename('新品主图 · ' + new Date().toLocaleDateString('zh-CN'))
  }
  async function browseDrafts() {
    if (shelf.phase !== 'conflict') await writer.flush()
    await shelf.refresh()
    go(3)
  }
  function pickDraft(item: DraftHeader, op: Operation) {
    const action = async () => {
      const conflict = shelf.phase === 'conflict'
      if (!conflict) await writer.flush()
      if (op === 'discard') {
        await draftApi.discard(item)
        if (writer.current?.id === item.id) clearEditor()
        shelf.forget(item.id)
        tell('已移除草稿，已提交任务与原图保留')
        return
      }
      const saved = await draftApi.load(item.id)
      if (saved.revision !== item.revision) {
        await shelf.refresh()
        throw Error('这份草稿刚刚有变更，请核对后再试')
      }
      const d = saved.data
      const selected = suites.find((t) => t.id === d.suite)
      if (!d.story && d.suite && !selected) throw Error('套图模板未就绪，请刷新后重试')
      const old = await loadRows(d)
      const next = op === 'append' ? appendRows(old, rows) : op === 'replace' ? rows : old
      const recipeLost = d.recipe.id && !recipes.some((r) => r.id === d.recipe.id)
      const styles = d.styles.filter((id) => recipes.some((r) => r.id === id))
      writer.adopt(saved, old)
      setStory(d.story)
      activate(!!d.story && d.story_active !== false)
      select({ product: 0, shot: '' })
      useProof(true)
      setSuite(selected)
      chooseBrief(d.brief)
      chooseRatio(d.ratio)
      choose(recipeLost ? { ...d.recipe, id: '' } : d.recipe)
      setInheritInk(d.inherit_ink)
      setAdditional(styles)
      remember(undefined)
      setCsv(op === 'restore' ? d.csv : op === 'replace' ? csv : '')
      rename(d.name)
      edit(next)
      go(0)
      tell(
        recipeLost || styles.length < d.styles.length
          ? '部分配方已移除，请重新核对风格后再提交'
          : op === 'restore'
            ? '已恢复草稿，未提交任务'
            : op === 'append'
              ? '已追加商品，请核对 SKU'
              : '已替换商品，请核对素材',
      )
    }
    if (shelf.phase === 'conflict' && op !== 'restore') {
      fail('当前修改与另一窗口冲突，请先另存副本')
      return
    }
    if (op === 'restore' && shelf.phase !== 'conflict') {
      void run(action)
      return
    }
    const remove = op === 'discard'
    const label = remove
      ? '移除草稿'
      : op === 'append'
        ? '追加商品'
        : op === 'replace'
          ? '替换素材'
          : '重新读取'
    ask({
      title: label + '？',
      body: (
        <>
          <strong>{item.name || '未命名批次'}</strong>
          <p>
            {remove
              ? '将移除这份本机草稿，原图和已提交任务会保留。'
              : op === 'append'
                ? '将当前 ' +
                  count +
                  ' 件商品追加到原有 ' +
                  item.count +
                  ' 件之后。保留这份草稿原有的设置。'
                : op === 'replace'
                  ? '将此草稿中的 ' +
                    item.count +
                    ' 件商品替换为当前 ' +
                    count +
                    ' 件。保留此草稿的名称与配方。'
                  : '将放弃本窗口尚未保存的修改，载入最新版本。'}
          </p>
        </>
      ),
      action: '确认' + label,
      danger: op !== 'append',
      run: action,
    })
  }
  function showJob(newId: string) {
    target(newId)
    rememberBatch(newId)
    filterBy(false)
    setMatrix(false)
    setShot('')
    setReport(undefined)
    go(1)
  }
  function update(job: Job) {
    setJobs((old) => old.map((j) => (j.id === job.id ? job : j)))
  }
  async function refresh() {
    const version = ++seq.current
    const [a, b] = await Promise.all([batchApi.recipes(), batchApi.jobs()])
    if (seq.current !== version) return
    setRecipes(a)
    setJobs(b)
    offline(false)
  }
  useEffect(() => {
    refresh()
      .catch(problem)
      .finally(() => load(false))
  }, [])
  useEffect(() => {
    let live = true
    // Optional v1.9 catalog failures must not hide older jobs or recipes.
    Promise.allSettled([
      batchApi.sceneTemplates(),
      batchApi.suiteTemplates(),
      batchApi.brandKit(),
    ]).then(([sceneResult, suiteResult, brandResult]) => {
      if (!live) return
      const presets = sceneResult.status === 'fulfilled' ? sceneResult.value : []
      const templates = suiteResult.status === 'fulfilled' ? suiteResult.value : []
      const kit = brandResult.status === 'fulfilled' ? brandResult.value : undefined
      const problems: string[] = []
      for (const [name, result] of [
        ['场景模板', sceneResult],
        ['套图模板', suiteResult],
        ['品牌套件', brandResult],
      ] as const) {
        if (result.status === 'rejected') problems.push(name + '加载失败，' + errMsg(result.reason))
        else if (Array.isArray(result.value) && !result.value.length) problems.push('暂无' + name)
      }
      setUnavailable(problems.join('。'))
      setScenes(presets)
      setSuites(templates)
      setSuite((prev) => prev && (templates.find((t) => t.id === prev.id) ?? prev))
      if (entry.current === 'suite') {
        if (templates.length) selectSuite(templates[0])
      }
      if (entry.current === 'brand') {
        if (kit) setBranding(true)
      }
      entry.current = undefined
      setBrand(kit)
    })
    return () => {
      live = false
    }
  }, [refreshKey])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => tell(''), 4500)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    let live = true
    price(undefined)
    if (count && tab === 0 && !arranging)
      batchApi
        .quote(count * styleCount)
        .then((v) => {
          if (live) price(v)
        })
        .catch((e) => {
          if (live) problem(e)
        })
    return () => {
      live = false
    }
  }, [count, styleCount, tab, arranging])
  useEffect(() => {
    if (tab !== 1 || !current || !working(current) || busy) return
    let live = true,
      timer: number
    async function poll(jobId: string) {
      const version = seq.current
      try {
        const job = await batchApi.job(jobId)
        if (live && version === seq.current) {
          offline(false)
          update(job)
        }
      } catch {
        if (live) {
          offline(true)
          timer = window.setTimeout(() => poll(jobId), 4500)
        }
      }
    }
    timer = window.setTimeout(() => poll(current.id), 1500)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [tab, current, busy])
  function leave(project?: string) {
    if (lock.current) return
    function done() {
      if (project && s.writer.pending) {
        fail('请先返回单图，完成画布保存后再切换项目')
        return
      }
      if (project && project !== s.id) s.changeProject(project)
      else if (project) s.setPage(null)
      else s.close()
    }
    if (shelf.phase === 'conflict' || shelf.phase === 'failed') {
      ask({
        title: '草稿尚未保存',
        body: <p>{shelf.error}。可返回重试或另存副本，直接离开会丢失本窗口未保存的修改。</p>,
        action: '放弃本次修改并离开',
        danger: true,
        run: done,
      })
    } else if (writer.dirty)
      void run(async () => {
        await writer.flush()
        done()
      })
    else done()
  }
  function read(files: File[], table?: File) {
    void run(async () => {
      if (photoCount(rows) + files.length > 30) throw Error('每批最多 30 张商品图')
      if (table) {
        const imported = await batchApi.inspect([...rows.map((r) => r.file), ...files], table)
        const next = imported.map((r) => ({ ...rows[r.index], ...r }))
        setCsv(table.name)
        if (editProducts(next) === next) tell('已按表格匹配，请核对各行商品信息')
      } else {
        const added = await batchApi.inspect(files)
        edit(appendRows(rows, added))
      }
    })
  }
  function demo() {
    void run(async () => {
      const files = await Promise.all([sampleFile(samples[1]), sampleFile(samples[3])])
      const data = await batchApi.inspect(files)
      edit(
        data.map((r, i) => ({
          ...r,
          sku_id: 'LUNE-0' + (i + 1),
          product_name: i ? '深海修护' : '晨露沁润',
          selling_point: i ? '夜间修护精华液' : '保湿精华液',
          price: i ? '329' : '299',
        })),
      )
      if (!suite && !recipe.id)
        choose({
          ...recipe,
          texts: {
            ...defaults.texts!,
            brand: brand?.brand_name ? '' : 'L U N E',
            price: brand?.price_prefix ? '{price}' : '¥{price}',
          },
          overlay: { ...recipe.overlay, veil: 0.22 },
        })

      rename('LUNE · 精华系列')
    })
  }
  async function save(copy = false) {
    if (recipe.upscale_target === '4K' && mode === 'api')
      throw Error('云端批量仅支持 2K，请先更换配方')
    if (!recipe.name.trim()) throw Error('请填写配方名称')
    if (recipe.id && !copy) return recipe
    const base = copy ? recipe.name.slice(0, 115) + ' · 副本' : recipe.name.trim()
    let unique = base
    for (let i = 2; recipes.some((v) => v.name === unique); i++)
      unique = base.slice(0, 110) + ' · ' + i
    const saved = await batchApi.save({ ...recipe, id: '', name: unique })
    setRecipes((prev) => [saved, ...prev])
    choose(saved)
    setInheritInk(false)

    return saved
  }
  async function checkPrice(n: number) {
    const v = await batchApi.quote(n)
    if (tab === 0) price(v)
    if (v.mode !== mode || v.count !== n) throw Error('运行模式已改变，请重新打开应用')
    if (!affordable(v))
      throw new StudioError('BUDGET_EXCEEDED', '本月额度不足，剩余 ' + money(v.remaining!))
    return v
  }
  function write(index: number) {
    const item = rows[index]
    if (!item) return
    s.showWork({
      view: 'copy',
      product: item,
      target: 'batch',
      adopt: (info, value, sync) => {
        const applied = rows.map((r, i) =>
          i !== index
            ? r
            : {
                ...r,
                listing: value,
                facts: info.facts,
                product_name: sync ? value.title : info.name,
                selling_point: sync ? value.points[0] : info.features,
              },
        )
        remember({ old: rows, applied })
        edit(applied)
        tell('文案已保存并带回套图，可撤回资料修改')
      },
    })
  }
  function arrange() {
    if (!story) setStory(startStory(suiteRatio || undefined))
    activate(true)
    go(0)
  }
  function resumeProof(item: DraftHeader) {
    if (item.id === writer.current?.id) arrange()
    else pickDraft(item, 'restore')
  }
  function frameLabel(job: Job, id: string) {
    const frame = job.story?.frames[job.items.findIndex((v) => v.id === id)]
    if (!frame) return ''
    return (
      (frame.reused ? '沿用试稿' : frame.method === 'ai' ? 'AI 场景' : '本机') +
      ' · ' +
      (frame.fallback ? '主图替代' : roles[frame.role as Role])
    )
  }
  function confirmStory(single: boolean) {
    if (!story || !count) return
    void run(async () => {
      const head = await writer.flush()
      if (!head?.revision) throw Error('请先保存草稿')
      const request = nextId()
      const body = {
        revision: head.revision,
        intent: single ? ('trial' as const) : ('all' as const),
        product: Math.min(cursor.product, count - 1),
        shot: (story.find((v) => v.key === cursor.shot) ?? story[0]).key,
        reuse,
      }
      const estimate = await storyApi.quote(head.id, body)
      if (estimate.mode !== mode) throw Error('运行模式已改变，请刷新后再核对')
      if (estimate.ai && !s.service.model.ready) throw Error('模型未就绪，可把 AI 镜头改为本机布景')
      const existing = single && estimate.lines[0].proof
      const paid = estimate.ai && estimate.mode === 'api'
      ask({
        title: single ? '核对单张试稿' : '核对整套商品图',
        body: <StoryReview trial={single} quote={estimate} />,
        action: existing
          ? '查看已有试稿'
          : paid
            ? '确认付费并开始'
            : single
              ? '只做这一张'
              : '确认制作整套',
        run: async () => {
          const frozen = await writer.forSubmit()
          try {
            if (head.id !== frozen.id || head.revision !== frozen.revision)
              throw Error('资料已更新，请重新核对')
            const created = await storyApi.publish(head.id, body, estimate.digest, request)
            setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)])
            showJob(created.id)
            if (!single) {
              shelf.forget(head.id)
              clearEditor()
            } else {
              useProof(true)
              tell('草稿已保留，查看试稿后可返回套图继续')
            }
          } catch (e) {
            if (!(e instanceof StudioError) || e.code === 'OFFLINE') {
              go(1)
              await refresh().catch(() => offline(true))
              throw Error('尚未确认提交结果，请在任务与结果中核对，避免重复提交')
            }
            throw e
          } finally {
            writer.release()
          }
        },
      })
    })
  }
  function confirmation() {
    void run(async () => {
      if (rows.some((r) => r.views?.length))
        throw Error('这批商品含同款角度，请切回「商品套图」制作，或在管理角度中先拆开')
      validateRows(rows)
      if (
        suite &&
        brief.trim() &&
        suite.shots.some((shot) => shot.scene_description.length + brief.trim().length + 6 > 500)
      )
        throw Error('请先缩短套图的补充场景要求')
      await writer.flush()
      const plans = suite ? [suite] : styleRecipes
      if (mode === 'api' && plans.some((v) => v.upscale_target === '4K'))
        throw Error('云端批量仅支持 2K，请先更换配方')
      const checked = await batchApi.inspect(
        rows.map((r) => r.file),
        csvFor(rows),
        plans,
      )
      if (checked.length !== count || checked.some((r, i) => r.sku_id !== rows[i].sku_id.trim())) {
        editProducts(checked.map((r) => ({ ...rows[r.index], ...r })))
        throw Error('已清理编号中的特殊字符，请核对后再提交')
      }
      const prefix = brand?.price_prefix
      const usesPrefix =
        prefix && plans.some((p) => p.overlay.enabled && p.texts?.price?.includes('{price}'))
      const incomplete =
        usesPrefix &&
        checked.filter((row) => !row.price.trim() || row.price.trim().startsWith(prefix)).length
      const v = await checkPrice(count * styleCount)
      price(v)
      ask({
        title: '确认启动批次',
        body: (
          <>
            <strong>{name}</strong>
            {suite && (
              <div className="bt-confirm-suite">
                <strong>{suite.name}</strong>
                <span>{suite.shots.map((x) => x.name).join('　·　')}</span>
                {brief.trim() && <p className="bd-check">{brief}</p>}
              </div>
            )}
            <div className="bt-cost">
              {count} 个 SKU × {styleCount} {unit} × {channels.length} 个规格 <b>{total} 张 PNG</b>
            </div>
            <p>
              {suite
                ? '共处理 ' + count * styleCount + ' 个镜头'
                : styleRecipes.map((x) => x.name).join('、')}{' '}
              · {channels.join('、')}。{!suite && !recipe.id && '本次配方会保存到本机。'}
              每件商品的每个{suite ? '镜头' : '风格'}都会创建独立项目。
            </p>
            {plans.every((p) => !p.overlay.enabled) ? (
              <p>本批次不叠加文字和品牌 Logo。</p>
            ) : (
              brandConfigured(brand) && (
                <p>
                  开启文字叠加的风格将使用「{brand?.brand_name || '本机品牌套件'}
                  」，后续修改不影响本批次。
                </p>
              )
            )}
            {!!incomplete && (
              <p>
                有 {incomplete} 件商品价格为空或已带「{prefix}
                」。空价格会留白，已有的价格前缀只显示一次。
              </p>
            )}
            <div className="bt-cost">
              {modeNames[mode]} · 预计费用 <b>{money(v.cost)}</b>
            </div>
            {mode === 'api' ? (
              <p>
                将向 DeepSeek 和 AIHubMix
                发送必要的商品图、场景描述和自动生成的提示词，按实际用量计费。
                {v.remaining !== null ? '本月剩余 ' + money(v.remaining) + '。' : ''}
                停止任务无法撤销已发出的请求。
              </p>
            ) : (
              <p>图片与表格留在本机，本次不产生云端费用。</p>
            )}
          </>
        ),
        action: mode === 'api' ? '确认付费并开始' : '确认开始',
        run: async () => {
          const head = await writer.forSubmit()
          const approved = {
            ...v,
            draft: head,
            suiteNote: suite ? brief.trim() : undefined,
            suiteChannels: suite ? channels : undefined,
          }
          let sending = false
          try {
            const plan = suite ?? (await save())
            sending = true
            const created =
              'shots' in plan
                ? await batchApi.submit(name, plan, checked, approved)
                : await batchApi.submit(name, plan, checked, approved, [plan, ...extras])
            setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)])
            showJob(created.id)
            writer.reset()
            shelf.forget(head.id)
            remember(undefined)
            edit([])
            setCsv('')
            rename('新品主图 · ' + new Date().toLocaleDateString('zh-CN'))
          } catch (e) {
            writer.release()
            if (sending && (!(e instanceof StudioError) || e.code === 'OFFLINE')) {
              go(1)
              await refresh().catch(() => offline(true))
              throw Error('未能确认创建结果。请刷新任务列表核对是否已创建，避免重复提交。')
            }
            throw e
          }
        },
      })
    })
  }
  function act(j: Job, action: Command) {
    async function send() {
      const next = await batchApi.command(j.id, action)
      update(next)
      offline(false)
      if (action === 'retry-failed') {
        filterBy(false)
        if (next.counts.failed === j.counts.failed) tell('未重新排队，请检查合规提示或原始素材')
      }
    }
    if (action === 'pause') return void run(send)
    const cancel = action === 'cancel',
      retry = action === 'retry-failed'
    void run(async () => {
      const plan = retryPlan(j)
      const n = retry ? plan.generate : j.counts.paused
      const q = !cancel && n ? await checkPrice(n) : null
      ask({
        title: cancel ? '取消本批未完成任务？' : retry ? '重试失败项？' : '继续处理剩余商品？',
        action: cancel ? '确认取消' : retry ? '确认重试' : '确认继续',
        danger: cancel,
        body: (
          <>
            <strong>{j.name}</strong>
            <p>
              {cancel
                ? '已导出的 PNG 和项目会保留。进行中的云端请求仍可能计费。'
                : retry && n === 0
                  ? plan.exportOnly === plan.count
                    ? '仅重新尝试导出，不产生额外模型费用。'
                    : '重新关联原任务进度，不创建新的模型任务。'
                  : (retry
                      ? '仅重试失败项，保留成功项。若因文案违规失败，请先修改文案并新建批次。'
                      : '恢复暂停的任务。') +
                    (mode === 'api'
                      ? '会向模型服务发送商品图与必要提示词，按实际用量计费。'
                      : '本机处理，不产生云端费用。')}
            </p>
            {q && (
              <p>
                按 {n} 件完整流程预估 {money(q.cost)}
                {retry &&
                  plan.exportOnly > 0 &&
                  '，其余 ' + plan.exportOnly + ' 项仅重新导出，不另收模型费用。'}
              </p>
            )}
          </>
        ),
        run: send,
      })
    })
  }
  function openRecipe(v: Recipe) {
    activate(false)
    setSuite(undefined)
    choose(v)
    setInheritInk(!v.id)
    setAdditional([])
    setReport(undefined)
    go(0)
    tell('已套用「' + v.name + '」')
  }
  function pickRecipe(v: Recipe) {
    choose(v)
    setInheritInk(!v.id)
    setAdditional([])
    setReport(undefined)
  }
  function toggleStyle(id: string) {
    if (!id || id === recipe.id) return
    const ids = extras.map((v) => v.id)
    if (ids.includes(id)) setAdditional(ids.filter((x) => x !== id))
    else if (ids.length < 2) setAdditional([...ids, id])
  }
  function revise(next: Recipe) {
    if (next.channels.join() !== recipe.channels.join() && extras.length) {
      setAdditional([])
      tell('规格已更改，请重新选择同规格的附加风格')
    }
    if (next.overlay.ink !== recipe.overlay.ink) setInheritInk(false)
    choose(next)
  }
  function reportNow() {
    if (!current) return
    void run(async () => {
      const styles = (current.styles || []).length > 1 || isSuite ? current.styles : null
      const result = styles
        ? await Promise.all(styles.map((x) => batchApi.consistency(current.id, x.key)))
        : [await batchApi.consistency(current.id)]
      setReport(result)
    })
  }
  function remove(v: Recipe) {
    ask({
      title: '删除配方？',
      body: '将从本机删除「' + v.name + '」，已创建批次的快照不变。',
      action: '删除配方',
      danger: true,
      run: async () => {
        await batchApi.remove(v.id)
        setRecipes((all) => all.filter((x) => x.id !== v.id))
        if (recipe.id === v.id) pickRecipe(defaults)
        else setAdditional((old) => old.filter((x) => x !== v.id))
      },
    })
  }
  function toTools(outputs: Output[]) {
    void run(async () => {
      await writer.flush()
      await s.processOutputs(
        outputs.map((o) => ({ name: o.filename, ratio: o.channel_key, data: o.file_url })),
        async (file) => {
          if (rows.length >= 30) throw Error('当前草稿已满 30 件，请另开新批次')
          const added = await batchApi.inspect([file])
          edit(appendRows(rows, added))
          preview(undefined)
          go(0)
          tell('已将处理结果加入当前批次')
        },
      )
    })
  }
  function take(url: string, filename: string) {
    void run(async () => {
      const message = await download(await getBlob(url), filename)
      preview(undefined)
      tell(message || '已开始下载')
    })
  }
  const indicator = busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />
  return (
    <Sheet title="批量工作台" close={() => leave()} large>
      {mode === 'mock' &&
        !(tab === 0 && arranging) &&
        !(
          tab === 1 &&
          current?.story &&
          current.story.frames.every((v) => v.method === 'local')
        ) && <MockNotice className="bt-mock-warning" />}
      <div className="bt-head">
        <h2>
          <Grid2X2 size={20} />
          批量工作台
        </h2>
        <div className="bt-nav">
          <button aria-pressed={tab === 0 && arranging} disabled={busy} onClick={arrange}>
            商品套图
          </button>
          {[
            '新建批次',
            '任务与结果',
            '我的配方',
            '草稿' + (shelf.items.length ? ' ' + shelf.items.length : ''),
          ].map((label, i) => (
            <button
              disabled={busy}
              aria-pressed={tab === i && (i !== 0 || !arranging)}
              key={i}
              onClick={() => {
                if (i === 3) {
                  void run(browseDrafts)
                  return
                }
                if (i === 0) activate(false)
                go(i)
                if (i) void run(refresh)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="bt-line">
          <button
            aria-label="品牌套件"
            className="btn bevel bt-brand-button"
            disabled={busy}
            title={brand?.brand_name || '品牌套件'}
            onClick={() => {
              if (brand) setBranding(true)
              else
                void run(async () => {
                  setBrand(await batchApi.brandKit())
                  setBranding(true)
                })
            }}
          >
            {image?.url ? <img src={image.url} alt="" /> : <Palette size={16} />}品牌套件
            {brandConfigured(brand) && <i style={{ background: brand?.primary_color }} />}
          </button>
          <small>
            {mode === 'api' ? <Cloud size={15} /> : <HardDrive size={15} />}
            {modeNames[mode]}
          </small>
          <button
            aria-label="刷新批量数据"
            className="btn icon"
            disabled={busy}
            onClick={() =>
              run(async () => {
                reloadLibrary((v) => v + 1)
                await refresh()
                await shelf.refresh()
                if (count && !arranging) price(await batchApi.quote(count * styleCount))
              })
            }
          >
            {indicator}
          </button>
          <button
            aria-label={s.home ? '返回首页' : '返回单图'}
            title={s.home ? '返回首页' : '返回单图'}
            className="btn icon bevel"
            disabled={busy}
            onClick={() => leave()}
          >
            <X size={17} />
          </button>
        </div>
      </div>
      <div className="bt-body" inert={busy}>
        {tab === 0 && arranging ? (
          <StoryEditor
            s={s}
            rows={rows}
            story={story}
            edit={editProducts}
            setStory={setStory}
            cursor={cursor}
            select={select}
            templates={suites}
            classic={() => {
              setSuite(suite ?? suites[0])
              activate(false)
            }}
            brief={brief}
            chooseBrief={chooseBrief}
            analyze={analyze}
            write={write}
            revert={
              beforeProfile?.applied === rows
                ? () => {
                    edit(beforeProfile.old)
                    remember(undefined)
                    tell('已撤回资料修改')
                  }
                : undefined
            }
            name={rename}
            notify={tell}
            run={run}
            brand={brand?.updated_at ?? ''}
            reusable={reuse}
            useProof={useProof}
            proof={trial ? () => showJob(trial.id) : undefined}
          />
        ) : tab === 0 ? (
          <BatchEditor
            {...{
              s,
              recipe,
              scenes,
              suites,
              suite,
              onSuite: selectSuite,
              brief,
              chooseBrief,
              suiteRatio,
              chooseRatio,
              analyze,
              revert:
                beforeProfile?.applied === rows
                  ? () => {
                      edit(beforeProfile.old)
                      remember(undefined)
                      tell('已撤回资料修改')
                    }
                  : undefined,
              unavailable,
              brand,
              logo: image?.url,
              recipes,
              choose: revise,
              pickRecipe,
              styleIds: currentStyleIds,
              toggleStyle,
              rows,
              read,
              demo,
              csv,
            }}
            edit={(v) => {
              editProducts(v)
              if (!v.length) setCsv('')
            }}
            save={() =>
              run(async () => {
                await save(!!recipe.id)
                tell('配方已保存')
              })
            }
          />
        ) : loading ? (
          <div className="bt-empty">正在读取本机数据…</div>
        ) : tab === 3 ? (
          <BatchDrafts
            items={shelf.items}
            current={writer.current?.id}
            count={count}
            suites={suites}
            select={pickDraft}
            fresh={() =>
              void run(async () => {
                await writer.flush()
                clearEditor()
                go(0)
              })
            }
          />
        ) : tab === 2 ? (
          <div className="bt-library">
            <div className="bt-line">
              <h2>我的配方</h2>
              <em>{recipes.length} 份</em>
              <div className="grow" />
              <button className="btn bevel" onClick={() => openRecipe(defaults)}>
                <Plus size={16} />
                新建配方
              </button>
            </div>
            {!recipes.length ? (
              <div className="bt-empty">
                <FolderOpen />
                <h3>还没有保存的配方</h3>
                <p>在新建批次中保存场景、光照、规格和文字模板，下次可直接套用。</p>
              </div>
            ) : (
              <div className="bt-cards">
                {recipes.map((v) => (
                  <div className="glass" key={v.id}>
                    <h3>{v.name}</h3>
                    <small>
                      {v.mode === 'draft' ? '草图' : '精修'} · {v.upscale_target} ·{' '}
                      {v.overlay.enabled ? '叠加文字' : '纯图'}
                    </small>
                    <p>{v.scene_description?.trim() || '自动识别场景'}</p>
                    <em>{v.channels.join('　')}</em>
                    <div className="bt-line">
                      <button className="btn bevel" onClick={() => openRecipe(v)}>
                        套用配方
                      </button>
                      <div className="grow" />
                      <button
                        aria-label={'删除 ' + v.name}
                        className="btn icon"
                        onClick={() => remove(v)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : !current ? (
          <div className="bt-empty">
            <Grid2X2 />
            <h2>还没有批量任务</h2>
            <button className="btn bevel" onClick={() => go(0)}>
              创建第一批
            </button>
          </div>
        ) : (
          <div className="bt-jobs">
            <aside className="bt-rail">
              <h4>
                本机批次 <em>{jobs.length}</em>
              </h4>
              {jobs.map((j) => (
                <button
                  aria-pressed={current.id === j.id}
                  key={j.id}
                  onClick={() =>
                    void run(async () => {
                      showJob(j.id)
                      update(await batchApi.job(j.id))
                    })
                  }
                >
                  <strong className="truncate">{j.name}</strong>
                  <small>
                    {new Date(j.created_at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    · {j.total_items} {j.workflow_id ? '项' : '件'}
                    {j.workflow_name && <span className="bt-workflow">{j.workflow_name}</span>}
                  </small>
                  <em>
                    {labels[j.status] || j.status}　{j.counts.succeeded}/{j.total_items}
                  </em>
                </button>
              ))}
            </aside>
            <div className="bt-result">
              <div className="bt-line">
                <h2 className="truncate">{current.name}</h2>
                <em>{labels[current.status]}</em>
                <div className="grow" />
                {trialDraft && (
                  <button className="btn primary" onClick={() => resumeProof(trialDraft)}>
                    返回套图继续
                  </button>
                )}
                <button className="btn bevel" onClick={() => go(0)}>
                  <Plus size={15} />
                  {count ? '继续编辑' : '新建'}
                </button>
              </div>
              <p>
                {current.workflow_name || current.recipe_name}
                {(current.styles || []).length > 1
                  ? `（${current.styles.length} ${isSuite ? '个镜头' : '种风格'}）`
                  : ''}
                　·　
                {current.story
                  ? '共 ' +
                    outputCount(current) +
                    ' 张 · 已沿用 ' +
                    current.story.frames.filter((v) => v.reused).length +
                    ' 张试稿'
                  : current.total_items + ' 项 × ' + current.channels.length + ' 种规格'}
                　·　创建时预估 {money(current.estimated_cost_cny)}
              </p>
              <div className="bt-meter">
                {current.items.map((row) => (
                  <i key={row.id} data-status={row.status}>
                    <b
                      style={{
                        width:
                          (row.status === 'succeeded' ? 100 : (row.task_progress || 0) * 100) + '%',
                      }}
                    />
                  </i>
                ))}
              </div>
              <div className="bt-line bt-actions">
                {current.story && !current.story.trial && (
                  <button className="btn bevel" onClick={() => setMatrix((v) => !v)}>
                    {matrix ? '查看画廊' : '查看表格'}
                  </button>
                )}
                <span>
                  已出图{' '}
                  <b>
                    {outputs.length} / {outputCount(current)}
                  </b>
                </span>
                {current.counts.failed > 0 && (
                  <button
                    className="bt-bad"
                    aria-pressed={filter}
                    onClick={() => {
                      filterBy(!filter)
                      setShot('')
                    }}
                  >
                    {filter ? '显示全部' : '仅看失败 ' + current.counts.failed}
                  </button>
                )}
                <div className="grow" />
                {pausing && (
                  <button className="btn bevel" disabled>
                    正在暂停…
                  </button>
                )}
                {working(current) && !pausing && (
                  <button className="btn bevel" onClick={() => act(current, 'pause')}>
                    <Pause size={15} />
                    暂停
                  </button>
                )}
                {current.counts.paused > 0 && !pausing && (
                  <button className="btn bevel" onClick={() => act(current, 'resume')}>
                    <Play size={15} />
                    继续
                  </button>
                )}
                {(working(current) || current.counts.paused > 0) && (
                  <button className="btn bevel" onClick={() => act(current, 'cancel')}>
                    <Square size={14} />
                    取消批次
                  </button>
                )}
                {retryPlan(current).count > 0 && !working(current) && (
                  <button className="btn bevel" onClick={() => act(current, 'retry-failed')}>
                    <RotateCcw size={15} />
                    重试失败项
                  </button>
                )}
                {current.items.some((i) => i.status === 'succeeded' && i.exports.length > 0) && (
                  <>
                    <button
                      className="btn bevel"
                      onClick={() => s.showWork({ view: 'selection', jobId: current.id })}
                      title="直接查看已成功导出的成果并批量选稿"
                    >
                      <ListChecks size={15} />
                      批量选稿
                    </button>
                    <button
                      className="btn bevel"
                      onClick={() => s.showWork({ view: 'detail', job: current })}
                    >
                      <GalleryVertical size={15} />
                      做详情页
                    </button>
                  </>
                )}
                {!!outputs.length && outputs.length <= 30 && (
                  <button
                    className="btn bevel"
                    onClick={() => toTools(outputs)}
                    title="把本批已完成的图片带入免费工具箱"
                  >
                    <Wrench size={15} />
                    本机处理
                  </button>
                )}
                {!!current.story?.copies && (
                  <button
                    className="btn bevel"
                    onClick={() =>
                      void run(async () =>
                        tell(await exportCopies(await storyApi.copies(current.id))),
                      )
                    }
                  >
                    <Download size={15} />
                    文案 CSV
                  </button>
                )}
                {!current.story?.trial && (
                  <button className="btn bevel" disabled={!outputs.length} onClick={reportNow}>
                    一致性报告
                  </button>
                )}
                <button
                  className="btn primary"
                  disabled={!outputs.length}
                  onClick={() =>
                    take(
                      '/api/v1/studio-batch/archive/' + current.id,
                      'AI-Studio-' + current.id.slice(0, 8) + '.zip',
                    )
                  }
                >
                  <Download size={16} />
                  下载 ZIP
                </button>
              </div>
              {retryPlan(current).blocked > 0 && (
                <p className="bt-blocked" role="status">
                  有 {retryPlan(current).blocked}{' '}
                  项文案需要修改。请按下方提示调整，再新建批次。重试会跳过这些商品。
                </p>
              )}
              {lost && <p role="alert">暂时离线，正在重新查询。已保留上次的进度。</p>}
              {report && (
                <div className="bt-report" role="status">
                  <div className="bt-line">
                    <h3>一致性辅助报告</h3>
                    <div className="grow" />
                    <button
                      className="btn compact"
                      aria-label="关闭一致性报告"
                      onClick={() => setReport(undefined)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="bt-report-stats">
                    {report.map((row) => {
                      const styleName = current.styles.find(
                        (x) => x.key === row.style_key,
                      )?.recipe_name
                      return (
                        <div key={row.style_key || 'all'}>
                          <div className="bt-line">
                            <strong>{styleName || current.recipe_name}</strong>
                            <b>{row.score === null ? '—' : Math.round(row.score * 100) + '%'}</b>
                          </div>
                          <small>
                            {row.image_count} 张{' '}
                            {row.channel_key ??
                              (current.channels.includes('1:1') ? '1:1' : current.channels[0])}{' '}
                            成图 · {row.shared_layout ? '统一版式' : '版式独立'}
                            {row.shared_seed != null && ' · seed ' + row.shared_seed}
                          </small>
                          {!reportNote && <p>{row.note}</p>}
                        </div>
                      )
                    })}
                  </div>
                  {reportNote && <p>{reportNote}</p>}
                </div>
              )}
              {isSuite && !current.story?.trial && (
                <div className="bt-shot-filters" role="group" aria-label="按镜头筛选">
                  <button aria-pressed={!shot} onClick={() => setShot('')}>
                    全部镜头
                  </button>
                  {current.styles.map((style) => (
                    <button
                      key={style.key}
                      aria-pressed={shot === style.key}
                      onClick={() => {
                        setShot(style.key)
                        filterBy(false)
                      }}
                    >
                      {style.recipe_name}
                    </button>
                  ))}
                </div>
              )}
              {current.story && !matrix ? (
                <div key={shot} className={'sb-results' + (current.story.trial ? ' sb-only' : '')}>
                  {visibleItems.map((it) => {
                    const frame = current.story!.frames[current.items.indexOf(it)]
                    return (
                      <article key={it.id}>
                        <div className="sb-shot-imgs">
                          {it.exports.length ? (
                            it.exports.map((o) => (
                              <button
                                key={o.id}
                                aria-label={
                                  '查看 ' + it.sku_id + ' ' + it.style_name + ' ' + o.channel_key
                                }
                                onClick={() => preview(o)}
                              >
                                <Miniature out={o} />
                                <span>{o.channel_key}</span>
                              </button>
                            ))
                          ) : (
                            <div className="sb-processing">
                              {it.status === 'failed' ? (
                                <CircleAlert size={23} />
                              ) : it.status !== 'paused' && it.status !== 'canceled' ? (
                                <LoaderCircle size={22} className="spin" />
                              ) : null}
                              {labels[it.status] || it.status}{' '}
                              {it.task_progress ? Math.round(it.task_progress * 100) + '%' : ''}
                            </div>
                          )}
                        </div>
                        <div className="sb-shot-info">
                          <div className="sb-row">
                            <strong>{it.style_name}</strong>
                            <div className="grow" />
                            <span>{frameLabel(current, it.id)}</span>
                          </div>
                          <h4>{it.product_name}</h4>
                          <small>
                            {it.sku_id} · {it.original_filename}
                          </small>
                          {current.story!.trial && it.exports[0] && (
                            <>
                              <div className="sb-rule" />
                              <h3>检查这一张试稿</h3>
                              <p>
                                {it.exports[0].width} × {it.exports[0].height} PNG
                              </p>
                              <p>
                                {trialDraft
                                  ? '返回套图后可以改稿。保持照片和镜头设置不变，核对整套时可直接沿用。'
                                  : '这张试稿已保留，可随时下载或进入画布。'}
                              </p>
                              <button
                                className="btn primary"
                                onClick={() => take(it.exports[0].file_url, it.exports[0].filename)}
                              >
                                <Download size={16} />
                                下载试稿
                              </button>
                            </>
                          )}
                          {it.error_message && <p className="bt-bad">{it.error_message}</p>}
                          <div className="sb-row">
                            {frame.method === 'ai' && it.task_id && (
                              <AutoPromptButton item={it} open={() => showPrompt(it.id)} />
                            )}
                            <div className="grow" />
                            <button className="btn compact" onClick={() => leave(it.project_id)}>
                              打开画布
                              <ArrowUpRight size={14} />
                            </button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <div className="bt-matrix" key={shot}>
                  <table>
                    <thead>
                      <tr>
                        <th>{isSuite && '镜头 / '}商品 / SKU</th>
                        {current.channels.map((key) => (
                          <th key={key}>
                            {key}
                            <small>
                              {s.service.channels
                                .find((c) => c.key === key)
                                ?.label.replace(key, '')
                                .trim()}
                            </small>
                          </th>
                        ))}
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleItems.map((it) => (
                        <tr key={it.id}>
                          <td>
                            {isSuite && <span className="bt-shot-name">{it.style_name}</span>}
                            <strong>{it.product_name}</strong>
                            {current.story && (
                              <small>
                                {frameLabel(current, it.id)} · {it.original_filename}
                              </small>
                            )}
                            <small>
                              {it.sku_id}
                              {!isSuite && (current.styles || []).length > 1 && it.style_name
                                ? ' · ' + it.style_name
                                : ''}
                            </small>
                            <em className={it.status === 'failed' ? 'bt-bad' : ''}>
                              {labels[it.status]}{' '}
                              {it.status === 'running' &&
                                Math.round((it.task_progress || 0) * 100) + '%'}
                            </em>
                            {it.error_message && (
                              <small className="bt-bad">{it.error_message}</small>
                            )}
                            {(!current.story || it.task_id) && (
                              <AutoPromptButton item={it} open={() => showPrompt(it.id)} />
                            )}
                          </td>
                          {current.channels.map((k) => {
                            if (
                              current.story &&
                              !current.story.frames[current.items.indexOf(it)]?.channels.includes(k)
                            )
                              return (
                                <td key={k} data-format={k}>
                                  <div className="bt-pending" title="此镜头未选该尺寸">
                                    —
                                  </div>
                                </td>
                              )
                            const o = it.exports.find((v) => v.channel_key === k)
                            return (
                              <td key={k} data-format={k}>
                                {o ? (
                                  <button
                                    className="bt-image"
                                    aria-label={['查看', it.sku_id, isSuite && it.style_name, k]
                                      .filter(Boolean)
                                      .join(' ')}
                                    onClick={() => preview(o)}
                                  >
                                    <Miniature out={o} />
                                  </button>
                                ) : (
                                  <div className="bt-pending">
                                    {it.status === 'running' ? (
                                      <LoaderCircle className="spin" size={18} />
                                    ) : it.status === 'failed' ? (
                                      <CircleAlert className="bt-bad" size={18} />
                                    ) : (
                                      labels[it.status]
                                    )}
                                  </div>
                                )}
                              </td>
                            )
                          })}
                          <td>
                            <button className="btn compact" onClick={() => leave(it.project_id)}>
                              打开画布
                              <ArrowUpRight size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {tab === 0 && (
        <div className="bt-foot">
          <label>
            批次名称
            <input
              aria-label="批次名称"
              maxLength={120}
              disabled={busy}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          {shelf.phase !== 'empty' && (
            <div className="bd-status" role="status" data-state={shelf.phase}>
              {shelf.phase === 'saved' ? (
                <>
                  <Check size={14} />
                  草稿已保存
                </>
              ) : shelf.phase === 'saving' ? (
                <>
                  <LoaderCircle className="spin" size={14} />
                  保存中
                </>
              ) : (
                <>
                  <span title={shelf.error}>
                    {shelf.phase === 'conflict' ? '草稿冲突' : '未保存'}
                  </span>
                  <button
                    className="btn compact"
                    onClick={() =>
                      void run(async () => {
                        if (shelf.phase === 'conflict') await writer.copy()
                        else await writer.flush()
                      })
                    }
                  >
                    {shelf.phase === 'conflict' ? '另存副本' : '重试保存'}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="grow" />
          {arranging ? (
            <>
              <span className="sb-summary">
                {count} 件 × {story.length} 个镜头　<b>共 {shotCount(story) * count} 张</b>
              </span>
              <button
                className="btn bevel sb-try"
                disabled={busy || !count || !name.trim()}
                onClick={() => confirmStory(true)}
              >
                先试一张
              </button>
              <button
                className="btn primary"
                disabled={busy || !count || !name.trim()}
                onClick={() => confirmStory(false)}
              >
                <Play size={15} />
                核对整套
              </button>
            </>
          ) : (
            <>
              <span>
                {count} 件 × {styleCount} {unit} × {channels.length} 规格 <b>共 {total} 张</b>
              </span>
              <span className={blocked ? 'bt-bad' : ''}>
                {blocked ? '预算不足' : '预计'}{' '}
                <b>{quote ? money(quote.cost) : count ? '…' : '¥0.00'}</b>
                {quote && quote.remaining !== null && (
                  <small>本月剩余 {money(quote.remaining)}</small>
                )}
              </span>
              <button
                className="btn primary"
                disabled={
                  busy ||
                  !count ||
                  !quote ||
                  blocked ||
                  (suite ? !suites.some((t) => t.id === suite.id) : !recipe.name.trim()) ||
                  !name.trim() ||
                  !s.service.model.ready ||
                  quote.mode !== mode
                }
                onClick={confirmation}
              >
                <Play size={15} />
                {!s.service.model.ready ? '模型未就绪' : '核对并开始'}
              </button>
            </>
          )}
        </div>
      )}
      {(notice || error || s.toast) && (
        <button
          className={'bt-notice glass ' + (error ? 'bt-bad' : '')}
          onClick={() => {
            fail('')
            tell('')
            s.toastFor('')
          }}
        >
          <span role={error ? 'alert' : 'status'}>{error || notice || s.toast}</span>
          <X size={14} />
        </button>
      )}
      {branding && brand && (
        <Sheet
          title="品牌套件"
          close={() => {
            if (!savingBrand) setBranding(false)
          }}
        >
          <BrandPanel
            kit={brand}
            logo={image?.url}
            missing={image?.failed}
            busy={savingBrand}
            setBusy={setSavingBrand}
            update={setBrand}
            close={() => setBranding(false)}
            done={() => {
              setBranding(false)
              fail('')
              tell('开启文字叠加时，批量与套图导出将自动应用品牌 Logo、强调条与文字')
            }}
          />
        </Sheet>
      )}
      {grouping && rows.length > 1 && (
        <Sheet title="照片分组" close={() => group(false)}>
          <h2>这些照片属于同一件商品吗？</h2>
          <p>
            已带入 {rows.length}{' '}
            张照片。同款会以第一张为主图，其余可以分配给侧面、背面或细节等镜头。选不同商品则每张单独保留。
          </p>
          <div className="bt-line">
            <button className="btn bevel" onClick={() => group(false)}>
              不同商品
            </button>
            <div className="grow" />
            <button
              className="btn primary"
              onClick={() => {
                edit([joinViews(rows[0], rows.slice(1))])
                rename(rows[0].product_name.slice(0, 90) + ' · 商品套图')
                group(false)
                arrange()
              }}
            >
              同一件商品
            </button>
          </div>
        </Sheet>
      )}
      {prompt && (
        <Sheet title={prompt.title} close={() => ask(undefined)}>
          <h2>{prompt.title}</h2>
          {prompt.body}
          <div className="bt-line">
            <button className="btn bevel" onClick={() => ask(undefined)}>
              返回
            </button>
            <div className="grow" />
            <button
              className={'btn ' + (prompt.danger ? 'bevel bt-bad' : 'primary')}
              onClick={() => {
                ask(undefined)
                void run(prompt.run)
              }}
            >
              <Check size={16} />
              {prompt.action}
            </button>
          </div>
        </Sheet>
      )}
      {promptItem && (
        <Sheet title="自动提示词" close={() => showPrompt(undefined)}>
          <AutoPromptPanel
            items={isSuite ? visibleItems : current.items}
            item={promptItem}
            select={showPrompt}
            close={() => showPrompt(undefined)}
            offline={lost}
            simulated={mode === 'mock'}
          />
        </Sheet>
      )}
      {out && (
        <Sheet title="查看成图" close={() => preview(undefined)}>
          <div className="bt-line">
            <h3 className="truncate">
              {previewItem &&
                [previewItem.sku_id, previewItem.style_name].filter(Boolean).join(' · ') + '　'}
              {out.channel_key} · {out.width} × {out.height}
            </h3>
            <div className="grow" />
            <button aria-label="关闭成图" className="btn icon" onClick={() => preview(undefined)}>
              <X />
            </button>
          </div>
          <div className="bt-zoom">
            <Picture out={out} />
          </div>
          <button className="btn bevel" disabled={busy} onClick={() => toTools([out])}>
            <Wrench size={15} />
            本机处理这张
          </button>
          <button
            disabled={busy}
            className="btn primary"
            onClick={() => take(out.file_url, out.filename)}
          >
            <Download size={16} />
            下载 PNG
          </button>
          {error && <p role="alert">{error}</p>}
        </Sheet>
      )}
    </Sheet>
  )
}
