import { useState } from 'react'
import { PencilLine, RotateCcw } from 'lucide-react'
import { type Edit, type Frame, type Line, type Project, type Take } from './api'
import { type Space, dims, Picture } from './shared'
import { StyleTools } from './StyleTools'
import { MaskEditor } from './Surface'

export function Correction({
  space,
  project,
  line,
  f,
  take,
  apply,
  dirty,
  comment,
}: {
  comment?: string
  space: Space
  project: Project
  line: Line
  f: Frame
  take: Take
  apply: (edit: Edit) => void
  dirty: (v: boolean) => void
}) {
  const [patch, set] = useState<Edit>({})
  const [mask, show] = useState(false)
  const edit = (next: Edit) => {
    set({ ...patch, ...next })
    dirty(true)
  }
  const asset = take.assets[f.key]
  const page = take.edition.page
  const block = page?.blocks.find((b) => b.id === f.format)
  const listing = f.key === '@copy' ? take.edition.listing : null
  const values = asset?.fields
  const base = asset?.style || project.style
  const style = patch.style || (block ? { ...base, arrangement: block.layout } : base)
  const cut = patch.cut || asset?.cut
  const heading = patch.heading ?? listing?.title ?? block?.title ?? values?.title ?? take.edition.title
  const detail =
    patch.subtitle ?? listing?.description ?? block?.body ?? values?.selling ?? take.edition.selling
  const price = block
    ? (patch.price ?? (block.price ? page?.price || '' : ''))
    : style.show_price
      ? (patch.price ?? values?.price ?? take.edition.price)
      : ''
  const usePrice = (value: string) =>
    edit({ price: value, ...(!block ? { style: { ...style, show_price: !!value.trim() } } : {}) })
  const links = line.frames.filter((x) => x.key === f.key)
  const background = !asset && !listing && !block
  const reset = () => {
    set({})
    dirty(false)
  }
  const ready = !!Object.keys(patch).length
  return (
    <>
      <div className="sr-edit-banner">
        <span>
          {links.length > 1
            ? '此图位共用底稿，将同步检查 ' + links.map(dims).join('、')
            : '只调整「' + f.label + '」'}
          。另存为第 {line.version + 1} 版，复审前保留原方案。
        </span>
        {ready && (
          <button className="la-link" onClick={reset}>
            <RotateCcw size={13} />
            重置
          </button>
        )}
      </div>
      {background && (
        <p className="sr-callout">
          这是已有平面图。调整后将用商品档案的原图重新合成，无法直接拆分旧图里的文字。可回到原编辑处处理。
        </p>
      )}
      {comment && (
        <div className="sr-callout sr-current-note">
          <b>本版批注</b>
          <p>{comment}</p>
          {!listing && (
            <button
              className="la-link"
              disabled={!!patch.instruction}
              onClick={() => edit({ instruction: comment })}
            >
              引用到修改指令
            </button>
          )}
        </div>
      )}
      <div className="sr-fields">
        {!listing && (
          <>
            <label className="sr-input">
              修改指令 · 本机解析
              <textarea
                rows={2}
                maxLength={300}
                placeholder="例如，标题往左移，阴影再淡一点"
                value={patch.instruction || ''}
                onChange={(e) => edit({ instruction: e.target.value })}
              />
            </label>
            <div className="sr-tags">
              {['减淡阴影', '换暖白背景', block ? '主体放大' : '标题往左移'].map((s) => (
                <button key={s} onClick={() => edit({ instruction: s })}>
                  {s}
                </button>
              ))}
            </div>
          </>
        )}
        <label className="sr-input">
          标题
          <input
            value={heading}
            maxLength={100}
            onChange={(e) =>
              edit({
                heading: e.target.value,
                ...(!block && !listing ? { style: { ...style, headline: !!e.target.value } } : {}),
              })
            }
          />
        </label>
        <label className="sr-input">
          {listing ? '商品描述' : block ? '详情正文' : '卖点'}
          <textarea
            rows={2}
            maxLength={500}
            value={detail}
            onChange={(e) =>
              edit({
                subtitle: e.target.value,
                ...(!block && !listing ? { style: { ...style, show_selling: !!e.target.value } } : {}),
              })
            }
          />
        </label>
        {listing ? (
          <>
            <label className="sr-input">
              卖点 · 每行一项，最多三项
              <textarea
                rows={3}
                maxLength={302}
                value={(patch.points || listing.points).join('\n')}
                onChange={(e) => edit({ points: e.target.value.split('\n') })}
              />
            </label>
            <label className="sr-input">
              关键词 · 用逗号隔开
              <textarea
                rows={2}
                maxLength={263}
                value={(patch.keywords || listing.keywords).join('，')}
                onChange={(e) => edit({ keywords: e.target.value.split(/[,，]/) })}
              />
            </label>
          </>
        ) : (
          <>
            <label className="sr-input">
              显示售价 · 本方案 {take.edition.price || '未填写'}
              <input
                value={price}
                placeholder={price ? '留空则隐藏' : '本图未显示 · 输入价格即可显示'}
                maxLength={32}
                onChange={(e) => usePrice(e.target.value)}
              />
            </label>
            {take.edition.price && price && price !== take.edition.price && (
              <button className="la-link sr-apply-price" onClick={() => usePrice(take.edition.price)}>
                使用方案价 {take.edition.price}
              </button>
            )}
            {asset && (
              <div className="sr-inline">
                <Picture media={asset.source} />
                <small>{patch.cut ? '已调整修边，保存后生效' : '原图主体已锁定'}</small>
              </div>
            )}
          </>
        )}
      </div>
      {!listing && (
        <StyleTools
          value={style}
          onlyDetail={!!block}
          small
          details={!!block}
          change={(style) => edit({ style })}
          mask={asset ? () => show(true) : undefined}
        />
      )}
      <div className="sr-editsave">
        <button
          className="md-primary"
          disabled={space.ui.busy || !ready}
          onClick={() =>
            apply({
              ...patch,
              points: patch.points?.map((x) => x.trim()).filter(Boolean),
              keywords: patch.keywords?.map((x) => x.trim()).filter(Boolean),
            })
          }
        >
          <PencilLine size={15} />
          另存修改版
        </button>
      </div>
      {mask && cut && (
        <MaskEditor
          proof={{
            plan: project.plan,
            unit: line.unit,
            stamp: line.stamp,
            cut,
            style: block ? { ...style, headline: false, show_price: false, show_selling: false } : style,
          }}
          close={() => show(false)}
          save={(cut) => {
            edit({ cut })
            show(false)
          }}
        />
      )}
    </>
  )
}
