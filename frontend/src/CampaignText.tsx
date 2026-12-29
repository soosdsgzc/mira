import { useState } from 'react'
import {
  PencilLine,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  Languages,
  LoaderCircle,
  Plus,
  ScanText,
  SquareDashed,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { Popup, ColorField, LanguageSelect, RangeField, RectField, Segments } from './CampaignControls'
import type { Frame, Line, Patch, Scan, Workspace } from './campaign'
import { fromLine, patchFor, protectedText, type Gesture } from './campaignDraft'

type TextProps = {
  frame: Frame
  w: Workspace
  update: (patch: Partial<Workspace>) => void
  draw: (g: Gesture) => void
  gesture: Gesture
  scan: () => void
  reading: boolean
  picked: (line: Line) => void
}
export function ScanPanel({
  w,
  update,
  scan,
  reading,
  picked,
  frame,
  translate = false,
}: TextProps & { translate?: boolean }) {
  const data = w.scan
  const [proof, adjust] = useState<{ index: number; value: string }>()
  function correctLine() {
    if (!proof || !proof.value.trim()) return
    const l = data.lines[proof.index]
    if (!l) {
      adjust(undefined)
      return
    }
    const old = fromLine(l, frame)
    const text = proof.value.trim()
    const lines = data.lines.map((item, i) => (i === proof.index ? { ...item, text } : item))
    const regions = data.regions.flatMap((r) =>
      r.box.x === old.box.x && r.box.y === old.box.y ? (protectedText(text) ? [] : [{ ...r, text }]) : [r],
    )
    editScan({ lines, regions })
    adjust(undefined)
  }
  function editScan(partial: Partial<Scan>) {
    update({ scan: { ...data, ...partial } })
  }
  return (
    <section className="cp-block cp-scan">
      <div className="cp-row">
        <h4>
          <ScanText size={15} />
          识别图中文字
        </h4>
        <small>仅在本机</small>
      </div>
      <LanguageSelect
        title="图片语言"
        value={data.locale}
        disabled={reading}
        set={(locale) => {
          if (reading || locale === data.locale) return
          editScan({ locale, lines: [], regions: [], completed: false })
        }}
      />
      <button
        type="button"
        disabled={reading}
        className={data.completed ? 'md-secondary' : 'md-soft'}
        onClick={scan}
      >
        {reading ? (
          <>
            <LoaderCircle size={15} className="spin" />
            识别中…
          </>
        ) : (
          <>
            <ScanText size={16} />
            {data.completed ? '重新识别' : '本机识别文字'}
          </>
        )}
      </button>
      {data.completed && !data.lines.length && <p>没有找到清晰文字。可以更换语言再试，或手动框选。</p>}
      {data.lines.length > 0 && (
        <>
          <div className="cp-row">
            <small>{translate ? '勾选需要翻译的行' : '选择一行，在原位改字'}</small>
            <small>{data.lines.length} 行</small>
          </div>
          <div className="cp-ocr-list">
            {data.lines.map((line, i) => {
              const draft = fromLine(line, frame)
              const on = translate
                ? data.regions.some((p) => p.box.x === draft.box.x && p.box.y === draft.box.y)
                : w.patch?.box.x === draft.box.x && w.patch?.box.y === draft.box.y
              const locked = translate && (draft.role === 'price' || protectedText(line.text))
              return (
                <div className="cp-ocr-row" key={i}>
                  <button
                    title={locked ? '保留价格、数字与规格' : line.text}
                    disabled={locked || line.text.length > 300}
                    aria-pressed={on}
                    onClick={() => picked(line)}
                  >
                    <i>{on ? <Check size={12} /> : i + 1}</i>
                    <span>{line.text}</span>
                    {locked ? (
                      <small>保留</small>
                    ) : line.text.length > 300 ? (
                      <small>请缩短</small>
                    ) : (
                      line.confidence < 0.8 && <small>请核对</small>
                    )}
                  </button>
                  <button
                    type="button"
                    className="cp-plain"
                    aria-label={'校对识别行 ' + (i + 1)}
                    title="校对识别文字"
                    onClick={() => adjust({ index: i, value: line.text })}
                  >
                    <PencilLine size={13} />
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}
      {!reading && (!data.completed || data.lines.length > 0) && (
        <p>
          {data.completed ? '点每行右侧的笔可校对原文。' : '识别结果可手动修正。'}请核对商标、价格和小字。
        </p>
      )}
      {proof && (
        <Popup
          title={'校对识别行 ' + (proof.index + 1)}
          close={() => adjust(undefined)}
          footer={
            <>
              <button className="md-secondary" onClick={() => adjust(undefined)}>
                取消
              </button>
              <button
                className="md-primary"
                onClick={correctLine}
                disabled={!proof.value.trim() || proof.value.trim().length > 300}
              >
                保存校对
              </button>
            </>
          }
        >
          <label className="cp-label">
            识别原文
            <input
              value={proof.value}
              onChange={(e) => adjust({ ...proof, value: e.target.value })}
              maxLength={300}
            />
          </label>
          <p>只修正识别结果，原图不变。已选的识字框会采用校对后的原文，已填的替换文字请单独核对。</p>
        </Popup>
      )}
    </section>
  )
}

export function CampaignText(props: TextProps) {
  const { frame, w, update, draw, gesture } = props
  const p = w.patch
  function patch(part: Partial<Patch>) {
    if (p) update({ patch: { ...p, ...part }, remove: false })
  }
  function clear() {
    update({ patch: null, index: null, remove: false })
    draw('patch')
  }
  function manual() {
    if (gesture === 'patch' && !p) {
      update({ patch: patchFor({ x: 0.08, y: 0.08, w: 0.42, h: 0.12 }), index: null, remove: false })
    }
    draw('patch')
  }
  function choose(index: number) {
    update({ patch: frame.patches[index], index, remove: false })
    draw('patch')
  }
  const edits = frame.patches
  const pending = p && !w.remove
  return (
    <>
      <div className="cp-row">
        <button className="cp-action" aria-pressed={gesture === 'patch'} onClick={p ? clear : manual}>
          {p ? <Plus size={15} /> : <SquareDashed size={15} />}
          {p ? '框选新区域' : '手动框选'}
        </button>
        <small>{gesture === 'patch' ? '在图上拖出文字框' : '只修改当前图'}</small>
      </div>
      {!p && <ScanPanel {...props} />}
      {p && (
        <section className="cp-block">
          <div className="cp-row">
            <h4>{w.index !== null ? '区域 ' + (w.index + 1) : '改字区域'}</h4>
            <button className="cp-subtle" onClick={clear}>
              <X size={14} />
              取消选择
            </button>
          </div>
          {pending && (
            <>
              <label className="cp-label">
                替换文字
                <textarea
                  rows={2}
                  placeholder="留空只修补背景"
                  maxLength={300}
                  value={p.text}
                  onChange={(e) => patch({ text: e.target.value })}
                />
              </label>
              <div className="cp-row">
                <label className="cp-inline-select">
                  文字类型
                  <select
                    aria-label="文字类型"
                    value={p.role}
                    onChange={(e) => patch({ role: e.target.value as Patch['role'] })}
                  >
                    <option value="custom">普通文字</option>
                    <option value="title">标题</option>
                    <option value="selling">卖点</option>
                    <option value="price">价格</option>
                  </select>
                </label>
                <button
                  className="cp-link"
                  disabled={!p.text.trim() || p.role === 'price'}
                  onClick={() => {
                    update({ tool: 'translate', scan: { ...w.scan, regions: [{ ...p, role: 'custom' }] } })
                    draw('idle')
                  }}
                >
                  <Languages size={14} />
                  去翻译
                </button>
              </div>
              {p.role !== 'custom' && (
                <p>
                  保存后可在「营销」里统一修改此处
                  {p.role === 'price' ? '价格' : p.role === 'title' ? '标题' : '卖点'}。
                </p>
              )}
              <RectField value={p.box} set={(box) => patch({ box })} />
            </>
          )}
          {w.index !== null && (
            <button
              className={w.remove ? 'md-secondary' : 'cp-danger'}
              onClick={() => update({ remove: !w.remove })}
            >
              {w.remove ? (
                <>
                  <Undo2 size={14} />
                  取消移除
                </>
              ) : (
                <>
                  <Trash2 size={14} />
                  移除此区域
                </>
              )}
            </button>
          )}
        </section>
      )}
      {pending && (
        <>
          <section className="cp-block">
            <h4>修补背景</h4>
            <Segments<Patch['fill']>
              label="背景处理"
              items={[
                ['blend', '边缘补色'],
                ['solid', '纯色'],
                ['keep', '保留背景'],
              ]}
              value={p.fill}
              set={(fill) => {
                patch({ fill })
                draw('patch')
              }}
            />
            {p.fill === 'solid' && (
              <ColorField
                label="背景"
                color={p.paper}
                set={(paper) => patch({ paper })}
                picking={gesture === 'paper'}
                sample={() => draw(gesture === 'paper' ? 'patch' : 'paper')}
              />
            )}
            <p>
              {p.fill === 'blend'
                ? '从选框外取色填底。若旧字有残留，请把边缘向外拉一点。'
                : p.fill === 'solid'
                  ? '在原图上取色，覆盖选框内的旧文字。'
                  : '直接叠加文字，保留原图内容。'}
            </p>
          </section>
          {p.text && (
            <section className="cp-block">
              <h4>文字样式</h4>
              <div className="cp-type-row">
                <button
                  className="cp-action"
                  aria-pressed={p.bold}
                  aria-label="加粗"
                  onClick={() => patch({ bold: !p.bold })}
                >
                  <Bold size={15} />
                </button>
                <Segments<Patch['align']>
                  label="对齐方式"
                  value={p.align}
                  set={(align) => patch({ align })}
                  items={[
                    ['left', <AlignLeft key="l" aria-label="左对齐" size={16} />],
                    ['center', <AlignCenter key="c" aria-label="居中" size={16} />],
                    ['right', <AlignRight key="r" aria-label="右对齐" size={16} />],
                  ]}
                />
              </div>
              <RangeField
                label="字号"
                min={15}
                value={Math.round(p.scale * 100)}
                set={(v) => patch({ scale: v / 100 })}
              />
              <ColorField
                label="文字"
                color={p.ink}
                set={(ink) => patch({ ink })}
                picking={gesture === 'ink'}
                sample={() => draw(gesture === 'ink' ? 'patch' : 'ink')}
              />
            </section>
          )}
        </>
      )}
      {!!edits.length && (
        <section className="cp-block">
          <h4>已保存区域 · {edits.length}</h4>
          <div className="cp-ocr-list">
            {edits.map((existing, i) => (
              <button key={i} aria-pressed={w.index === i} onClick={() => choose(i)}>
                <i>{i + 1}</i>
                <span>{existing.text || '背景修补'}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {p && <ScanPanel {...props} />}
      {!p && (
        <section className="cp-tips">
          <strong>也可以直接框选</strong>
          <p>拖动选区可移动，拖角点可放大。背景复杂时，建议放大后再调整边缘。</p>
        </section>
      )}
    </>
  )
}
