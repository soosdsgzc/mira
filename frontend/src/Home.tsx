import type { Profile, Seed } from './desk'
import { Trial } from './TrialWindow'
import { backdrops } from './trialRender'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Cloud,
  Boxes,
  FolderOpen,
  FileClock,
  HardDrive,
  Layers,
  Plus,
  Search,
} from 'lucide-react'
import { HomeRail } from './HomeRail'
import { HomeTools } from './HomeTools'
import { api, validateImage, type Project } from './api'
import { fromAsset, fromVersion, samples, type Doc, type Picture } from './document'
import type { Studio, CanvasEntry } from './studio'
import { Modal, Photo } from './ui'

import { Brief, Look, looks, covers, gallery, whiteBackdrop } from './Brief'
import { BrandName, MarkPreview } from './StudioMark'

const ACTIVITY_PATTERN = /活动海报|活动创作|组合海报|做活动/
const NEGATED_BEFORE =
  /(?:不要|不需要|不想要|无需|无须|不用|不做|不做成|不弄|不生成|不进入|别做|别弄|别去|别生成|别进入|勿做|勿|不是|并非|禁止|避免|取消|去掉|不)\s*(?:再\s*)?(?:去\s*|做\s*|要\s*|用\s*|进入\s*|打开\s*|生成\s*|套用\s*|弄\s*)?$/
const CONTRAST_CLAUSE = /(?:但是|但|而是|不过|只做|只要|改成|改为|换成)/
const CLAUSE_BREAK = /[，。；,.;!?！？\n]/

function negatedBefore(before: string) {
  return (
    NEGATED_BEFORE.test(before) || /(?:^|[^分特区个级类性识差告离辨])别$/.test(before.trim())
  )
}

// 只有明确要做活动海报/活动创作/组合海报/预热开售时才进入活动工作台；
// 礼盒等普通商品词不触发，否定句与“活动海报别太花”等约束也不会误判。
export function wantsEventWorkspace(prompt: string) {
  for (const sentence of prompt.split(/[，。；,.;!?！？\n]+/)) {
    for (const clause of sentence.split(CONTRAST_CLAUSE)) {
      const match = ACTIVITY_PATTERN.exec(clause)
      if (!match) continue
      if (negatedBefore(clause.slice(0, match.index))) continue
      return true
    }
  }
  // “预热…开售”允许逗号或换行分隔，但不能把被否定的预热与后文开售拼成活动。
  let preheat = false
  for (const match of prompt.matchAll(/预热|开售/g)) {
    let start = match.index ?? 0
    while (start > 0 && !CLAUSE_BREAK.test(prompt[start - 1])) start--
    if (negatedBefore(prompt.slice(start, match.index))) continue
    if (match[0] === '预热') preheat = true
    else if (preheat) return true
  }
  return false
}

export function scenePrompt(current: string, next: string) {
  const previous = [
    whiteBackdrop,
    ...looks.map((l) => l.prompt),
    ...backdrops.map((b) => b.prompt),
  ].find((p) => current.startsWith(p))
  if (!previous) return current.trim() || next
  return (next + current.slice(previous.length)).trim()
}

function Cover({ p }: { p: Project }) {
  const [pic, set] = useState<Picture>()
  useEffect(() => {
    let live = true
    api
      .catalog(p.id)
      .then((data) => {
        const v = data.versions.find((v) => v.is_current)
        if (live)
          set(v ? fromVersion(v, 1) : data.assets[0] ? fromAsset(data.assets[0]) : undefined)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [p.id, p.updated_at])
  return pic ? <Photo pic={pic} /> : <Layers size={26} />
}

function Projects({ s, all, term = '' }: { s: Studio; all: boolean; term?: string }) {
  const [value, query] = useState('')
  const search = all ? value : term
  const [limit, more] = useState(12)
  const list = s.projects.filter((p) =>
    (p.name + ' ' + (p.sku_code || '')).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const example = !search.trim() || '精华液主图 示例'.includes(search.trim())
  return (
    <section className="hs-projects">
      {all && (
        <div className="hs-heading">
          <h2>本机项目</h2>
          <label className="hs-search">
            <Search size={17} />
            <input
              type="search"
              aria-label="搜索项目"
              placeholder="名称或 SKU"
              value={search}
              onChange={(e) => {
                query(e.target.value)
                more(12)
              }}
            />
          </label>
        </div>
      )}
      <div className="hs-grid">
        {example && (
          <button
            className="hs-tile"
            disabled={s.busy}
            onClick={() => (s.demo ? s.close() : s.changeProject(''))}
          >
            <span className="hs-cover hs-duo">
              <Photo pic={samples[1]} />
              <Photo pic={samples[3]} />
            </span>
            <b>精华液主图</b>
            <small>内置示例 · 双图选稿</small>
          </button>
        )}
        {list.slice(0, all ? limit : 5).map((p) => (
          <button
            className="hs-tile"
            key={p.id}
            disabled={s.busy}
            onClick={() => (s.id === p.id ? s.close() : s.changeProject(p.id))}
          >
            <span className="hs-cover">
              <Cover p={p} />
            </span>
            <b className="truncate">{p.name}</b>
            <small className="truncate">
              {p.id === s.id ? '当前项目 · ' : ''}
              {p.sku_code ? p.sku_code + ' · ' : ''}
              {new Date(p.updated_at).toLocaleDateString()}
            </small>
          </button>
        ))}
      </div>
      {all && list.length > limit && (
        <button className="hs-more" onClick={() => more(limit + 12)}>
          显示更多项目 <ChevronDown size={16} />
        </button>
      )}
      {!example && !list.length && <p role="status">没有符合条件的项目，试试其他名称或 SKU。</p>}
    </section>
  )
}

export function Home({ s }: { s: Studio }) {
  const [name, setName] = useState(''),
    [sku, setSku] = useState(''),
    [blank, setBlank] = useState(false)
  const [previewLogo, showLogo] = useState(false)
  const [landing] = useState(() => new URLSearchParams(location.search).get('home'))
  const [trial, tryPhoto] = useState(landing === 'trial')
  const [draftCount, setDraftCount] = useState(0)
  useEffect(() => {
    if (s.page !== 'home') return
    let live = true
    import('./desk')
      .then(({ draftApi }) => draftApi.list())
      .then((rows) => {
        if (live) setDraftCount(rows.length)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [s.page])
  const [recent, setRecent] = useState(false)
  const [query, search] = useState('')
  const [slide, browse] = useState<number>()
  const keyword = query.trim().toLowerCase()
  const scenes = gallery.filter((v) =>
    (v.name + v.category + v.prompt + ('keywords' in v ? v.keywords : ''))
      .toLowerCase()
      .includes(keyword),
  )
  const [hoverLook, highlight] = useState<(typeof looks)[number]>()
  const [previous, remember] = useState<string>()
  const [prompt, describe] = useState(''),
    [ratio, setRatio] = useState<Doc['ratio']>('1:1')
  const [source, setSource] = useState<{ file: File; url: string; profile?: Profile }>(),
    [over, drag] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    editor = useRef<HTMLTextAreaElement>(null),
    area = useRef<HTMLDivElement>(null)
  const launch = useRef<boolean | CanvasEntry>(false)
  const all = s.home === 'projects'
  const coverIndex =
    slide ??
    Math.max(
      0,
      covers.findIndex((scene) => prompt.startsWith(scene.prompt)),
    )
  const model = s.service.model
  const mode = s.offline
    ? '重连中'
    : model.mode === 'mock'
      ? '模拟模式'
      : model.mode === 'api'
        ? '云端模型'
        : '本地模型'
  useEffect(() => {
    area.current?.scrollTo?.(0, 0)
    highlight(undefined)
  }, [all])
  useEffect(
    () => () => {
      if (source) URL.revokeObjectURL(source.url)
    },
    [source],
  )
  useEffect(() => {
    function back(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        s.page !== 'home' ||
        s.work ||
        blank ||
        previewLogo ||
        trial ||
        s.busy
      )
        return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return
      if (all) s.showHome('start')
    }
    window.addEventListener('keydown', back)
    return () => window.removeEventListener('keydown', back)
  }, [s, all, blank, previewLogo, trial])
  const seed: Seed = {
    files: source ? [source.file] : [],
    profile: source?.profile,
    prompt: prompt.trim(),
    ratio,
  }
  const handoff = !!source || !!seed.prompt || ratio !== '1:1'
  const homeStudio: Studio = {
    ...s,
    openBatch: (entry) =>
      handoff && entry !== 'brand' ? s.openBatch(entry, seed) : s.openBatch(entry),
    showWork: (win) =>
      s.showWork(
        win
          ? {
              ...win,
              seed,
              apply: async (p, file) => {
                const { productBrief } = await import('./desk')
                const text = productBrief(prompt, p)
                if (text.length > 500)
                  throw Error('加入资料后超过 500 字，请精简描述或直接带入画布')
                setSource({ file, url: URL.createObjectURL(file), profile: p })
                remember(prompt)
                describe(text)
                s.showHome('start')
                s.toastFor('已套用商品资料，可继续编辑')
              },
            }
          : undefined,
      ),
  }
  // Open direct links through the same home actions as the tool buttons.
  // Only the home page owns the file preview and prompt that receive the card.
  const openLinkedTool = useEffectEvent(
    (view: 'analysis' | 'tools' | 'copy' | 'suite' | 'detail' | 'repair' | 'templates' | 'campaign' | 'delivery' | 'catalog' | 'pricing' | 'finals' | 'launch' | 'event') =>
      view === 'suite' ? homeStudio.openBatch('suite') : homeStudio.showWork({ view }),
  )
  const firstView = useRef(landing)
  useEffect(() => {
    const view = firstView.current
    firstView.current = null
    if (
      view === 'analysis' ||
      view === 'tools' ||
      view === 'copy' ||
      view === 'suite' ||
      view === 'detail' ||
      view === 'repair' ||
      view === 'templates' ||
      view === 'campaign' ||
      view === 'delivery' ||
      view === 'catalog' ||
      view === 'pricing' ||
      view === 'finals' ||
      view === 'event' ||
      view === 'launch'
    )
      openLinkedTool(view)
  }, [])
  function pick(start: boolean | CanvasEntry = false) {
    launch.current = start
    input.current?.click()
  }
  function open(file: File, entry?: CanvasEntry) {
    const title = file.name.replace(/\.[^.]*$/, '').slice(0, 180) || '新项目'
    const setup = { prompt: prompt.trim(), ratio }
    void s.act(() =>
      entry
        ? s.create(title, undefined, file, setup, entry)
        : s.create(title, undefined, file, setup),
    )
  }
  function openTool(entry: CanvasEntry) {
    if (source) return open(source.file, entry)
    if (!s.selected) return pick(entry)
    if (entry === 'light') {
      s.setPage(null)
      s.inspect(0)
    } else if (entry === 'repair') {
      s.startRepair()
    } else s.setPage(entry)
  }
  function receive(files: File[], start: boolean | CanvasEntry = false) {
    if (!files.length) return
    if (files.length > 1) {
      if (files.some((f) => !f.size) || (start && start !== true))
        s.toastFor('请在批量工作台导入多张商品图')
      else if (files.length > 30) s.toastFor('一次最多带入 30 张图片')
      else s.openBatch('styles', { prompt: seed.prompt, ratio, files })
      return
    }
    const file = files[0]
    if (start) return open(file, start === true ? undefined : start)
    void s.act(async () => {
      await validateImage(file)
      setSource({ file, url: URL.createObjectURL(file) })
      s.showHome('start')
      area.current?.scrollTo?.(0, 0)
    })
  }
  function apply(value: string) {
    highlight(undefined)
    const last = [whiteBackdrop, ...looks.map((scene) => scene.prompt)].find((text) =>
      prompt.startsWith(text),
    )
    const notes = prompt.slice(last?.length ?? 0).trim()
    const next = notes ? value + '\n' + notes : value
    if (next.length > 500) {
      s.toastFor('加上场景后超过 500 字，请先缩短描述')
      return
    }
    if (next !== prompt) remember(prompt || undefined)
    browse(undefined)
    describe(next)
    area.current?.scrollTo?.(0, 0)
    editor.current?.focus({ preventScroll: true })
  }
  function enter() {
    s.setPage(null)
  }
  return (
    <div
      className={'hs' + (over ? ' hs-over' : '')}
      onPaste={(e) => {
        if (trial || previewLogo || blank || s.busy || !e.clipboardData.files.length) return
        e.preventDefault()
        receive(Array.from(e.clipboardData.files))
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        if (trial || blank || previewLogo || s.busy) return
        drag(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
          drag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        drag(false)
        if (!trial && !blank && !previewLogo && !s.busy) receive(Array.from(e.dataTransfer.files))
      }}
    >
      <HomeRail
        s={homeStudio}
        create={() => setBlank(true)}
        blocked={!!s.work || trial || blank || previewLogo || s.page !== 'home' || s.busy}
      />
      <div className="hs-scroll" ref={area}>
        <header className="hs-bar">
          <h1>
            {all ? (
              '我的项目'
            ) : (
              <button
                className="hs-logo-button"
                onClick={() => showLogo(true)}
                aria-label="标志动效"
                title="播放映造字标动效"
              >
                <BrandName />
              </button>
            )}
          </h1>
          <button
            className="hs-mode"
            aria-label={mode}
            data-mode={s.offline ? 'offline' : model.mode}
            title={
              model.mode === 'mock'
                ? '模拟生成带 MOCK 标记，不调用模型、不计费'
                : '查看模型与本月用量'
            }
            onClick={() => s.setPage('models')}
          >
            {model.mode === 'api' ? <Cloud size={16} /> : <HardDrive size={16} />}
            {mode}
            {!s.offline && model.mode === 'mock' && <span> · 免费</span>}
          </button>
          {draftCount > 0 && (
            <button
              className="hs-drafts"
              aria-label={'批量草稿 ' + draftCount}
              disabled={s.busy}
              onClick={() => s.openBatch('drafts')}
            >
              <FileClock size={16} />
              <span>批量草稿</span>
              {draftCount}
            </button>
          )}
          <button
            className="hs-catalog"
            aria-label="商品中心"
            title="按 SKU 或商品名找通过稿与交付记录"
            disabled={s.busy}
            onClick={() => homeStudio.showWork({ view: 'catalog' })}
          >
            <Boxes size={17} />
            <span>商品中心</span>
          </button>
          <button
            className="hs-folder"
            aria-label={all ? '回到创作首页' : '查看我的项目'}
            disabled={s.busy}
            onClick={() => s.showHome(all ? 'start' : 'projects')}
          >
            <FolderOpen size={16} />
            {all ? '创作首页' : '我的项目'}
          </button>
          <button className="hs-enter" disabled={s.busy} onClick={enter}>
            {s.demo ? '体验画布' : '返回画布'} <ArrowUpRight size={16} />
          </button>
        </header>
        <div className="hs-body">
          <input
            hidden
            type="file"
            ref={input}
            multiple
            accept="image/png,image/jpeg,image/webp"
            aria-label="选择商品图"
            onChange={(e) => {
              const files = Array.from(e.target.files || [])
              e.target.value = ''
              receive(files, launch.current)
            }}
          />
          {!all && (
            <>
              <Brief
                hoverLook={hoverLook}
                slide={coverIndex}
                browse={browse}
                dropping={over}
                source={source}
                busy={s.busy}
                remove={() => setSource(undefined)}
                pick={() => pick()}
                start={() =>
                  wantsEventWorkspace(prompt)
                    ? homeStudio.showWork({ view: 'event' })
                    : source
                      ? open(source.file)
                      : pick(true)
                }
                trial={() => tryPhoto(true)}
                write={() => homeStudio.showWork({ view: 'copy' })}
                editor={editor}
                prompt={prompt}
                edit={(value) => {
                  remember(undefined)
                  describe(value)
                }}
                apply={apply}
                undo={
                  previous
                    ? () => {
                        browse(undefined)
                        describe(previous)
                        remember(undefined)
                        editor.current?.focus()
                      }
                    : undefined
                }
                ratio={ratio}
                resize={setRatio}
              />
              <HomeTools
                scene={covers[coverIndex].prompt}
                s={homeStudio}
                apply={apply}
                prompt={prompt}
                start={openTool}
              />
              <section className="home-feed">
                <div className="hs-heading">
                  {['场景灵感', '最近项目'].map((label, i) => (
                    <button
                      key={label}
                      className="feed-tab"
                      aria-pressed={recent === !!i}
                      onClick={() => {
                        setRecent(!!i)
                        search('')
                        highlight(undefined)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                  {recent && (
                    <button className="show-projects" onClick={() => s.showHome('projects')}>
                      查看全部
                      <ChevronRight size={15} />
                    </button>
                  )}
                  <label className="hs-search">
                    <Search size={16} />
                    <input
                      type="search"
                      value={query}
                      aria-label={recent ? '搜索最近项目' : '搜索场景'}
                      placeholder={recent ? '搜索项目' : '搜索场景'}
                      onChange={(e) => search(e.target.value)}
                    />
                  </label>
                </div>
                {recent ? (
                  <Projects s={s} all={false} term={query} />
                ) : !scenes.length ? (
                  <p role="status">没有符合条件的场景，试试其他关键词。</p>
                ) : (
                  <div className="hs-grid hs-looks">
                    {scenes.map((scene) => (
                      <button
                        key={scene.name}
                        aria-label={'套用' + scene.name + ' · ' + scene.category}
                        className="hs-tile"
                        onPointerEnter={(ev) => {
                          if (ev.pointerType === 'mouse') highlight(scene)
                        }}
                        onPointerLeave={() => highlight(undefined)}
                        onFocus={() => highlight(scene)}
                        onBlur={() => highlight(undefined)}
                        aria-pressed={prompt.startsWith(scene.prompt)}
                        onClick={() => apply(scene.prompt)}
                      >
                        <span className="hs-cover">
                          <Look scene={scene} />
                          <span className="look-action">
                            套用场景
                            <ArrowUpRight size={14} />
                          </span>
                        </span>
                        <span className="hs-caption">
                          <b>{scene.name}</b>
                          <small>{scene.category}</small>
                          <ArrowUpRight size={17} />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
          {all && <Projects s={s} all />}
        </div>
      </div>
      {trial && (
        <Trial
          channels={s.service.channels}
          source={source?.file}
          ratio={ratio}
          prompt={prompt}
          busy={s.busy}
          close={() => tryPhoto(false)}
          accept={async (file, draft) => {
            const title = file.name.replace(/\.[^.]*$/, '').slice(0, 180) || '商品试拍'
            const scene = backdrops.find((b) => b.key === draft.options.scene)!
            await s.create(title, undefined, file, {
              trial: draft,
              ratio: draft.options.channel_key,
              prompt: scenePrompt(prompt, scene.prompt),
            })
          }}
        />
      )}
      {previewLogo && <MarkPreview close={() => showLogo(false)} />}
      {blank && (
        <Modal title="新建空白项目" close={() => setBlank(false)} back={!s.busy}>
          <form
            className="hs-blank"
            onSubmit={(e) => {
              e.preventDefault()
              void s.act(() => s.create(name.trim(), sku.trim()))
            }}
          >
            <input
              autoFocus
              required
              aria-label="项目名称"
              placeholder="项目名称"
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              aria-label="SKU 编号"
              placeholder="SKU 编号（可选）"
              value={sku}
              maxLength={64}
              onChange={(e) => setSku(e.target.value)}
            />
            {s.toast && <p role="status">{s.toast}</p>}
            <button className="btn primary" disabled={s.busy || !name.trim()}>
              <Plus size={17} />
              新建项目
            </button>
          </form>
        </Modal>
      )}
      {s.toast && !blank && s.page === 'home' && (
        <div className="hs-toast" role="status">
          {s.toast}
        </div>
      )}
      {over && all && <div className="hs-drop">松开以添加一张商品图</div>}
    </div>
  )
}
