import { useEffect, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, ScanText, X } from 'lucide-react'
import type { Job } from './batch'

type Item = Job['items'][number]
const pending = (item: Item) => ['queued', 'paused', 'running'].includes(item.status)

export function AutoPromptButton({ item, open }: { item: Item; open: () => void }) {
  const ready = !!(item.auto_prompt?.trim() || item.auto_prompt_en?.trim())
  const label = ready ? '自动提示词' : pending(item) ? '提示词待生成' : '提示词未生成'
  return (
    <button
      className="bt-auto-button"
      data-ready={ready}
      aria-label={[item.sku_id, item.style_name, label].filter(Boolean).join(' · ')}
      aria-haspopup="dialog"
      onClick={open}
    >
      <ScanText size={15} aria-hidden />
      {label}
      <ChevronRight size={13} aria-hidden />
    </button>
  )
}

function PromptText({ value, lang }: { value: string; lang: 'zh' | 'en' }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const label = lang === 'zh' ? '中文' : '英文'
  useEffect(() => {
    if (copy === 'idle') return
    const timer = window.setTimeout(() => setCopy('idle'), 2500)
    return () => clearTimeout(timer)
  }, [copy])
  async function copyText() {
    try {
      await navigator.clipboard.writeText(value)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }
  return (
    <section className="bt-prompt-text">
      <div className="bt-line">
        <h3>{label}</h3>
        <div className="grow" />
        <button className="btn compact" aria-label={'复制' + label + '提示词'} onClick={copyText}>
          {copy === 'copied' ? <Check size={14} /> : <Copy size={14} />}
          <span role="status">
            {copy === 'copied' ? '已复制' : copy === 'manual' ? '请选中文字复制' : '复制'}
          </span>
        </button>
      </div>
      <p lang={lang}>{value}</p>
    </section>
  )
}

type Props = {
  item: Item
  items: Item[]
  select: (itemId: string) => void
  close: () => void
  offline: boolean
  simulated: boolean
}
export function AutoPromptPanel({ item, items, select, close, offline, simulated }: Props) {
  const index = items.findIndex((row) => row.id === item.id)
  const zh = item.auto_prompt?.trim(),
    en = item.auto_prompt_en?.trim()
  const waiting = pending(item)
  const reason =
    item.status === 'paused'
      ? '任务已暂停，继续处理后将自动更新。'
      : item.status === 'canceled'
        ? '任务已取消，未生成提示词。'
        : item.status === 'failed'
          ? '识图未完成，请在任务列表查看失败原因。'
          : waiting
            ? '识图完成后会自动显示，无需刷新。'
            : '这件商品没有可用的提示词记录。'
  return (
    <div className="bt-prompt-panel">
      <div className="bt-line">
        <ScanText size={20} aria-hidden />
        <h2>自动提示词</h2>
        <small>{simulated ? '模拟 · 只读' : '只读'}</small>
        <div className="grow" />
        <button className="btn icon" onClick={close} aria-label="关闭自动提示词">
          <X size={18} />
        </button>
      </div>
      <div className="bt-line bt-prompt-meta">
        <div>
          <strong>{item.product_name || item.original_filename}</strong>
          <small>{[item.sku_id, item.style_name].filter(Boolean).join(' · ')}</small>
        </div>
        {items.length > 1 && (
          <>
            <button
              className="btn icon bevel"
              aria-label="上一件商品的提示词"
              disabled={index <= 0}
              onClick={() => select(items[index - 1].id)}
            >
              <ChevronLeft size={16} />
            </button>
            <small>
              {index + 1} / {items.length}
            </small>
            <button
              className="btn icon bevel"
              aria-label="下一件商品的提示词"
              disabled={index >= items.length - 1}
              onClick={() => select(items[index + 1].id)}
            >
              <ChevronRight size={16} />
            </button>
          </>
        )}
      </div>
      {offline && <small role="status">正在重新连接，暂时显示上次读取的内容。</small>}
      <div key={item.id} className="bt-prompt-content" aria-live="polite">
        {zh && <PromptText lang="zh" value={zh} />}
        {en && <PromptText lang="en" value={en} />}
        {!zh && !en && (
          <div className="bt-prompt-wait">
            <ScanText size={25} aria-hidden />
            <h3>{waiting ? '待生成' : '暂无提示词'}</h3>
            <p>{reason}</p>
          </div>
        )}
      </div>
    </div>
  )
}
