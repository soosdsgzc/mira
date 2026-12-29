import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { campaignApi, frameImage, type Campaign, type Change, type Proof } from './campaign'
import { errMsg } from './studio'
import { Busy, Message, Popup, Thumb } from './CampaignControls'

export function CampaignReview({
  item,
  change,
  title,
  description,
  total,
  skipped,
  confirm,
  canSave,
  cancel,
  children,
}: {
  item: Campaign
  change: Change
  title: string
  description: string
  total: number
  skipped: string[]
  confirm: () => void
  canSave: boolean
  cancel: () => void
  children: ReactNode
}) {
  const [offset, page] = useState(0)
  const [proofs, store] = useState<Record<number, Proof>>({})
  const [error, fail] = useState('')
  const [retry, again] = useState(0)
  const proof = proofs[offset]
  const problems = Object.values(proofs)
    .flatMap((p) => p.items)
    .filter((i) => i.error)
  const originals = new Map(item.frames.map((f) => [f.id, f]))
  useEffect(() => {
    if (proof) return
    let active = true
    fail('')
    void campaignApi
      .proofs(item, change, offset)
      .then((data) => {
        if (active) store((saved) => ({ ...saved, [offset]: data }))
      })
      .catch((e) => {
        if (active) fail(errMsg(e))
      })
    return () => {
      active = false
    }
  }, [item, change, offset, retry, proof])

  return (
    <Popup
      title={change.kind === 'restore' ? '核对恢复范围' : '核对本次修改'}
      close={cancel}
      wide
      footer={
        <>
          <button className="md-secondary" onClick={cancel}>
            继续调整
          </button>
          <button
            className="md-primary"
            disabled={!canSave || !proof?.items.length || !!problems.length || !!error}
            onClick={confirm}
          >
            确认{title}
            <ArrowRight size={15} />
          </button>
        </>
      }
    >
      <div className="cp-impact-head">
        <span>
          <strong>
            V{item.revision + 1} · {description}
          </strong>
          <p>
            当前 {item.count} 张，保存后共 {total} 张。
          </p>
        </span>
        {proof && proof.total > 4 && (
          <div className="cp-line">
            <button
              className="cp-plain"
              aria-label="前一组"
              disabled={offset < 4}
              onClick={() => page(offset - 4)}
            >
              <ChevronLeft size={15} />
            </button>
            <small>
              {1 + offset / 4} / {Math.ceil(proof.total / 4)}
            </small>
            <button
              className="cp-plain"
              aria-label="后一组"
              disabled={offset + 4 >= proof.total}
              onClick={() => page(offset + 4)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
      {error ? (
        <Message>
          {error}
          <button className="cp-link" onClick={() => again((v) => v + 1)}>
            <RefreshCw size={13} />
            重新读取
          </button>
        </Message>
      ) : !proof ? (
        <Busy>正在本机生成对比图</Busy>
      ) : (
        <div className="cp-proof-grid" key={offset}>
          <div className="cp-proof-legend">
            <span>修改前</span>
            <span>修改后</span>
            <span>变化明细 · 共 {proof.total} 项</span>
          </div>
          {proof.items.map((entry, i) => {
            const before = originals.get(entry.source)
            return (
              <div className="cp-proof-pair" key={i}>
                {before ? (
                  <Thumb url={frameImage(item.id, before, true)} alt="修改前" />
                ) : (
                  <small>无原图</small>
                )}
                {entry.image ? (
                  <img alt="修改后" src={'data:image/png;base64,' + entry.image} />
                ) : (
                  <small>{entry.error ? '排版失败' : '移出'}</small>
                )}
                <div>
                  <strong>{entry.name}</strong>
                  {entry.error ? (
                    <p className="cp-caution">{entry.error}</p>
                  ) : (
                    <p>{entry.changes.join(' · ')}</p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {!!problems.length && <Message>{problems[0].name} 未能排版，请返回调整。</Message>}
      {!!skipped.length && (
        <details open className="cp-details">
          <summary>有 {skipped.length} 项跳过</summary>
          <div className="cp-impact-list">
            {skipped.map((s, i) => (
              <div key={i} className="cp-not-applied">
                <small>{s}</small>
              </div>
            ))}
          </div>
        </details>
      )}
      {children}
    </Popup>
  )
}
