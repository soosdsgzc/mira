import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CloudOff,
  FolderOpen,
  ImagePlus,
  Images,
  Layers3,
  LayoutTemplate,
  LoaderCircle,
  RefreshCw,
  ScanText,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import type { DeskWindow } from './desk'
import { localTime, inProgress, sourceOf, types } from './desk'
import { errMsg } from './studio'
import { templateApi, type DraftSummary, type LibraryItem, type SelectionSummary } from './templates'
import { campaignApi, coverImage, type Job, type Origin, type Summary } from './campaign'
import { Busy, Message, Popup, Thumb } from './CampaignControls'
import { BlobImage, DeskHeader } from './DeskUI'

type FileRef = { key: string; name: string }
type Intake = { name: string } & (
  | { kind: 'files'; files: File[] }
  | { kind: 'library'; items: LibraryItem[] }
  | { kind: 'draft' | 'selection'; id: string; revision: number; count: number; candidates?: string[] }
)
const sections = {
  recent: '最近改图',
  draft: '样板草稿',
  selection: '选稿批次',
  library: '项目素材',
}
type Section = keyof typeof sections
type Collection = { recent: Summary[]; draft: DraftSummary[]; selection: SelectionSummary[]; jobs: Job[] }
const nameOf = (name: string) => name.replace(/\.[^.]+$/, '').slice(0, 68) || '新商品'
const mark = (item: LibraryItem) => item.project_id + ':' + item.source_type + ':' + item.source_id

export function CampaignLibrary({
  win,
  open,
  create,
  busy,
  files,
  takeFiles,
  close,
  resume,
  issue,
  clear,
}: {
  win: DeskWindow
  open: (uid: string) => void
  create: (origin: Origin) => void
  busy: boolean
  files: File[]
  takeFiles: (files: File[]) => void
  close: () => void
  resume: (job: Job) => void
  issue: string
  clear: () => void
}) {
  const upload = useRef<HTMLInputElement>(null)
  const [section, show] = useState<Section>('recent')
  const [query, search] = useState('')
  const [versions, setVersions] = useState<Collection>()
  const [library, setLibrary] = useState<LibraryItem[]>()
  const [picked, setPicked] = useState<LibraryItem[]>([])
  const [error, fail] = useState('')
  const [draft, ask] = useState<Intake>()
  const [attempt, refresh] = useState(0)
  const [loading, wait] = useState('')
  const [problem, reject] = useState('')
  const linked = useRef(true)
  const scroller = useRef<HTMLDivElement>(null)
  const importing = useRef(false)

  useEffect(() => {
    if (!files.length) return
    if (files.length > 30) {
      fail('一次最多导入 30 张图片，请分批选择')
      takeFiles([])
      return
    }
    ask({
      kind: 'files',
      files,
      name: nameOf(files[0].name) + (files.length > 1 ? ' 等 ' + files.length + ' 张' : ''),
    })
    takeFiles([])
  }, [files, takeFiles])

  useEffect(() => {
    let live = true
    fail('')
    void Promise.all([
      campaignApi.shelf(),
      templateApi.drafts(),
      templateApi.selections(),
      campaignApi.jobs(),
    ])
      .then(([recent, draft, selection, jobs]) => {
        if (!live) return
        setVersions({ recent, draft, selection, jobs })
        if (!linked.current) return
        linked.current = false
        const d = draft.find((d) => d.id === win.draftId)
        const s = selection.find((s) => s.id === win.selectionId)
        if (d || s) {
          const origin = d ?? s!
          if (win.sourceRevision && origin.revision !== win.sourceRevision) {
            fail('来源已有更新，请核对最新版本后再选择')
            show(d ? 'draft' : 'selection')
            return
          }
          ask({
            kind: d ? 'draft' : 'selection',
            id: origin.id,
            revision: origin.revision,
            count: d ? d.output_count : (win.candidateIds?.length ?? s!.total),
            candidates: win.candidateIds,
            name: origin.name.slice(0, 83) + ' · 活动版',
          })
        } else if (win.draftId || win.selectionId) fail('未找到来源，请重新选择现有作品')
      })
      .catch((e) => {
        if (live) fail(errMsg(e))
      })
    return () => {
      live = false
    }
  }, [attempt, win])
  useEffect(() => {
    if (!versions?.jobs.some((j) => inProgress(j.status))) return
    const handle = setTimeout(() => refresh((i) => i + 1), 1400)
    return () => clearTimeout(handle)
  }, [versions])

  useEffect(() => {
    if (section !== 'library' || library) return
    let live = true
    void templateApi
      .library()
      .then((data) => {
        if (live) setLibrary(data.items)
      })
      .catch((e) => {
        if (live) fail(errMsg(e))
      })
    return () => {
      live = false
    }
  }, [section, library, attempt])
  function visit(tab: Section, scroll = false) {
    show(tab)
    search('')
    if (scroll)
      requestAnimationFrame(() => scroller.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }
  const keys = useMemo(() => new Set(picked.map(mark)), [picked])
  function toggle(item: LibraryItem) {
    if (keys.has(mark(item))) setPicked((p) => p.filter((v) => mark(item) !== mark(v)))
    else if (picked.length < 30) setPicked((p) => [...p, item])
    else fail('每次最多选择 30 张素材')
  }
  async function submit() {
    if (!draft || !draft.name.trim() || busy || importing.current) return
    importing.current = true
    reject('')
    const name = draft.name.trim()
    try {
      let origin: Origin
      if (draft.kind === 'files' || draft.kind === 'library') {
        const items: FileRef[] = []
        const count = draft.kind === 'files' ? draft.files.length : draft.items.length
        for (let i = 0; i < count; i++) {
          wait('正在本机读取 ' + (i + 1) + ' / ' + count)
          if (draft.kind === 'files') {
            const f = draft.files[i]
            try {
              items.push(await sourceOf(f))
            } catch (e) {
              throw Error(f.name + ' · ' + errMsg(e))
            }
          } else {
            const { project_id, source_type, source_id } = draft.items[i]
            const { key, name } = await templateApi.importLibrary({ project_id, source_type, source_id })
            items.push({ key, name })
          }
        }
        origin = { name, source: 'uploads', files: items }
      } else
        origin = {
          name,
          source: draft.kind,
          source_id: draft.id,
          source_revision: draft.revision,
          candidates: draft.candidates,
        }
      ask(undefined)
      create(origin)
    } catch (e) {
      reject(errMsg(e))
    } finally {
      wait('')
      importing.current = false
    }
  }
  function cancel() {
    if (!importing.current) {
      ask(undefined)
      reject('')
    }
  }
  const q = query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(q)
  const recent = versions?.recent.filter((i) => matches(i.name))
  const drafts = versions?.draft.filter((d) => matches(d.name + ' ' + d.template_name))
  const selections = versions?.selection.filter((s) => matches(s.name))
  const sources = library?.filter((l) => matches(l.project_name + ' ' + l.title + ' ' + l.name))
  const rows = { recent, draft: drafts, selection: selections, library: sources }[section]
  const count =
    draft?.kind === 'files'
      ? draft.files.length
      : draft?.kind === 'library'
        ? draft.items.length
        : (draft?.count ?? 0)
  const otherItems = versions?.jobs.filter((j) => inProgress(j.status)) ?? []
  const failed = versions?.jobs.find((j) => j.status === 'failed' || j.status === 'interrupted')
  const empty = !rows?.length && !q && section === 'recent'
  return (
    <>
      <DeskHeader title="批量改图" close={close}>
        <span className="cp-device">
          <ShieldCheck size={15} />
          本机工作区
        </span>
      </DeskHeader>
      <div className="cp-library">
        <div className="cp-home">
          <div className="cp-hero">
            <div className="cp-hero-content">
              <h1>一次调整，整组换新</h1>
              <p>统一改价、识字改字，把商品图做成不同语言和配色的版本。</p>
              <div className="cp-line">
                <button className="md-primary" onClick={() => upload.current?.click()} disabled={busy}>
                  <Upload size={17} />
                  导入商品图
                </button>
                <button className="md-secondary" onClick={() => visit('library', true)}>
                  <FolderOpen size={17} />
                  项目素材
                </button>
              </div>
              <small>也可拖入或粘贴图片 · JPG、PNG、WebP · 每批最多 30 张</small>
              <input
                type="file"
                multiple
                hidden
                ref={upload}
                accept={types}
                aria-label="从电脑选择商品图"
                onChange={(e) => {
                  takeFiles(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
            </div>
            <div className="cp-hero-art" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>
          {win.seed?.files.length ? (
            <button className="cp-resume" onClick={() => takeFiles(win.seed!.files)}>
              <BlobImage blob={win.seed.files[0]} />
              <span>用首页已选的图片 · {win.seed.files[0].name}</span>
              <ArrowRight size={16} />
            </button>
          ) : null}
          {otherItems.map((j) => (
            <button key={j.id} className="cp-resume" onClick={() => resume(j)}>
              <LoaderCircle size={15} className="spin" />
              正在处理 {j.title} {j.total ? j.done + ' / ' + j.total : ''}
              <ChevronRight size={15} />
            </button>
          ))}
          {failed && failed.id === versions?.jobs[0]?.id && !issue && (
            <p className="cp-last-job">
              <CloudOff size={15} />
              上次{failed.title}未完成 · {failed.error}
            </p>
          )}
          {issue && <Message close={clear}>{issue}</Message>}
          {error && <Message close={() => fail('')}>{error}</Message>}
          <div className="cp-recent" ref={scroller}>
            <div className="cp-collection">
              <div className="cp-section-nav" role="group" aria-label="改图来源">
                {(Object.keys(sections) as Section[]).map((tab) => (
                  <button key={tab} aria-pressed={section === tab} onClick={() => visit(tab)}>
                    {sections[tab]}
                  </button>
                ))}
              </div>
              <div className="cp-search">
                <Search size={15} />
                <input
                  aria-label="搜索作品"
                  placeholder={section === 'library' ? '搜索项目或素材' : '搜索作品'}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <button
                className="cp-plain"
                title="刷新列表"
                aria-label="刷新列表"
                onClick={() => {
                  refresh((i) => i + 1)
                  setLibrary(undefined)
                }}
              >
                <RefreshCw size={16} />
              </button>
            </div>
            {section === 'library' && (
              <div className="cp-pick-line">
                <span>已选择 {picked.length} / 30 张</span>
                <button className="md-tertiary" disabled={!picked.length} onClick={() => setPicked([])}>
                  清空
                </button>
                <button
                  className="md-primary"
                  disabled={!picked.length || busy}
                  onClick={() =>
                    ask({
                      kind: 'library',
                      items: picked,
                      name: picked[0]?.project_name.slice(0, 75) + ' · 活动版',
                    })
                  }
                >
                  使用所选素材
                  <ArrowRight size={15} />
                </button>
              </div>
            )}
            {!rows && !error && <Busy>读取本机作品</Busy>}
            {rows && !rows.length && !empty && (
              <p className="cp-empty">
                {q
                  ? '没有匹配的作品，换个关键词试试'
                  : section === 'draft'
                    ? '暂无样板草稿，可从「店铺样板」换商品后再来。'
                    : section === 'selection'
                      ? '暂无选稿批次。用示例或电脑里的图片开始。'
                      : '还没有项目素材，可以先从电脑导入。'}
              </p>
            )}
            {section === 'recent' && !!recent?.length && (
              <div className="cp-recents">
                {recent.map((v) => (
                  <button className="cp-work" key={v.id} onClick={() => open(v.id)} disabled={busy}>
                    <Thumb url={coverImage(v)} alt="" />
                    <span>
                      <strong title={v.name}>{v.name}</strong>
                      <small>
                        {v.count} 张 · V{v.revision} · {localTime(v.updated)}
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
            {section === 'draft' && (
              <div className="cp-recents">
                {drafts?.map((d) => (
                  <button
                    className="cp-work"
                    key={d.id}
                    disabled={busy || !d.output_count}
                    onClick={() =>
                      ask({
                        kind: 'draft',
                        id: d.id,
                        revision: d.revision,
                        count: d.output_count,
                        name: d.name.slice(0, 83) + ' · 活动版',
                      })
                    }
                  >
                    {d.preview_key ? (
                      <Thumb url={'/api/v1/studio-batch/sources/' + d.preview_key} alt="" />
                    ) : (
                      <LayoutTemplate size={26} />
                    )}
                    <span>
                      <strong title={d.name}>{d.name}</strong>
                      <small>
                        {d.product_count} 件 · {d.output_count} 张 · {localTime(d.updated)}
                      </small>
                    </span>
                    <ArrowUpRight size={16} />
                  </button>
                ))}
              </div>
            )}
            {section === 'selection' && (
              <div className="cp-recents">
                {selections?.map((s) => (
                  <button
                    className="cp-work"
                    key={s.id}
                    disabled={busy || !s.total}
                    onClick={() =>
                      s.source_kind === 'campaign'
                        ? open(s.source_id)
                        : ask({
                            kind: 'selection',
                            id: s.id,
                            revision: s.revision,
                            count: s.total,
                            name: s.name.slice(0, 83) + ' · 活动版',
                          })
                    }
                  >
                    <span className="cp-sel-icon">
                      <Layers3 size={21} />
                    </span>
                    <span>
                      <strong title={s.name}>{s.name}</strong>
                      <small>
                        {s.source_kind === 'campaign' ? '打开改图' : '新建副本'} · {s.total} 张 ·{' '}
                        {s.counts.approved ?? 0} 张已通过
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
            {section === 'library' && (
              <div className="cp-asset-grid">
                {sources?.map((i) => (
                  <button
                    key={mark(i)}
                    title={i.project_name + ' · ' + i.name}
                    onClick={() => toggle(i)}
                    aria-pressed={keys.has(mark(i))}
                  >
                    <Thumb url={i.thumbnail_url || i.preview_url} alt="" />
                    <strong>{i.title || i.name}</strong>
                    <small>{i.project_name}</small>
                    <i>{keys.has(mark(i)) && <Check size={13} />}</i>
                  </button>
                ))}
              </div>
            )}
          </div>
          {versions && !q && section === 'recent' && (
            <section className="cp-samples">
              <div className="cp-row">
                {empty ? <h3>从示例开始</h3> : <h3>试用示例</h3>}
                <span>只在本机创建副本</span>
              </div>
              <div className="cp-example-pair">
                <button
                  onClick={() => create({ source: 'example', name: '香氛系列 · 活动主图' })}
                  disabled={busy}
                >
                  <span className="cp-trio">
                    {['linen', 'glacier', 'editorial'].map((k) => (
                      <Thumb
                        key={k}
                        url={'/api/v1/studio-batch/templates/builtin-' + k + '/cover'}
                        alt=""
                      />
                    ))}
                  </span>
                  <span className="cp-example-text">
                    <span>
                      <Images size={14} />3 张可编辑主图
                    </span>
                    <strong>香氛系列 · 批量上新</strong>
                    <small>试试按 SKU 改价、加贴纸和换色</small>
                  </span>
                  <span className="cp-go">
                    <ArrowRight size={17} />
                  </span>
                </button>
                <button
                  onClick={() => create({ source: 'poster', name: '夏日香氛 · 平面海报' })}
                  disabled={busy}
                >
                  <span className="cp-demo-ocr" aria-hidden="true">
                    <span>清润一夏</span>
                    <img src="/mira-trial.png" alt="" />
                    <i>¥199</i>
                  </span>
                  <span className="cp-example-text">
                    <span>
                      <ScanText size={14} />1 张平面海报
                    </span>
                    <strong>夏日海报 · 图内改字</strong>
                    <small>本机识字、修补底色和翻译</small>
                  </span>
                  <span className="cp-go">
                    <ArrowRight size={17} />
                  </span>
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
      {draft && (
        <Popup
          title="新建改图副本"
          close={cancel}
          footer={
            <>
              <button className="md-secondary" disabled={!!loading} onClick={cancel}>
                取消
              </button>
              <button
                className="md-primary"
                disabled={!!loading || busy || !draft.name.trim() || !count}
                onClick={() => void submit()}
              >
                {loading ? (
                  <>
                    <LoaderCircle size={15} className="spin" />
                    {loading}
                  </>
                ) : (
                  <>
                    开始改图 · {count} 张<ArrowRight size={15} />
                  </>
                )}
              </button>
            </>
          }
        >
          <label className="cp-label">
            批次名称
            <input
              value={draft.name}
              disabled={!!loading}
              maxLength={100}
              onChange={(e) => ask({ ...draft, name: e.target.value })}
            />
          </label>
          {draft.kind === 'files' && (
            <div className="cp-file-list">
              {draft.files.map((file, i) => (
                <div key={i + file.name}>
                  <BlobImage blob={file} />
                  <span>{file.name}</span>
                  <button
                    className="cp-plain"
                    disabled={!!loading}
                    aria-label={'移除' + file.name}
                    onClick={() => ask({ ...draft, files: draft.files.filter((_, k) => i !== k) })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <p>
            {draft.kind === 'draft'
              ? '沿用样板排版与可编辑文字，原草稿将保留。'
              : draft.kind === 'selection'
                ? '复制当前可用成片，保留原批次的选稿和导出记录。'
                : '图片仅导入本机，原文件保持不变。可先识别文字或直接框选。'}
          </p>
          {problem && <Message>{problem}</Message>}
          {draft.kind === 'files' && !loading && (
            <button
              className="md-tertiary"
              onClick={() => {
                cancel()
                upload.current?.click()
              }}
            >
              <ImagePlus size={14} />
              重新选图
            </button>
          )}
        </Popup>
      )}
    </>
  )
}
