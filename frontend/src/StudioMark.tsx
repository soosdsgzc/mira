import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Modal } from './ui'

export function StudioMark() {
  return <img className="studio-mark" src="/mark.svg" alt="" draggable={false} />
}

export function BrandName() {
  return (
    <strong className="wordmark">
      映造
      <img alt="MIRA" src="/mira.svg" draggable={false} />
    </strong>
  )
}

export function MarkPreview({ close }: { close: () => void }) {
  const [play, replay] = useState(0)
  return (
    <Modal title="映造 · mira" close={close} kind="mark-preview">
      <button className="mark-stage" aria-label="重播字标" onClick={() => replay((v) => v + 1)}>
        <picture key={play}>
          <source media="(prefers-reduced-motion: reduce)" srcSet="/mira-lockup.svg" />
          <img src={'/mira-motion.svg?play=' + play} alt="映造 mira 动态标志" />
        </picture>
      </button>
      <div className="mark-states">
        收起时 <StudioMark /> 展开时 <img width="138" src="/mira-full.svg" alt="映造 MIRA" />
        <button className="btn bevel" onClick={() => replay((v) => v + 1)}>
          <RefreshCw size={14} />
          重播
        </button>
      </div>
    </Modal>
  )
}
