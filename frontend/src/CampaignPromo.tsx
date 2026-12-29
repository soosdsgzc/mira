import { useRef, useState } from 'react'
import {
  ArrowDownToLine,
  CalendarDays,
  Check,
  CircleX,
  FileSpreadsheet,
  Move,
  Plus,
  Replace,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { download } from './api'
import { errMsg } from './studio'
import type { Frame, Sale, Stamp } from './campaign'
import { priceCsv, readPrices, stickers, type Gesture } from './campaignDraft'
import { ColorField, Message, RangeField, Segments } from './CampaignControls'

export function CampaignPromo({
  sale: s,
  chosen,
  frame,
  change,
  gesture,
  draw,
  retouch,
}: {
  sale: Sale
  chosen: Frame[]
  frame: Frame
  change: (patch: Partial<Sale>) => void
  gesture: Gesture
  draw: (gesture: Gesture) => void
  retouch: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  const n = chosen.filter((f) => Object.hasOwn(f.fields, 'price')).length
  const sticking = s.mark === 'add'
  const saved = chosen.filter((f) => f.stamp).length
  const st = s.sticker
  function sticker(p: Partial<Stamp>) {
    change({ mark: 'add', sticker: { ...st, ...p } })
  }
  async function saveSheet() {
    fail('')
    tell('')
    try {
      const csv = priceCsv(chosen)
      tell(await download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), '映造-商品价格表.csv'))
    } catch (e) {
      fail(errMsg(e))
    }
  }
  async function importSheet(file?: File) {
    if (!file) return
    fail('')
    tell('')
    try {
      change({ sheet: await readPrices(file), filename: file.name })
    } catch (e) {
      change({ sheet: '', filename: '' })
      fail(errMsg(e))
    }
  }
  return (
    <>
      <Segments<Sale['panel']>
        label="营销工具"
        value={s.panel}
        items={[
          [
            'text',
            <>
              价格与文案
              {(s.title !== null || s.selling !== null || s.price_mode !== 'keep' || s.find) && <i />}
            </>,
          ],
          ['sticker', <>活动贴纸{s.mark !== 'keep' && <i />}</>],
        ]}
        set={(panel) => {
          change({ panel })
          draw(panel === 'sticker' && sticking ? 'stamp' : 'idle')
        }}
      />
      {s.panel === 'text' ? (
        <>
          <section className="cp-block">
            <div className="cp-row">
              <h4>商品定价</h4>
              <small>{n} 张含价格</small>
            </div>
            <div className="cp-prices" role="group" aria-label="调价方式">
              {(
                [
                  ['keep', '不改价'],
                  ['set', '统一价'],
                  ['discount', '打折'],
                  ['csv', '价格表'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  aria-pressed={s.price_mode === key}
                  onClick={() => {
                    change({ price_mode: key })
                    fail('')
                    tell('')
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {n < chosen.length && (
              <p className="cp-how">
                {chosen.length - n} 张没有价格层
                <button onClick={retouch}>
                  去框选价格
                  <Plus size={12} />
                </button>
              </p>
            )}
            {s.price_mode === 'set' && (
              <label className="cp-label">
                统一售价
                <input
                  value={s.amount}
                  placeholder="如 129.90，沿用原币种"
                  inputMode="decimal"
                  maxLength={32}
                  onChange={(e) => change({ amount: e.target.value })}
                />
              </label>
            )}
            {s.price_mode === 'discount' && (
              <>
                <label className="cp-label">
                  按各自的当前价格打折
                  <span className="cp-input-unit">
                    <input
                      aria-label="折扣"
                      inputMode="decimal"
                      value={s.discount}
                      maxLength={8}
                      onChange={(e) => change({ discount: e.target.value })}
                      placeholder="输入 0 到 10 之间的数字"
                    />
                    <span>折</span>
                  </span>
                </label>
                <div className="cp-quick">
                  {['7', '8', '8.5', '9'].map((v) => (
                    <button key={v} aria-pressed={s.discount === v} onClick={() => change({ discount: v })}>
                      {v} 折
                    </button>
                  ))}
                </div>
              </>
            )}
            {s.price_mode === 'csv' && (
              <>
                <button className="cp-import" onClick={() => picker.current?.click()}>
                  <FileSpreadsheet size={20} />
                  <span>{s.filename || '导入 CSV 价格表'}</span>
                </button>
                <input
                  hidden
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="导入 CSV 价格表"
                  ref={picker}
                  onChange={(e) => {
                    void importSheet(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <p>根据 SKU 对应新价格。表中只保留选中的商品，每个 SKU 一行。</p>
                <button className="cp-link" onClick={() => void saveSheet()}>
                  <ArrowDownToLine size={14} />
                  下载所选商品价格表
                </button>
                {s.sheet && (
                  <details className="cp-details">
                    <summary>查看导入内容</summary>
                    <pre>{s.sheet.slice(0, 2400)}</pre>
                  </details>
                )}
                {notice && (
                  <Message ok close={() => tell('')}>
                    {notice}
                  </Message>
                )}
                {error && <Message close={() => fail('')}>{error}</Message>}
              </>
            )}
          </section>
          <section className="cp-block">
            <div className="cp-row">
              <h4>统一文案</h4>
              <small>未填写则保留原文</small>
            </div>
            {(['title', 'selling'] as const).map((key) => {
              const label = key === 'title' ? '标题' : '卖点'
              const clearing = s[key] === ''
              return (
                <div key={key} className="cp-label">
                  <div className="cp-row">
                    <label htmlFor={'cp-' + key}>{label}</label>
                    {s[key] !== null ? (
                      <button className="cp-link" onClick={() => change({ [key]: null })}>
                        <Undo2 size={12} />
                        保留原文
                      </button>
                    ) : (
                      <button
                        className="cp-subtle"
                        aria-label={'清空' + label}
                        onClick={() => change({ [key]: '' })}
                      >
                        清空
                      </button>
                    )}
                  </div>
                  <input
                    id={'cp-' + key}
                    disabled={clearing}
                    placeholder={clearing ? '将清空所有选中图片的' + label : '输入新的商品' + label}
                    maxLength={key === 'title' ? 160 : 300}
                    value={s[key] ?? ''}
                    onChange={(e) => change({ [key]: e.target.value || null })}
                  />
                </div>
              )
            })}
          </section>
          <section className="cp-block">
            <div className="cp-row">
              <h4>
                <Replace size={15} />
                查找替换
              </h4>
              {!!s.find && (
                <button className="cp-link" onClick={() => change({ find: '', replace: '' })}>
                  重置
                </button>
              )}
            </div>
            <input
              aria-label="查找文字或日期"
              maxLength={120}
              placeholder="查找文字或日期，如 6.18"
              value={s.find}
              onChange={(e) => change({ find: e.target.value })}
            />
            <input
              aria-label="替换为"
              maxLength={300}
              placeholder="替换为，留空将删除匹配内容"
              value={s.replace}
              onChange={(e) => change({ replace: e.target.value })}
            />
            <p>匹配全部可编辑文字和贴纸，保留品牌和价格层。</p>
          </section>
          <button
            className="cp-more-stickers"
            onClick={() => {
              change({ panel: 'sticker' })
              if (sticking) draw('stamp')
            }}
          >
            <Tag size={16} />
            {sticking ? '调整贴纸 · ' + st.caption : s.mark === 'remove' ? '将移除贴纸' : '添加活动贴纸'}
            <Plus size={16} />
          </button>
        </>
      ) : (
        <>
          <section className="cp-block">
            <div className="cp-row">
              <h4>贴纸样式</h4>
              {s.mark !== 'keep' && (
                <button
                  className="cp-link"
                  onClick={() => {
                    change({ mark: 'keep' })
                    draw('idle')
                  }}
                >
                  <Undo2 size={13} />
                  保留原样
                </button>
              )}
            </div>
            <div className="cp-badges">
              {stickers.map((preset) => (
                <button
                  key={preset.style}
                  onClick={() => {
                    sticker({
                      style: preset.style,
                      caption: preset.caption,
                      color: preset.color,
                      ink: '#ffffff',
                    })
                    draw('stamp')
                  }}
                  aria-pressed={sticking && st.style === preset.style}
                  aria-label={preset.label + '贴纸'}
                >
                  <span className={'cp-stamp-' + preset.style} style={{ backgroundColor: preset.color }}>
                    {preset.caption}
                  </span>
                  {sticking && st.style === preset.style && <Check size={13} />}
                </button>
              ))}
            </div>
            {!sticking && (
              <p>
                {s.mark === 'remove'
                  ? '已选图片的活动贴纸将移除。'
                  : '选择一个样式即可预览，拖动图上的贴纸可调整位置。'}
              </p>
            )}
            {saved > 0 && (
              <div className="cp-row">
                <button
                  className="cp-link"
                  disabled={!frame.stamp}
                  onClick={() => {
                    if (frame.stamp) change({ sticker: frame.stamp, mark: 'add' })
                    draw('stamp')
                  }}
                >
                  沿用当前贴纸
                </button>
                <button
                  className="cp-danger"
                  onClick={() => {
                    change({ mark: s.mark === 'remove' ? 'keep' : 'remove' })
                    draw('idle')
                  }}
                >
                  {s.mark === 'remove' ? (
                    <>
                      <CircleX size={13} />
                      取消移除
                    </>
                  ) : (
                    <>
                      <Trash2 size={13} />
                      移除 {saved} 张贴纸
                    </>
                  )}
                </button>
              </div>
            )}
          </section>
          {sticking && (
            <>
              <section className="cp-block">
                <label className="cp-label">
                  贴纸文字
                  <input
                    maxLength={48}
                    value={st.caption}
                    placeholder="如 限时优惠"
                    onChange={(e) => sticker({ caption: e.target.value })}
                  />
                </label>
                <label className="cp-label">
                  <span>
                    <CalendarDays size={14} />
                    活动日期（选填）
                  </span>
                  <span className="cp-input-unit">
                    <input
                      value={st.date}
                      placeholder="如 12.21 – 12.31"
                      maxLength={60}
                      onChange={(e) => sticker({ date: e.target.value })}
                    />
                    {st.date && (
                      <button aria-label="清除日期" onClick={() => sticker({ date: '' })}>
                        <X size={13} />
                      </button>
                    )}
                  </span>
                </label>
                <ColorField label="贴纸底色" color={st.color} set={(color) => sticker({ color })} />
                <ColorField label="文字颜色" color={st.ink} set={(ink) => sticker({ ink })} />
                {st.color.toLowerCase() === st.ink.toLowerCase() && (
                  <Message>文字和底色相同，请换一种颜色。</Message>
                )}
              </section>
              <section className="cp-block">
                <div className="cp-row">
                  <h4>
                    <Move size={15} />
                    大小与位置
                  </h4>
                  <small>{gesture === 'stamp' ? '可在图上拖动' : ''}</small>
                </div>
                <RangeField
                  label="尺寸"
                  min={12}
                  max={65}
                  step={0.5}
                  value={Math.round(st.size * 200) / 2}
                  set={(v) => sticker({ size: v / 100 })}
                />
                <RangeField
                  label="横向"
                  value={Math.round(st.x * 100)}
                  set={(v) => sticker({ x: v / 100 })}
                />
                <RangeField
                  label="纵向"
                  value={Math.round(st.y * 100)}
                  set={(v) => sticker({ y: v / 100 })}
                />
                <div className="cp-quick">
                  {['左上', '右上', '左下', '右下'].map((s, i) => (
                    <button
                      key={s}
                      onClick={() => sticker({ x: i % 2 ? 0.96 : 0.04, y: i < 2 ? 0.026 : 0.96 })}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <p>每张图片保留一枚活动贴纸，再次添加将替换原来的贴纸。</p>
              </section>
            </>
          )}
        </>
      )}
    </>
  )
}
