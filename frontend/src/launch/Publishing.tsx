import { useState } from 'react'
import {
  Check,
  ChevronRight,
  CopyPlus,
  Eye,
  FilePlus2,
  ImagePlus,
  Layers3,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { ChooseButton } from '../DeskUI'
import { useCatalogRead as useRead } from '../catalogState'
import { inGroups, localTime, sourceOf } from '../desk'
import {
  details,
  kinds,
  layouts,
  makeBlock,
  names,
  previewInput,
  replacePhoto,
  themes,
  widths,
  type Kind,
  type PageBlock,
  type Sheet,
} from '../detail'
import type { Listing } from '../story'
import { api } from './api'
import { Loading, Move, Thumb } from './Common'
import { dataSrc, medium, reorder, type Ui } from './model'
import type { EditProps } from './Inspector'

function Attach({ edit, copy }: { edit: EditProps; copy?: boolean }) {
  const { p, write, ui } = edit
  const list = copy ? p.copies : p.pages
  if (!list.length) return null
  return (
    <details className="la-expand">
      <summary>
        {copy ? '查看同名文案' : '查看可关联的详情页'} <small>{list.length} 份</small>
      </summary>
      <p>
        {copy ? '名称相同的文案可能属于其他商品，请先核对。' : '未填货号的详情页需人工确认。'}
        选用会替换编辑区里的{copy ? '文案' : '详情'}，保存前可还原。
      </p>
      {list.map((v) => (
        <button
          className="la-next"
          key={v.id}
          onClick={() =>
            ui.act(async () => {
              const data = await api.part(p, copy ? 'copy' : 'page', v)
              if (data.listing) write({ listing: data.listing })
              if (data.page) write({ page: data.page })
              ui.tell('已放入编辑区，请核对内容和货号')
            })
          }
        >
          <span>
            {v.name}
            <small>
              {v.sku || (copy ? '同名待核对' : '未填货号')} · {localTime(v.updated)}
            </small>
          </span>
          选用
          <ChevronRight size={15} />
        </button>
      ))}
    </details>
  )
}

export function CopyForm(edit: EditProps) {
  const { p, d, write } = edit
  const [words, change] = useState<string>()
  const c = d.listing
  const base = () => {
    const body = [d.selling, p.profile.card.facts, d.price].filter(Boolean).join(' · ')
    write({
      listing: {
        title: d.title.slice(0, 100),
        points: [(d.selling || p.profile.card.facts).slice(0, 100)],
        description: body.slice(0, 500),
        keywords: [d.title.slice(0, 32)],
      },
    })
    change(undefined)
  }
  function patch(diff: Partial<Listing>) {
    if (c) write({ listing: { ...c, ...diff } })
  }
  return (
    <div className="la-form">
      <p className="la-hint">
        {p.plan.scheme.copy_required
          ? '将随本次交付附上文案文件，请核对名称、卖点和售价。'
          : '本方案不要求文案，已保存的内容不会随包交付。'}
      </p>
      <Attach edit={edit} copy />
      {!c ? (
        <div className="la-empty">
          <CopyPlus size={26} />
          <h3>补一份上架文案</h3>
          <p>从本方案的标题、卖点和价格开始编辑，资料仅在本机使用。</p>
          <button className="md-primary" onClick={base}>
            <Plus size={15} />
            用商品资料起稿
          </button>
        </div>
      ) : (
        <>
          <label>
            上架标题
            <input
              value={c.title}
              maxLength={100}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <div className="la-row between">
            <h3>
              卖点 <small>{c.points.length} / 3</small>
            </h3>
            <button
              className="la-link"
              disabled={c.points.length >= 3}
              onClick={() => patch({ points: [...c.points, ''] })}
            >
              <Plus size={14} />
              新增卖点
            </button>
          </div>
          {c.points.map((v, i) => (
            <div key={i} className="la-row">
              <input
                aria-label={'文案卖点 ' + (i + 1)}
                value={v}
                maxLength={100}
                onChange={(e) =>
                  patch({ points: c.points.map((s, j) => (j === i ? e.target.value : s)) })
                }
              />
              <button
                className="la-icon"
                disabled={c.points.length === 1}
                aria-label={'移除卖点 ' + (i + 1)}
                onClick={() => patch({ points: c.points.filter((_, j) => i !== j) })}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          <label>
            商品描述
            <textarea
              rows={5}
              maxLength={500}
              value={c.description}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </label>
          <label>
            关键词 <small>用逗号分隔，最多 8 个</small>
            <input
              maxLength={300}
              value={words ?? c.keywords.join('、')}
              onChange={(e) => {
                const s = e.target.value
                change(s)
                patch({
                  keywords: s
                    .split(/[,，、]/)
                    .map((x) => x.trim())
                    .filter(Boolean),
                })
              }}
              onBlur={() => change(undefined)}
            />
          </label>
          <div className="la-row between">
            <button className="la-link" onClick={base}>
              重新套用本方案资料
            </button>
            <button className="la-link" onClick={() => write({ listing: null })}>
              <Trash2 size={14} />
              移除本方案文案
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export function makeSection(kind: Kind, { d, p }: Pick<EditProps, 'd' | 'p'>): PageBlock {
  const facts = p.profile.card.facts
  return makeBlock(kind, {
    title: (kind === 'hero' ? d.title : names[kind]).slice(0, 100),
    price: kind === 'hero' && !!d.price,
    body: (kind === 'specs'
      ? facts
      : kind === 'benefits'
        ? d.listing?.points.join('\n') || d.selling
        : kind === 'detail'
          ? facts
          : d.selling
    ).slice(0, 500),
  })
}
export function SheetPreview({ page, b }: { page: Sheet; b: PageBlock }) {
  const args = previewInput(page, b)
  const read = useRead(JSON.stringify(args), () => details.preview(args), 180)
  return (
    <div className="la-page-preview">
      {read.data ? (
        <img src={dataSrc(read.data.jpeg)} alt={names[b.kind] + '预览'} />
      ) : (
        <Loading issue={read.issue} retry={read.retry}>
          正在排版
        </Loading>
      )}
    </div>
  )
}

function PageEditor({
  ui,
  p,
  page,
  save,
}: {
  ui: Ui
  p: EditProps['p']
  page: Sheet
  save: (next: Sheet) => void
}) {
  const [idx, pick] = useState(0)
  const [whole, view] = useState(false)
  const i = Math.min(idx, page.blocks.length - 1)
  const cur = page.blocks[i]
  const patch = (diff: Partial<Sheet>) => save({ ...page, ...diff })
  function update(diff: Partial<PageBlock>, other?: Partial<Sheet>) {
    patch({ ...other, blocks: page.blocks.map((b, j) => (i === j ? { ...b, ...diff } : b)) })
  }
  function choose(items: Sheet['photos']) {
    const photos = [...new Map([...page.photos, ...items].map((v) => [v.key, v])).values()]
    if (photos.length > 30) throw Error('详情页最多关联 30 张配图')
    if (!items.length) return
    update(replacePhoto(cur, items[0].key), { photos })
  }
  function useArt(key: string, label: string) {
    return ui.act(async () => {
      const art = p.edition.images[key]
      if (art)
        choose([{ key: art.media || (await api.reference(p, art)).key, name: label + '.png' }])
    })
  }
  return (
    <>
      <div className="la-row between wrap">
        <h3>内容顺序</h3>
        <button className="la-link" onClick={() => view(!whole)}>
          <Eye size={15} />
          {whole ? '单屏编辑' : '预览整页'}
        </button>
      </div>
      <nav className="la-tags">
        {page.blocks.map((b, j) => (
          <button
            key={b.id}
            aria-pressed={j === i && !whole}
            onClick={() => {
              pick(j)
              view(false)
            }}
          >
            {j + 1} {names[b.kind]}
            {b.hidden && ' · 隐藏'}
          </button>
        ))}
      </nav>
      {whole ? (
        <div className="la-whole">
          {page.blocks.map((b) =>
            b.hidden ? null : <SheetPreview key={b.id} page={page} b={b} />,
          )}
        </div>
      ) : (
        <>
          <div className="la-block">
            <SheetPreview page={page} b={cur} />
            <div className="la-form">
              <div className="la-row between">
                <strong>{names[cur.kind]}</strong>
                <Move
                  index={i}
                  label={names[cur.kind]}
                  count={page.blocks.length}
                  onChange={(to) => {
                    patch({ blocks: reorder(page.blocks, i, to) })
                    pick(to)
                  }}
                />
                <button
                  className="la-icon"
                  disabled={page.blocks.length === 1}
                  aria-label="移除当前模块"
                  onClick={() => patch({ blocks: page.blocks.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <label>
                版式
                <select
                  value={cur.layout}
                  onChange={(e) => update({ layout: e.target.value as PageBlock['layout'] })}
                >
                  {Object.entries(layouts).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                高度 · {cur.height}%
                <input
                  type="range"
                  min="45"
                  max="145"
                  value={cur.height}
                  onChange={(e) => update({ height: +e.target.value })}
                />
              </label>
              <div className="la-row wrap">
                <label className="la-box">
                  <input
                    type="checkbox"
                    checked={cur.price}
                    disabled={cur.layout === 'photo'}
                    onChange={(e) => update({ price: e.target.checked })}
                  />
                  显示价格
                </label>
                <label className="la-box">
                  <input
                    type="checkbox"
                    checked={cur.hidden}
                    onChange={(e) => update({ hidden: e.target.checked })}
                  />
                  隐藏
                </label>
              </div>
            </div>
          </div>
          {cur.layout !== 'photo' && (
            <>
              <div className="la-pair">
                <label>
                  模块标题
                  <input
                    maxLength={100}
                    value={cur.title}
                    onChange={(e) => update({ title: e.target.value })}
                  />
                </label>
                <label>
                  小标签
                  <input
                    maxLength={36}
                    value={cur.tag}
                    onChange={(e) => update({ tag: e.target.value })}
                  />
                </label>
              </div>
              <label>
                模块正文
                <textarea
                  rows={3}
                  maxLength={500}
                  value={cur.body}
                  onChange={(e) => update({ body: e.target.value })}
                />
              </label>
            </>
          )}

          <div className="la-row between">
            <h3>模块配图</h3>
            <ChooseButton
              label="上传详情页配图"
              multiple
              disabled={ui.busy}
              select={(files) => ui.act(async () => choose(await inGroups(files, sourceOf)))}
            >
              <ImagePlus size={15} />
              上传配图
            </ChooseButton>
          </div>
          <div className="la-film">
            {page.photos.map((ph) => (
              <button
                key={ph.key}
                aria-label={'使用 ' + ph.name}
                aria-pressed={cur.photo === ph.key && cur.layout !== 'type'}
                onClick={() => choose([ph])}
              >
                <Thumb plan={p.plan.id} unit={p.row.unit} value={medium(ph.key)} />
                {ph.name}
              </button>
            ))}
            {p.plan.scheme.slots
              .filter((s) => p.edition.images[s.key])
              .map((s) => (
                <button key={s.key} onClick={() => useArt(s.key, s.label)}>
                  <Thumb plan={p.plan.id} unit={p.row.unit} value={p.edition.images[s.key]} />
                  {s.label}原图
                </button>
              ))}
            {!page.photos.length && !Object.keys(p.edition.images).length && (
              <p>可先使用纯文字版式，稍后再添加照片。</p>
            )}
          </div>
          {cur.layout !== 'type' && (
            <label>
              照片显示
              <select
                value={cur.fit}
                onChange={(e) => update({ fit: e.target.value as PageBlock['fit'] })}
              >
                <option value="fit">完整显示</option>
                <option value="fill">铺满并裁切</option>
              </select>
            </label>
          )}
        </>
      )}
      <details className="la-expand">
        <summary>页面规格和价格</summary>
        <div className="la-form">
          <div className="la-pair">
            <label>
              详情页名称
              <input
                maxLength={100}
                value={page.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label>
              详情售价
              <input
                maxLength={40}
                value={page.price}
                onChange={(e) => patch({ price: e.target.value })}
              />
            </label>
          </div>
          <div className="la-row">
            <label>
              页宽
              <select
                value={page.width}
                onChange={(e) => patch({ width: +e.target.value as Sheet['width'] })}
              >
                {widths.map((w) => (
                  <option key={w} value={w}>
                    {w} px
                  </option>
                ))}
              </select>
            </label>
            <label>
              配色
              <select
                value={page.theme}
                onChange={(e) => patch({ theme: e.target.value as Sheet['theme'] })}
              >
                {Object.entries(themes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v[0]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              字体
              <select
                value={page.font}
                onChange={(e) => patch({ font: e.target.value as Sheet['font'] })}
              >
                <option value="modern">现代</option>
                <option value="song">宋体</option>
              </select>
            </label>
          </div>
        </div>
      </details>
    </>
  )
}

export function PageForm(edit: EditProps) {
  const { p, d, ui, write } = edit
  const s = p.plan.scheme
  const page = d.page
  const [version, reset] = useState(0)
  const [kind, pick] = useState<Kind>('benefits')
  function fill() {
    const needs: Kind[] = s.sections.length ? s.sections : ['hero']
    const next: Sheet = {
      name: d.title.slice(0, 100),
      sku: p.row.sku,
      width: 750,
      theme: 'glacier',
      font: 'modern',
      price: d.price,
      photos: p.profile.card.photos,
      blocks: needs.map((v) => makeSection(v, edit)),
    }
    if (next.photos.length) next.blocks[0] = replacePhoto(next.blocks[0], next.photos[0].key)
    write({ page: next })
    reset((x) => x + 1)
  }
  const absent = s.sections.filter((k) => !page?.blocks.some((b) => b.kind === k && !b.hidden))
  return (
    <div className="la-form">
      <div className="la-hint">
        {!s.sections.length ? (
          '本方案不要求详情页，已保存的内容不会随包交付。'
        ) : absent.length ? (
          '还缺 ' + absent.map((k) => names[k]).join('、')
        ) : (
          <>
            <Check size={15} />
            已包含所需详情模块
          </>
        )}
      </div>
      <Attach
        edit={{
          ...edit,
          write: (v) => {
            write(v)
            reset((x) => x + 1)
          },
        }}
      />
      {!page ? (
        <div className="la-empty">
          <FilePlus2 size={24} />
          <h3>为这件商品做一份详情页</h3>
          <p>按本方案要求排好模块，使用档案内容起稿。</p>
          <button className="md-primary" onClick={fill}>
            <Layers3 size={16} />
            按方案起稿
          </button>
        </div>
      ) : (
        <>
          <PageEditor
            ui={ui}
            key={version}
            p={{ ...p, edition: d }}
            page={page}
            save={(v) => write({ page: v })}
          />
          <div className="la-row">
            <select
              aria-label="新增模块类型"
              value={kind}
              onChange={(e) => pick(e.target.value as Kind)}
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {names[k]}
                </option>
              ))}
            </select>
            <button
              className="md-soft"
              disabled={page.blocks.length >= 12}
              onClick={() =>
                write({ page: { ...page, blocks: [...page.blocks, makeSection(kind, edit)] } })
              }
            >
              <Plus size={15} />
              添加模块
            </button>
          </div>
          <div className="la-row between">
            <button className="la-link" onClick={fill}>
              重新按方案起稿
            </button>
            <button className="la-link" onClick={() => write({ page: null })}>
              <Trash2 size={14} />
              移除本方案详情
            </button>
          </div>
        </>
      )}
    </div>
  )
}
