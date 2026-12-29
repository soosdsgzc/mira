import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ChevronRight,
  Clock3,
  ImagePlus,
  Layers3,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react'
import { errMsg } from '../studio'
import { BrandName, StudioMark } from '../StudioMark'
import { loftApi, type LoftKit, type LoftSummary } from './api'
import { listRecent, type RecentDraft } from './drafts'
import { PRACTICE_UID } from './practice'
import { SourceImage, formatTime } from './bits'

export type LandingProps = {
  windowMode?: boolean
  seedFile?: File
  onUseSeed?: () => void
  onPractice: () => void
  onOpen: (id: string) => void
  onNew: (file: File) => void
  onOpenKit: (kit: LoftKit) => void
  onClose: () => void
}

const HERO_PIECES = [
  ['stone', '/loft/stone.png', '窗边石台练习空景'],
  ['bottle', '/loft/bottle.png', '高瓶练习商品'],
  ['jar', '/loft/jar.png', '矮罐练习商品'],
  ['box', '/loft/box.png', '盒装练习商品'],
  ['pine', '/loft/pine.png', '松枝前景素材'],
] as const

function HeroArt() {
  const [broken, setBroken] = useState<Record<string, boolean>>({})
  const visible = HERO_PIECES.filter(([key]) => !broken[key])
  return (
    <div className="loft-hero-stage" aria-label="窗边石台练习场景预览">
      <div className="loft-hero-frame">
        {visible.map(([key, src, alt]) => (
          <img
            key={key}
            className={'loft-hero-piece loft-hero-' + key}
            src={src}
            alt={alt}
            draggable={false}
            onError={() => setBroken((prev) => ({ ...prev, [key]: true }))}
          />
        ))}
        <span className="loft-hero-tag loft-hero-tag-top">
          <Camera size={13} />
          窗边石台 · 练习素材
        </span>
        <span className="loft-hero-tag loft-hero-tag-bottom">6 张试拍 · 40 张成片</span>
      </div>
      <div className="loft-hero-strip" aria-hidden="true">
        {[
          ['高瓶', 'bottle', '01', '/loft/bottle.png'],
          ['矮罐', 'jar', '02', '/loft/jar.png'],
          ['盒装', 'box', '03', '/loft/box.png'],
        ].map(([label, key, index, src]) => (
          <div className="loft-hero-chip" key={key}>
            <span className="loft-hero-chip-art">
              <img
                src={src}
                alt={label + '练习商品'}
                draggable={false}
                onError={(event) => {
                  event.currentTarget.style.visibility = 'hidden'
                }}
              />
            </span>
            <span>
              <b>{label}</b>
              <small>试样 {index} · 方图 / 竖版</small>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

type Row = {
  id: string
  name: string
  updated: string
  revision: number | null
  dirty: boolean
  practice: boolean
}

export function Landing({
  windowMode,
  seedFile,
  onUseSeed,
  onPractice,
  onOpen,
  onNew,
  onOpenKit,
  onClose,
}: LandingProps) {
  const [projects, setProjects] = useState<LoftSummary[] | null>(null)
  const [kits, setKits] = useState<LoftKit[] | null>(null)
  const [drafts, setDrafts] = useState<RecentDraft[]>(() => listRecent())
  const [issue, setIssue] = useState('')
  const [loading, setLoading] = useState(true)
  const [turn, setTurn] = useState(0)
  const [seedPreview, setSeedPreview] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!seedFile) {
      setSeedPreview('')
      return
    }
    let url = ''
    try {
      url = URL.createObjectURL(seedFile)
      setSeedPreview(url)
    } catch {
      setSeedPreview('')
    }
    return () => {
      if (url) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          /* a revoked or unsupported preview never blocks the welcome page */
        }
      }
    }
  }, [seedFile])

  useEffect(() => {
    let live = true
    setLoading(true)
    setIssue('')
    Promise.allSettled([loftApi.projects(), loftApi.sets()]).then(([projectResult, kitResult]) => {
      if (!live) return
      setLoading(false)
      if (projectResult.status === 'fulfilled') setProjects(projectResult.value)
      else {
        setProjects([])
        setIssue(errMsg(projectResult.reason))
      }
      if (kitResult.status === 'fulfilled') setKits(kitResult.value)
      else setKits([])
      setDrafts(listRecent())
    })
    return () => {
      live = false
    }
  }, [turn])

  const rows = useMemo<Row[]>(() => {
    const map = new Map<string, Row>()
    for (const project of projects || []) {
      map.set(project.id, {
        id: project.id,
        name: project.name,
        updated: project.updated,
        revision: project.revision,
        dirty: false,
        practice: project.id === PRACTICE_UID,
      })
    }
    for (const draft of drafts) {
      const saved = map.get(draft.id)
      if (saved) {
        map.set(draft.id, {
          ...saved,
          name: draft.name || saved.name,
          updated: draft.updatedAt || saved.updated,
          dirty: draft.dirty,
        })
      } else {
        map.set(draft.id, {
          id: draft.id,
          name: draft.name,
          updated: draft.updatedAt,
          revision: null,
          dirty: true,
          practice: draft.practice || draft.id === PRACTICE_UID,
        })
      }
    }
    const list = Array.from(map.values())
    const rank = (row: Row) => (row.practice ? 0 : row.revision ? 1 : 2)
    return list.sort((a, b) => {
      const diff = rank(a) - rank(b)
      return diff || (b.updated || '').localeCompare(a.updated || '')
    })
  }, [projects, drafts])

  const practiceRow = rows.find((row) => row.practice)
  const recentOthers = rows.filter((row) => !row.practice)

  return (
    <div className="loft-root loft-landing">
      <header className="loft-landing-top">
        <div className="loft-brand">
          <StudioMark />
          <BrandName />
          <i className="loft-brand-sep" />
          <span className="loft-brand-room">
            <Camera size={16} />
            实景摄影棚
          </span>
        </div>
        <span className="grow" />
        <span className="loft-local-note">
          <Check size={14} />
          本机读写 · 不上传店铺 · 不调用在线生图
        </span>
        <button type="button" className="loft-ghost-btn" onClick={onClose} aria-label={windowMode ? '关闭摄影棚' : '返回映造首页'}>
          <ArrowLeft size={16} />
          {windowMode ? '返回工作区' : '返回映造首页'}
        </button>
      </header>

      <div className="loft-landing-scroll">
        <section className="loft-hero">
          <div className="loft-hero-copy">
            <span className="loft-eyebrow">
              <Sparkles size={14} />
              实景摄影棚 · 0.7.0
            </span>
            <h1>
              把商品放回
              <br />
              真实的窗边石台
            </h1>
            <p className="loft-hero-lead">
              用一张自己的空景照片搭好摄影棚。先让高瓶、矮罐、盒装各试摆一次，看过 6 张成片再换入整批商品；遮挡、落点和留白都可以逐张定位修正。
            </p>
            <div className="loft-hero-actions">
              {seedFile && onUseSeed && (
                <div className="loft-seed-banner">
                  <span className="loft-seed-thumb" aria-hidden={!seedPreview}>
                    {seedPreview ? (
                      <img src={seedPreview} alt={seedFile.name + ' 缩略图'} draggable={false} />
                    ) : (
                      <ImagePlus size={20} />
                    )}
                  </span>
                  <span className="loft-seed-copy">
                    <b>已带入的商品图</b>
                    <small title={seedFile.name}>{seedFile.name}</small>
                    <span>仅在本机新建 1 款草稿 · 方图与竖版各 1 张 · 不改动旧摄影棚</span>
                  </span>
                  <button
                    type="button"
                    className="loft-cta loft-seed-go"
                    aria-label="用这张商品图试摆"
                    onClick={onUseSeed}
                  >
                    <Sparkles size={18} />
                    <span>
                      用这张商品图试摆
                      <small>全新草稿 · 不含练习商品</small>
                    </span>
                    <ArrowRight size={18} />
                  </button>
                </div>
              )}
              <button type="button" className="loft-cta" onClick={onPractice}>
                <Sparkles size={18} />
                <span>
                  试用 · 窗边石台
                  <small>直接进入编辑器 · 练习可用全部功能</small>
                </span>
                <ArrowRight size={18} />
              </button>
              <button type="button" className="loft-secondary-btn" onClick={() => input.current?.click()}>
                <Upload size={16} />
                新建空景摄影棚
              </button>
              <input
                ref={input}
                hidden
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="选择空景照片"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) onNew(file)
                }}
              />
            </div>
            <ul className="loft-hero-facts">
              <li>
                <b>6 张</b>
                <span>三类外形试拍</span>
              </li>
              <li>
                <b>20 款 40 张</b>
                <span>确认试样后整批展开</span>
              </li>
              <li>
                <b>只补 1 张</b>
                <span>改动画面单独复审补发</span>
              </li>
            </ul>
            <p className="loft-hero-foot">
              练习素材为虚构示例，保存在本机；原产品文件只读，不改动已有商品记录。也可从「商品中心」勾选商品或「系列出图」直接带入选中的商品。
            </p>
          </div>
          <div className="loft-hero-right">
            <HeroArt />
            <div className="loft-hero-resume">
              <div className="loft-section-head">
                <h2>继续编辑</h2>
                <button
                  type="button"
                  className="loft-link-btn"
                  onClick={() => setTurn((n) => n + 1)}
                  disabled={loading}
                  aria-label="刷新摄影棚列表"
                >
                  {loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
                  刷新
                </button>
              </div>
              {issue && (
                <div className="loft-inline-alert" role="alert">
                  <span>本机服务暂时不可用：{issue}。本机草稿仍可打开。</span>
                  <button type="button" onClick={() => setTurn((n) => n + 1)}>
                    重试
                  </button>
                </div>
              )}
              {practiceRow && (
                <button type="button" className="loft-resume-card loft-resume-practice" onClick={() => onOpen(practiceRow.id)}>
                  <span className="loft-resume-icon">
                    <Sparkles size={17} />
                  </span>
                  <span className="loft-resume-text">
                    <b>{practiceRow.name || '窗边石台 · 试用'}</b>
                    <small>
                      练习摄影棚 ·{' '}
                      {practiceRow.dirty
                        ? '本机草稿有未保存修改'
                        : practiceRow.revision
                          ? '已保存 V' + practiceRow.revision
                          : '新草稿'}
                      {' · '}
                      {formatTime(practiceRow.updated)}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </button>
              )}
              {recentOthers.slice(0, 5).map((row) => (
                <button type="button" key={row.id} className="loft-resume-card" onClick={() => onOpen(row.id)}>
                  <span className="loft-resume-icon">
                    <Layers3 size={16} />
                  </span>
                  <span className="loft-resume-text">
                    <b>{row.name || '未命名摄影棚'}</b>
                    <small>
                      {row.dirty
                        ? row.revision
                          ? '本机草稿有修改 · 已保存 V' + row.revision
                          : '尚未保存到本机 · 本机草稿'
                        : '已保存 V' + row.revision}
                      {' · '}
                      {formatTime(row.updated)}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </button>
              ))}
              {!practiceRow && !recentOthers.length && (
                <p className="loft-quiet-line">
                  <Clock3 size={15} />
                  还没有保存过的摄影棚，点「试用 · 窗边石台」开始第一份。
                </p>
              )}
            </div>
          </div>
        </section>

        <section className="loft-landing-kits" aria-label="已保存的场景库">
          <div className="loft-section-head">
            <div>
              <h2>场景库</h2>
              <p>只保存空景、光影、台面和摆放规则，不保存商品、价格与文案。新活动可沿用，其他摄影棚继续用原版本。</p>
            </div>
            <span className="loft-count-pill">{kits ? kits.length : 0} 个摄影棚场景</span>
          </div>
          {!kits ? (
            <div className="loft-quiet-line">
              <LoaderCircle size={15} className="spin" />
              正在读取场景库…
            </div>
          ) : !kits.length ? (
            <div className="loft-quiet-line">
              <ImagePlus size={16} />
              还没有保存的场景。进入编辑器后在左栏「场景库」可把当前布景保存为 V1。
            </div>
          ) : (
            <div className="loft-kit-grid">
              {kits.map((kit) => (
                <article className="loft-kit-card" key={kit.id}>
                  <div className="loft-kit-cover">
                    <SourceImage hash={kit.scene.background} alt={kit.name + ' 空景'} fit="cover" />
                    <span className="loft-kit-version">V{kit.revision}</span>
                  </div>
                  <div className="loft-kit-info">
                    <b>{kit.name}</b>
                    <small>更新于 {formatTime(kit.updated)}</small>
                    <div className="loft-kit-actions">
                      <button type="button" className="loft-small-btn" onClick={() => onOpenKit(kit)}>
                        用此布景新建
                        <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        <footer className="loft-landing-foot">
          <span>映造 MIRA · 实景摄影棚</span>
          <span>练习素材均为虚构示例，不连接店铺、不调用模型、不产生费用</span>
        </footer>
      </div>
    </div>
  )
}
