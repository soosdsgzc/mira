import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CopyPlus,
  FileDown,
  FilePenLine,
  FileSpreadsheet,
  GripVertical,
  HardDrive,
  ImagePlus,
  Images,
  Layers3,
  LoaderCircle,
  Maximize2,
  Plus,
  Replace,
  RotateCcw,
  Redo2,
  Undo2,
  ScanSearch,
  Sparkles,
  Split,
  Trash2,
  X,
} from 'lucide-react'
import { appendRows, batchApi, money, type Entry, type Suite } from './batch'
import { BlobImage, ChooseButton, DeskDialog } from './DeskUI'
import { example, exportCopies } from './copywriting'
import { storyApi, type Proof, type StoryQuote } from './desk'
import { ctx, png, surface } from './render'
import { type Studio, errMsg } from './studio'
import { drawSet, loadBackdrops, loadSample } from './trialRender'
import {
  captions,
  changeRole,
  effective,
  editShots,
  stepShots,
  type Edits,
  joinViews,
  kinds,
  move,
  newShot,
  otherRoles,
  photoCount,
  ratios,
  roles,
  setPrompts,
  sets,
  shotCount,
  splitViews,
  type OtherRole,
  type Ratio,
  type Role,
  type Shot,
} from './story'
import './desk.css'
import './story.css'

export type Cursor = { product: number; shot: string }
type Props = {
  s: Studio
  rows: Entry[]
  story: Shot[]
  edit: (rows: Entry[]) => void
  setStory: (story: Shot[]) => void
  cursor: Cursor
  select: (value: Cursor) => void
  templates: Suite[]
  classic: () => void
  brief: string
  chooseBrief: (v: string) => void
  analyze: (i: number) => void
  write: (i: number) => void
  revert?: () => void
  name: (v: string) => void
  notify: (v: string) => void
  run: (fn: () => Promise<void> | void) => Promise<void>
  brand?: string
  reusable: boolean
  useProof: (v: boolean) => void
  proof?: () => void
}
function Textures() {
  const [layer, draw] = useState<Partial<Record<Shot['background'], string>>>({})
  useEffect(() => {
    let live = true
    void loadBackdrops()
      .then((sheet) => {
        if (!live) return
        const tiles: Partial<Record<Shot['background'], string>> = {}
        for (const key of ['ice', 'stone', 'pearl', 'rouge'] as const) {
          const tile = surface(660, 660)
          drawSet(ctx(tile), sheet, key)
          tiles[key] = tile.toDataURL('image/jpeg', 0.88)
        }
        draw(tiles)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return (
    <style>
      {Object.entries(layer)
        .map(
          ([key, url]) =>
            '.sb [data-set="' + key + '"]{background:url("' + url + '") center 77%/cover}',
        )
        .join('')}
    </style>
  )
}
const keys = <T extends object>(v: T) => Object.keys(v) as (keyof T)[]
const digits = (n: number) => String(n).padStart(2, '0')
const sizes = {
  '1:1': '800 × 800',
  '3:4': '1080 × 1440',
  '9:16': '1080 × 1920',
  '16:9': '1920 × 1080',
}

function SceneMini({ row, shot }: { row?: Entry; shot: Shot }) {
  return (
    <span className="sb-thumb" data-set={shot.background}>
      {row ? (
        <BlobImage blob={effective(row, shot.role).file} />
      ) : (
        <img alt="" draggable={false} src="/mira-trial.png" />
      )}
    </span>
  )
}
function Preview({
  row,
  shot,
  ratio,
  brand,
  zoom,
}: {
  row?: Entry
  shot: Shot
  ratio: Ratio
  brand?: string
  zoom: (src: string) => void
}) {
  const [result, set] = useState<{
    proof?: Proof
    error?: string
    row?: Entry
    shot: Shot
    ratio: Ratio
    brand?: string
  }>()
  const current =
    result &&
    result.row === row &&
    result.shot === shot &&
    result.ratio === ratio &&
    result.brand === brand
      ? result
      : undefined
  useEffect(() => {
    if (!row || !shot.name.trim()) return
    let live = true
    const timer = window.setTimeout(() => {
      storyApi
        .preview(row, shot, ratio)
        .then((proof) => {
          if (live) set({ row, shot, ratio, brand, proof })
        })
        .catch((e) => {
          if (live) set({ row, shot, ratio, brand, error: errMsg(e) })
        })
    }, 170)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [row, shot, ratio, brand])
  const proof = current?.proof
  const src = (
    proof ??
    (result?.row?.file === row?.file && result?.shot.key === shot.key ? result?.proof : undefined)
  )?.preview
  return (
    <div className="sb-art">
      {!row ? (
        <div className="sb-demo" data-set={shot.background}>
          {shot.caption === 'name' && <strong>{example.name}</strong>}
          <img src="/mira-trial.png" alt="香氛示例" />
        </div>
      ) : current?.error ? (
        <p role="alert">{current.error}</p>
      ) : (
        <>
          {src && (
            <button
              className="sb-canvas"
              title="放大预览"
              aria-label="放大套图预览"
              onClick={() => zoom(src)}
            >
              <img
                src={'data:image/png;base64,' + src}
                alt={shot.name + ' · ' + ratio + ' 本机预览'}
              />
              <i>
                <Maximize2 size={15} />
              </i>
            </button>
          )}
          {!current && (
            <span className="sb-wait">
              <LoaderCircle size={17} className="spin" />
              {shot.name.trim() ? '排版中' : '请填写镜头名'}
            </span>
          )}
        </>
      )}
      {(proof?.intact || shot.method === 'ai' || !row) && (
        <span className="sb-stamp">
          {!row
            ? '示例预览'
            : shot.method === 'ai'
              ? '本机构图示意 · AI 成图会有不同'
              : '背景较复杂，已保留原图'}
        </span>
      )}
    </div>
  )
}
function Tool({
  title,
  click,
  children,
  disabled = false,
}: {
  title: string
  click: () => void
  children: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      className="sb-tool"
      type="button"
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={click}
    >
      {children}
    </button>
  )
}
async function exampleRow() {
  const main = await loadSample()
  const img = new Image()
  img.src = '/mira-trial.png'
  await img.decode()
  const edge = Math.round(img.naturalWidth * 0.84)
  const part = surface(edge, edge)
  ctx(part).drawImage(
    img,
    Math.round(img.naturalWidth * 0.08),
    Math.round(img.naturalHeight * 0.29),
    edge,
    edge,
    0,
    0,
    edge,
    edge,
  )
  const detail = new File([await png(part)], '香氛细节.png', { type: 'image/png' })
  const [front, extra] = await batchApi.inspect([main, detail])
  return joinViews(
    {
      ...front,
      sku_id: 'MIRA-01',
      product_name: example.name,
      selling_point: example.features,
      facts: example.facts,
      price: '',
    },
    [extra],
  )
}
export function StoryEditor({
  s,
  rows,
  story,
  edit,
  setStory,
  cursor,
  select,
  templates,
  classic,
  brief,
  chooseBrief,
  analyze,
  write,
  revert,
  name,
  notify,
  run,
  brand,
  reusable,
  useProof,
  proof,
}: Props) {
  const product = Math.min(cursor.product, Math.max(0, rows.length - 1))
  const row = rows[product] as Entry | undefined
  const pos = Math.max(
      0,
      story.findIndex((v) => v.key === cursor.shot),
    ),
    shot = story[pos]
  const [size, show] = useState<Ratio>()
  const ratio = size && shot.channels.includes(size) ? size : shot.channels[0]
  const [panel, open] = useState<
    'add' | 'group' | 'manage' | 'preview' | 'remove' | 'split' | 'template'
  >()
  const [image, view] = useState('')
  const [merge, mark] = useState<number[]>([])
  const [pending, queue] = useState<Entry[]>([])
  const [drag, hold] = useState('')
  const [over, drop] = useState(false)
  const [customName, writeName] = useState<{ key: string; value: string }>()
  const timeline = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLInputElement>(null)
  const photos = photoCount(rows),
    left = 6 - 1 - (row?.views?.length ?? 0)
  const exported = rows.flatMap((r) => (r.listing ? [{ sku: r.sku_id, listing: r.listing }] : []))
  const fallback = row && shot.role !== 'front' && effective(row, shot.role) === row
  function focus(next: Shot) {
    select({ product, shot: next.key })
    show(undefined)
  }
  useEffect(() => {
    const el = timeline.current?.querySelector<HTMLElement>('[aria-pressed=true]')
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [shot.key, pos])
  const [history, remember] = useState<Edits>()
  const layout = { story, selected: shot.key }
  const edits = history?.active === story ? history : undefined
  function arrange(next: Shot[], field?: string) {
    if (next === story) return
    remember(editShots(edits, layout, next, field))
    setStory(next)
  }
  function step(redo = false) {
    const target = stepShots(edits, layout, redo)
    if (!target) return
    const next = target.edits.active
    remember(target.edits)
    setStory(next)
    writeName(undefined)
    focus(next.find((v) => v.key === target.selected) ?? next[0])
  }
  function patch(v: Partial<Shot>) {
    const field =
      Object.keys(v).length === 1 && ('name' in v || 'scene' in v)
        ? shot.key + '-' + Object.keys(v)[0]
        : undefined
    arrange(
      story.map((x, i) => (i === pos ? { ...x, ...v } : x)),
      field,
    )
  }
  function change(next: Partial<Entry>) {
    edit(rows.map((r, i) => (i === product ? { ...r, ...next } : r)))
  }
  function locate(i: number) {
    select({ shot: shot.key, product: i })
  }
  function importNew(add: Entry[], same: boolean) {
    const next = appendRows(rows, same ? [joinViews(add[0], add.slice(1))] : add)
    edit(next)
    if (!rows.length) name((next[0].product_name || '新品').slice(0, 95) + ' · 商品套图')
    locate(rows.length)
    queue([])
    open(undefined)
  }
  function receive(files: File[], where: 'new' | 'more' | Role = 'new') {
    void run(async () => {
      if (photos + files.length - (where === 'new' || where === 'more' ? 0 : 1) > 30)
        throw Error('一批最多 30 张原图')
      const added = await batchApi.inspect(files)
      if (where === 'new' || !row) {
        if (added.length === 1) importNew(added, false)
        else {
          queue(added)
          open('group')
        }
      } else if (where === 'more') {
        change(joinViews(row, added))
      } else {
        const pick = { file: added[0].file, filename: added[0].filename }
        if (where === 'front') change(pick)
        else change({ views: row.views?.map((v) => (v.role === where ? { ...v, ...pick } : v)) })
      }
    })
  }
  function separate(role?: OtherRole) {
    if (!row) return
    const [one, ...rest] = splitViews(row, role)
    edit(
      appendRows(
        rows.map((r, i) => (i === product ? one : r)),
        rest,
      ),
    )
    notify('已拆出 ' + rest.length + ' 件商品')
  }
  function reorder(from: number, to: number) {
    arrange(move(story, from, to))
    focus(story[from])
    hold('')
  }
  function duplicate() {
    const item = { ...shot, key: newShot(shot.kind).key, name: shot.name.slice(0, 20) + ' 副本' }
    const next = [...story]
    next.splice(pos + 1, 0, item)
    arrange(next)
    focus(item)
  }
  function removeShot() {
    const next = story.filter((v) => v !== shot)
    arrange(next)
    focus(next[Math.min(pos, next.length - 1)])
  }
  function toggleSize(value: Ratio) {
    const chosen = shot.channels.includes(value)
    if (chosen && shot.channels.length === 1) return
    patch({
      channels: chosen ? shot.channels.filter((v) => v !== value) : [...shot.channels, value],
    })
    show(chosen ? undefined : value)
  }
  function add(kind: Shot['kind']) {
    const item = newShot(kind, ratio)
    arrange([...story, item])
    focus(item)
    open(undefined)
  }
  function sample() {
    void run(async () => {
      const example = await exampleRow()
      importNew([example], false)
      arrange(story.map((v) => (v.role === 'side' ? { ...v, role: 'front' } : v)))
      notify('已载入香氛示例，细节图来自原图裁切')
    })
  }
  function csv(file: File) {
    void run(async () => {
      const imported = await batchApi.inspect(
        rows.map((r) => r.file),
        file,
      )
      edit(imported.map((r, i) => ({ ...rows[r.index], ...r, index: i })))
      locate(0)
      notify('已匹配主图与商品资料，请核对商品顺序和已保存文案')
    })
  }
  function manage() {
    mark([])
    open('manage')
  }
  function groupExisting() {
    if (!row) return
    const grouped = joinViews(
      row,
      rows.filter((_, i) => merge.includes(i)),
    )
    edit(rows.map((r, i) => (i === product ? grouped : r)).filter((_, i) => !merge.includes(i)))
    locate(product - merge.filter((i) => i < product).length)
    mark([])
  }
  return (
    <div
      className="sb"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          drop(true)
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
          drop(false)
      }}
      onDrop={(e) => {
        drop(false)
        if (e.dataTransfer.files.length) {
          e.preventDefault()
          receive(Array.from(e.dataTransfer.files))
        }
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.stopPropagation()
          e.preventDefault()
          receive(Array.from(e.clipboardData.files))
        }
      }}
    >
      <Textures />
      {over && (
        <div className="sb-drop">
          <Images size={30} />
          松开添加商品图
        </div>
      )}
      <aside className="sb-left">
        <div className="sb-row">
          <h3>商品素材</h3>
          <small>
            {rows.length} 件 · {photos} 图
          </small>
          <div className="grow" />
          {!!row && (
            <ChooseButton
              className="sb-secondary"
              label="上传其他商品"
              multiple
              disabled={photos >= 30}
              select={(files) => receive(files)}
            >
              <Plus size={15} />
              添加
            </ChooseButton>
          )}
        </div>
        {!row ? (
          <div className="sb-empty">
            <ChooseButton
              className="sb-upload"
              label="选择套图素材"
              multiple
              select={(files) => receive(files)}
            >
              <i>
                <ImagePlus size={25} />
              </i>
              <strong>添加商品图</strong>
              <span>多角度或多件商品都可以</span>
              <small>拖入或粘贴 · 最多 30 张</small>
            </ChooseButton>
            <button onClick={sample} className="sb-example">
              <img src="/mira-trial.png" alt="" />
              <span>
                <strong>试用香氛示例</strong>
                <small>主图与局部特写</small>
              </span>
              <ArrowUpRight size={16} />
            </button>
            <div className="sb-walk">
              <h4>先试一张，再做整套</h4>
              <p>把同款照片放在一起，按镜头指定主图、侧面或细节照。</p>
              <p>选好尺寸后先试一张，满意再继续，符合条件的试稿可以直接沿用。</p>
            </div>
            {templates[0] && (
              <button className="sb-preset" onClick={classic}>
                <Layers3 size={17} />
                <span>
                  {templates[0].name}
                  <small>每件 {templates[0].shots.length * templates[0].channels.length} 张</small>
                </span>
                <ArrowUpRight size={15} />
              </button>
            )}
          </div>
        ) : (
          <>
            {rows.length > 1 && (
              <div className="sb-row sb-skus">
                {rows.map((item, i) => (
                  <button
                    key={i}
                    aria-pressed={i === product}
                    onClick={() => locate(i)}
                    title={item.product_name}
                  >
                    <BlobImage blob={item.file} />
                    {item.sku_id || i + 1}
                  </button>
                ))}
              </div>
            )}
            <div className="sb-grid">
              {[row, ...(row.views ?? [])].map((it, i) => {
                const role = i ? (it as { role: OtherRole }).role : 'front'
                return (
                  <button
                    key={role}
                    aria-pressed={effective(row, shot.role) === it}
                    onClick={() => patch({ role })}
                    title={'用于当前镜头 · ' + it.filename}
                  >
                    <BlobImage blob={it.file} />
                    <span>{roles[role]}</span>
                  </button>
                )
              })}
              {left > 0 && photos < 30 && (
                <ChooseButton
                  className="sb-add-photo"
                  label="添加同款角度"
                  multiple
                  select={(files) => receive(files, 'more')}
                >
                  <Plus size={20} />
                  同款角度
                </ChooseButton>
              )}
            </div>
            <div className="sb-row sb-manage">
              <button onClick={manage}>
                <Images size={15} />
                管理角度与分组
              </button>
              <div className="grow" />
              <Tool title="移除这件商品" click={() => open('remove')}>
                <Trash2 size={15} />
              </Tool>
            </div>
            <div className="sb-rule" />
            <div className="sb-row">
              <h3>商品资料</h3>
              <div className="grow" />
              {revert && (
                <Tool click={revert} title="撤回资料修改">
                  <RotateCcw size={15} />
                </Tool>
              )}
              <button className="sb-action" onClick={() => analyze(product)}>
                <ScanSearch size={15} />
                商品分析
              </button>
            </div>
            <div className="sb-info">
              <label>
                商品名
                <input
                  value={row.product_name}
                  maxLength={120}
                  onChange={(e) => change({ product_name: e.target.value })}
                  placeholder="填写商品名"
                />
              </label>
              <div>
                <label>
                  商品编号
                  <input
                    value={row.sku_id}
                    maxLength={64}
                    onChange={(e) => change({ sku_id: e.target.value })}
                  />
                </label>
                <label>
                  价格
                  <input
                    value={row.price}
                    placeholder="选填"
                    maxLength={40}
                    onChange={(e) => change({ price: e.target.value })}
                  />
                </label>
              </div>
              <label>
                核心卖点
                <textarea
                  value={row.selling_point}
                  maxLength={160}
                  rows={2}
                  placeholder="外观、设计亮点等"
                  onChange={(e) => change({ selling_point: e.target.value })}
                />
              </label>
              <label>
                已核实规格
                <input
                  value={row.facts ?? ''}
                  maxLength={300}
                  placeholder="如容量、材质，不确定请留空"
                  onChange={(e) => change({ facts: e.target.value })}
                />
              </label>
            </div>
            <button className="sb-copy" onClick={() => write(product)}>
              <FilePenLine size={18} />
              <span>
                商品文案<small>{row.listing?.title || '生成标题、卖点与搜索词'}</small>
              </span>
              <ArrowUpRight size={16} />
            </button>
            <div className="sb-row sb-links">
              <input
                hidden
                ref={sheet}
                type="file"
                accept=".csv,text/csv"
                aria-label="选择套图 CSV"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) csv(file)
                  e.target.value = ''
                }}
              />
              <button onClick={() => sheet.current?.click()}>
                <FileSpreadsheet size={15} />
                导入资料
              </button>
              {exported.length > 0 && (
                <button onClick={() => void run(async () => notify(await exportCopies(exported)))}>
                  <FileDown size={15} />
                  导出 {exported.length} 份文案
                </button>
              )}
            </div>
          </>
        )}
      </aside>

      <main className="sb-stage">
        <div className="sb-row sb-top">
          <h3>{shot.name}</h3>
          <small>
            {digits(pos + 1)} / {digits(story.length)}
          </small>
          <div className="grow" />
          <div className="sb-sizes">
            {shot.channels.map((v) => (
              <button
                key={v}
                aria-label={'预览 ' + v}
                aria-pressed={ratio === v}
                onClick={() => show(v)}
              >
                {v}
              </button>
            ))}
          </div>
          <small>{sizes[ratio]}</small>
        </div>
        <Preview
          {...{ row, shot, ratio, brand }}
          zoom={(src) => {
            view(src)
            open('preview')
          }}
        />
        <div className="sb-tray">
          <div className="sb-row">
            <h3>镜头清单</h3>
            <small>每件 {shotCount(story)} 张</small>
            <div className="grow" />
            <button className="sb-action" onClick={() => open('template')}>
              <Layers3 size={15} />
              套图模板
            </button>
            <button
              className="sb-secondary"
              onClick={() => open('add')}
              disabled={story.length >= 8}
            >
              <Plus size={16} />
              加镜头
            </button>
          </div>
          <div className="sb-line" ref={timeline}>
            {story.map((item, i) => (
              <button
                key={item.key}
                draggable
                aria-pressed={pos === i}
                data-drag={drag === item.key}
                aria-label={'选择镜头 ' + (i + 1) + ' ' + item.name}
                onClick={() => focus(item)}
                onDragStart={(e) => {
                  hold(item.key)
                  e.dataTransfer.setData('text/plain', item.key)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => {
                  if (drag) e.preventDefault()
                }}
                onDrop={(e) => {
                  if (drag) {
                    e.preventDefault()
                    reorder(
                      story.findIndex((v) => v.key === drag),
                      i,
                    )
                  }
                }}
                onDragEnd={() => hold('')}
              >
                <SceneMini row={row} shot={item} />
                <span>
                  <b>{digits(i + 1)}</b>
                  {item.name}
                </span>
                <small>
                  {item.method === 'ai' ? 'AI 场景' : sets[item.background]} ·{' '}
                  {item.channels.length} 规格
                </small>
                <i>
                  <GripVertical size={14} />
                </i>
              </button>
            ))}
          </div>
          <div className="sb-row sb-reorder">
            <Tool title="镜头向前移" click={() => reorder(pos, pos - 1)} disabled={pos === 0}>
              <ArrowLeft size={15} />
            </Tool>
            <Tool
              title="镜头向后移"
              click={() => reorder(pos, pos + 1)}
              disabled={pos === story.length - 1}
            >
              <ArrowRight size={15} />
            </Tool>
            <small>拖动卡片调整顺序</small>
            <div className="grow" />
            {proof && (
              <>
                <button onClick={proof} className="sb-action">
                  查看试稿
                </button>
                <label className="sb-check">
                  <input
                    type="checkbox"
                    checked={reusable}
                    onChange={(e) => useProof(e.target.checked)}
                  />
                  沿用匹配试稿
                </label>
              </>
            )}
          </div>
        </div>
      </main>
      <aside className="sb-right">
        <div className="sb-row">
          <h3>镜头设置</h3>
          <div className="grow" />
          <Tool title="撤回镜头修改" click={() => step()} disabled={!edits?.before.length}>
            <Undo2 size={16} />
          </Tool>
          <Tool title="重做镜头修改" click={() => step(true)} disabled={!edits?.after.length}>
            <Redo2 size={16} />
          </Tool>
          <Tool title="复制当前镜头" disabled={story.length >= 8} click={duplicate}>
            <CopyPlus size={16} />
          </Tool>
          <Tool title="删除当前镜头" disabled={story.length === 1} click={removeShot}>
            <Trash2 size={16} />
          </Tool>
        </div>
        <label>
          镜头名称
          <input
            value={customName?.key === shot.key ? customName.value : shot.name}
            maxLength={24}
            onChange={(e) => {
              const value = e.target.value
              if (value.trim()) {
                patch({ name: value })
                writeName(undefined)
              } else writeName({ key: shot.key, value })
            }}
            onBlur={() => writeName(undefined)}
          />
        </label>
        <label>
          使用照片
          <select value={shot.role} onChange={(e) => patch({ role: e.target.value as Role })}>
            {keys(roles).map((v) => (
              <option key={v} value={v}>
                {roles[v]}
                {row && v !== 'front' && effective(row, v) === row ? '（缺图）' : ''}
              </option>
            ))}
          </select>
        </label>
        {fallback && (
          <small className="sb-warn">当前商品缺少{roles[shot.role]}照，将使用主图</small>
        )}
        <div className="sb-rule" />
        <div className="sb-choice">
          {(['local', 'ai'] as const).map((v) => (
            <button key={v} aria-pressed={shot.method === v} onClick={() => patch({ method: v })}>
              {v === 'ai' ? <Sparkles size={16} /> : <HardDrive size={16} />}
              {v === 'ai' ? 'AI 场景' : '本机布景'}
            </button>
          ))}
        </div>
        <div className="sb-backdrops">
          {keys(sets).map((v) => (
            <button
              key={v}
              aria-pressed={shot.background === v}
              onClick={() => patch({ background: v, scene: setPrompts[v] })}
            >
              <i data-set={v}>{shot.background === v && <Check size={14} />}</i>
              {sets[v]}
            </button>
          ))}
        </div>
        {shot.method === 'ai' ? (
          <>
            <label>
              场景描述
              <textarea
                rows={3}
                maxLength={300}
                value={shot.scene}
                onChange={(e) => patch({ scene: e.target.value })}
              />
            </label>
            <label>
              整套 AI 补充要求
              <textarea
                rows={2}
                maxLength={500}
                placeholder="选填，应用于所有 AI 镜头"
                value={brief}
                onChange={(e) => chooseBrief(e.target.value)}
              />
            </label>
            <small>
              {s.service.model.mode === 'api'
                ? '确认后发送选中的照片和描述，按镜头估算费用'
                : '当前模式仅在本机运行，云端效果会有不同'}
            </small>
          </>
        ) : (
          <small>使用实拍素材合成，无模型费用</small>
        )}
        <label>
          画面文字
          <select
            value={shot.caption}
            onChange={(e) => patch({ caption: e.target.value as Shot['caption'] })}
          >
            {keys(captions).map((v) => (
              <option key={v} value={v}>
                {captions[v]}
              </option>
            ))}
          </select>
        </label>
        {row &&
          shot.caption !== 'none' &&
          !(
            shot.caption === 'name'
              ? row.product_name
              : shot.caption === 'selling'
                ? row.selling_point
                : row[shot.caption]
          )?.trim() && (
            <small className="sb-warn">请在商品资料中填写{captions[shot.caption]}</small>
          )}
        <div className="sb-rule" />
        <div className="sb-row">
          <strong>输出尺寸</strong>
          <div className="grow" />
          <button
            className="sb-action"
            onClick={() => {
              arrange(story.map((v) => ({ ...v, channels: [...shot.channels] })))
              notify('已将尺寸应用到所有镜头')
            }}
          >
            同步到全部镜头
          </button>
        </div>
        <div className="sb-ratios">
          {ratios.map((v) => (
            <button
              key={v}
              aria-pressed={shot.channels.includes(v)}
              title={sizes[v]}
              aria-label={'输出尺寸 ' + v}
              onClick={() => toggleSize(v)}
            >
              <i style={{ aspectRatio: v.replace(':', '/') }} />
              {v}
              {shot.channels.includes(v) && <Check size={13} />}
            </button>
          ))}
        </div>
        <small className="sb-primary-size">
          <span>
            {shot.channels.length === 1 ? '可以多选，' : ''}试稿尺寸 {shot.channels[0]}
          </span>
          {ratio !== shot.channels[0] && (
            <button
              className="sb-action"
              onClick={() => {
                patch({ channels: [ratio, ...shot.channels.filter((v) => v !== ratio)] })
                notify('已将试稿尺寸设为 ' + ratio)
              }}
            >
              改用 {ratio} 试稿
            </button>
          )}
        </small>
      </aside>
      {panel === 'preview' && (
        <DeskDialog title="套图大图预览" className="sb-zoom" close={() => open(undefined)}>
          <button className="md-icon" aria-label="关闭预览" onClick={() => open(undefined)}>
            <X size={18} />
          </button>
          <img src={'data:image/png;base64,' + image} alt={shot.name} />
        </DeskDialog>
      )}
      {panel && panel !== 'preview' && (
        <DeskDialog
          small
          title={
            {
              manage: '管理角度与分组',
              group: '照片分组',
              remove: '移除商品',
              add: '选择镜头',
              template: '套图模板',
              split: '拆开商品',
            }[panel]
          }
          close={() => open(undefined)}
          className="sb-dialog"
        >
          <div className="sb-row">
            <h3>
              {
                {
                  manage: '管理角度与分组',
                  group: '这些照片属于同一件商品吗？',
                  remove: '从套图中移除这件商品？',
                  add: '添加一个镜头',
                  template: '套图模板',
                  split: '拆开商品',
                }[panel]
              }
            </h3>
            <div className="grow" />
            <button className="md-icon" aria-label="关闭" onClick={() => open(undefined)}>
              <X size={17} />
            </button>
          </div>
          {panel === 'group' && (
            <>
              <div className="sb-incoming">
                {pending.map((item, i) => (
                  <BlobImage key={i} blob={item.file} alt={item.filename} />
                ))}
              </div>
              <p>
                同款照片使用一份商品资料，第一张作为主图。每件最多 6 张，随后可以调整角度或拆分。
              </p>
              <div className="md-line">
                <button className="md-secondary" onClick={() => importNew(pending, false)}>
                  不同商品 · {pending.length} 件
                </button>
                <button
                  className="md-primary"
                  disabled={pending.length > 6}
                  onClick={() => importNew(pending, true)}
                >
                  同一件商品
                </button>
              </div>
            </>
          )}
          {panel === 'manage' && row && (
            <>
              <p>选择已有角度会互换照片。主图切换不会覆盖商品资料。</p>
              {[row, ...(row.views ?? [])].map((v, i) => {
                const role = i ? (v as { role: OtherRole }).role : 'front'
                return (
                  <div className="sb-row sb-angle" key={role}>
                    <BlobImage blob={v.file} />
                    <span title={v.filename}>{v.filename}</span>
                    {role === 'front' ? (
                      <strong>主图</strong>
                    ) : (
                      <select
                        aria-label={v.filename + ' 的角度'}
                        value={role}
                        onChange={(e) => change(changeRole(row, role, e.target.value as Role))}
                      >
                        {(['front', ...otherRoles] as const).map((r) => (
                          <option key={r} value={r}>
                            {r === 'front' ? '设为主图' : roles[r]}
                          </option>
                        ))}
                      </select>
                    )}
                    <ChooseButton
                      className="md-icon"
                      label={'替换' + roles[role]}
                      select={(files) => receive(files, role)}
                    >
                      <Replace size={15} />
                    </ChooseButton>
                    {role !== 'front' && (
                      <Tool title={'拆出' + roles[role]} click={() => separate(role)}>
                        <Split size={15} />
                      </Tool>
                    )}
                  </div>
                )
              })}
              {rows.some((v, i) => i !== product && !v.views?.length) && left > 0 && (
                <>
                  <h4>从其他商品选取同款角度</h4>
                  <div className="sb-select-more">
                    {rows.map((v, i) =>
                      i === product || v.views?.length ? null : (
                        <label key={i}>
                          <input
                            type="checkbox"
                            checked={merge.includes(i)}
                            disabled={!merge.includes(i) && merge.length === left}
                            onChange={() =>
                              mark(merge.includes(i) ? merge.filter((n) => n !== i) : [...merge, i])
                            }
                          />
                          <BlobImage blob={v.file} />
                          {v.sku_id} · {v.product_name}
                        </label>
                      ),
                    )}
                  </div>
                </>
              )}
              <div className="md-line">
                {!!row.views?.length && (
                  <button
                    className="md-secondary"
                    onClick={() => {
                      separate()
                      open(undefined)
                    }}
                  >
                    拆为独立商品
                  </button>
                )}
                <div className="grow" />
                <button
                  className="md-primary"
                  onClick={() => {
                    if (merge.length) groupExisting()
                    open(undefined)
                  }}
                >
                  {merge.length ? '合并 ' + merge.length + ' 张同款' : '完成'}
                </button>
              </div>
            </>
          )}
          {panel === 'remove' && row && (
            <>
              <p>
                将移除「{row.product_name}」及 {1 + (row.views?.length ?? 0)}{' '}
                张照片的草稿关联，原始文件和已出图的任务保留。
              </p>
              <button
                className="md-secondary"
                onClick={() => {
                  edit(rows.filter((_, i) => i !== product))
                  locate(Math.max(0, product - 1))
                  open(undefined)
                }}
              >
                移除这件商品
              </button>
            </>
          )}
          {panel === 'add' && (
            <div className="sb-add-grid">
              {keys(kinds).map((k) => (
                <button className="md-secondary" key={k} onClick={() => add(k)}>
                  <Plus size={15} />
                  {kinds[k]}
                </button>
              ))}
            </div>
          )}
          {panel === 'template' && (
            <>
              <p>应用模板将替换镜头清单，商品资料不变。AI 镜头在核对后才会运行。</p>
              <button
                className="md-secondary"
                onClick={() => {
                  const next = (['hero', 'white', 'selling', 'detail', 'spec'] as const).map((k) =>
                    newShot(k, ratio),
                  )
                  arrange(next)
                  focus(next[0])
                  open(undefined)
                }}
              >
                <HardDrive size={17} />
                本机上新 · 主图、白底、卖点、细节、规格
              </button>
              {templates.map((t) => (
                <button
                  className="md-secondary"
                  key={t.id}
                  onClick={() => {
                    const next = t.shots.map((v, i) => ({
                      ...newShot(i ? 'scene' : 'hero', ratio),
                      name: v.name.slice(0, 24),
                      scene: v.scene_description.slice(0, 300),
                      method: 'ai' as const,
                      role: 'front' as const,
                    }))
                    arrange(next)
                    focus(next[0])
                    open(undefined)
                  }}
                >
                  <Sparkles size={15} />
                  {t.name} · {t.shots.length} 个 AI 镜头
                </button>
              ))}
              <button className="md-tertiary" onClick={classic}>
                使用原版套图配方
                <ArrowRight size={15} />
              </button>
            </>
          )}
        </DeskDialog>
      )}
    </div>
  )
}

export function StoryReview({ quote, trial }: { quote: StoryQuote; trial: boolean }) {
  const used = quote.lines.filter((v) => v.proof).length
  const local = quote.lines.length - used - quote.ai
  const fallback = quote.lines.filter((v) => v.fallback).length
  return (
    <>
      <div className="sb-quote">
        <div>
          <small>输出文件</small>
          <strong>{quote.outputs} 张</strong>
        </div>
        <div>
          <small>沿用试稿</small>
          <strong>{used} 张</strong>
        </div>
        <div>
          <small>预估费用</small>
          <strong>{money(quote.estimate)}</strong>
        </div>
      </div>
      <p>
        {trial
          ? '只处理当前商品和镜头的第一个尺寸，其他镜头不会启动。'
          : '新做 ' + local + ' 个本机镜头、' + quote.ai + ' 个 AI 镜头。多尺寸共用同一份成图。'}
      </p>
      {fallback > 0 && (
        <p className="sb-warn">{fallback} 个镜头缺少指定角度，将沿用对应主图。请在下方核对。</p>
      )}
      <div className="sb-review" role="region" aria-label="逐项核对输出文件" tabIndex={0}>
        {quote.lines.map((v) => (
          <div key={v.sku + '-' + v.shot}>
            <strong>
              {v.sku} · {v.name}
            </strong>
            <span>{v.proof ? '沿用试稿' : v.method === 'ai' ? 'AI 场景' : '本机布景'}</span>
            <small className={v.fallback ? 'sb-warn' : ''}>
              {v.fallback ? '缺' + roles[v.role as Role] + '，改用主图' : roles[v.role as Role]} ·{' '}
              {v.filename}
            </small>
            <small>{v.channels.join(' / ')}</small>
            {!!v.text && <p>叠字　{v.text}</p>}
            {!!v.scene && !v.proof && <p>场景　{v.scene}</p>}
          </div>
        ))}
      </div>
      {quote.ai > 0 && quote.mode === 'api' ? (
        <p className="sb-warn">
          确认后将发送 AI 镜头对应的照片和描述到已配置的模型服务，按实际用量计费。
        </p>
      ) : (
        <p>
          {quote.ai && quote.mode === 'mock' ? 'AI 镜头使用带 MOCK 标记的模拟图。' : ''}
          本次不会调用云端模型。
        </p>
      )}
    </>
  )
}
