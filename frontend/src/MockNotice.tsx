import { HardDrive } from 'lucide-react'

export function MockNotice({ className }: { className: string }) {
  return (
    <div className={className} role="note">
      <HardDrive size={16} />
      <strong>模拟模式</strong>
      <span>在本机用原图和预设背景合成，带 MOCK 标记。不会发送素材或产生费用。</span>
    </div>
  )
}
