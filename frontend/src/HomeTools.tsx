import {
  Aperture,
  BadgePercent,
  PackageCheck,
  ArrowUpRight,
  Grid2X2,
  GalleryVertical,
  Camera,
  ImageUp,
  FolderOpen,
  Gift,
  Images,
  Layers,
  Layers3,
  LayoutTemplate,
  Maximize,
  Palette,
  PanelsTopLeft,
  ScanLine,
  ScanSearch,
  Wrench,
  ShoppingBag,
  SwatchBook,
} from 'lucide-react'
import { Fragment, type PointerEvent } from 'react'
import { looks, whiteBackdrop } from './Brief'
import type { Studio, CanvasEntry } from './studio'

function wash(e: PointerEvent<HTMLButtonElement>) {
  if (e.pointerType === 'touch') return
  const b = e.currentTarget,
    rect = b.getBoundingClientRect()
  b.style.setProperty('--x', e.clientX - rect.x + 'px')
  b.style.setProperty('--y', e.clientY - rect.y + 'px')
}
type Props = {
  s: Studio
  apply: (text: string) => void
  prompt: string
  scene: string
  start: (entry: CanvasEntry) => void
}
export function HomeTools({ s, apply, prompt, scene, start }: Props) {
  const actions = [
    {
      label: '商品主图',
      icon: ShoppingBag,
      tint: 'blue',
      detail: '纯净白底',
      active: prompt.startsWith(whiteBackdrop),
      run: () => apply(whiteBackdrop),
    },
    {
      label: '场景图',
      icon: Images,
      tint: 'cyan',
      detail: '自然换景',
      active: looks.some((l) => prompt.startsWith(l.prompt)),
      run: () => apply(scene),
    },
    {
      label: '商品套图',
      icon: Layers,
      tint: 'violet',
      detail: '多角度编排',
      run: () => s.openBatch('suite'),
    },
    {
      label: '商品详情页',
      icon: GalleryVertical,
      tint: 'blue',
      detail: '长图与切片',
      run: () => s.showWork({ view: 'detail' }),
    },
    {
      label: '主体修边',
      icon: ScanLine,
      tint: 'mint',
      detail: '精修轮廓',
      run: () => start('mask'),
    },
    {
      label: '光影调整',
      icon: Aperture,
      tint: 'amber',
      detail: '明暗质感',
      run: () => start('light'),
    },
    {
      label: '商品分析',
      icon: ScanSearch,
      tint: 'blue',
      detail: '提取资料',
      run: () => s.showWork({ view: 'analysis' }),
    },
    { label: '批量改图', icon: BadgePercent, tint: 'blue', run: () => s.showWork({ view: 'campaign' }) },
    { label: '上架交付', icon: PackageCheck, tint: 'mint delivery-launch', hint: '多尺寸出图 · 按商品分包', run: () => s.showWork({ view: 'delivery' }) },
    {
      label: '详情页草稿',
      icon: FolderOpen,
      tint: 'violet',
      run: () => s.showWork({ view: 'detail', records: true }),
    },
    { label: '商品图还原', icon: ImageUp, tint: 'cyan', run: () => s.showWork({ view: 'repair' }) },
    { label: '店铺样板', icon: LayoutTemplate, tint: 'amber', run: () => s.showWork({ view: 'templates' }) },
    { label: '图片工具箱', icon: Wrench, tint: 'blue', run: () => s.showWork({ view: 'tools' }) },
    { label: '批量改尺寸', icon: Maximize, tint: 'cyan', run: () => s.openBatch('sizes') },
    { label: '批量换风格', icon: SwatchBook, tint: 'violet', run: () => s.openBatch('styles') },
    { label: '多 SKU 一致', icon: Grid2X2, tint: 'mint', run: () => s.openBatch('consistent') },
    { label: '画板排版', icon: PanelsTopLeft, tint: 'amber', run: () => start('boards') },
    { label: '品牌套件', icon: Palette, tint: 'blue', run: () => s.openBatch('brand') },
  ]
  const common = [
    {
      label: '实景摄影棚',
      accessible: '进入实景摄影棚',
      detail: '实景布光与试拍',
      icon: Camera,
      tint: 'cyan',
      run: () => s.showWork({ view: 'loft' }),
    },
    {
      label: '系列出图',
      accessible: '进入系列出图',
      detail: '同系列统一出图',
      icon: Aperture,
      tint: 'violet',
      run: () => s.showWork({ view: 'launch', launchPane: 'series' }),
    },
    {
      label: '活动创作台',
      accessible: '进入活动创作台',
      detail: '活动海报组合创作',
      icon: Gift,
      tint: 'amber',
      run: () => s.showWork({ view: 'event' }),
    },
    {
      label: '批量上新',
      accessible: '进入批量上新',
      detail: '商品资料批量上新',
      icon: Layers3,
      tint: 'mint',
      run: () => s.showWork({ view: 'launch' }),
    },
  ]
  return (
    <section className="home-tools" aria-label="快捷创作">
      {actions.map(({ label, icon: Icon, detail, hint, active, tint, run }, i) => (
        <Fragment key={label}>
          {i === 7 && (
            <div className="home-tools-common" role="group" aria-label="常用入口">
              {common.map((item) => {
                const CommonIcon = item.icon
                return (
                  <button
                    key={item.label}
                    type="button"
                    className={'ht-card common ' + item.tint}
                    onPointerEnter={wash}
                    onClick={item.run}
                    aria-label={item.accessible}
                    title={item.accessible + ' · ' + item.detail}
                    disabled={s.busy}
                  >
                    <i aria-hidden="true" className="wash" />
                    <span className="tool-icon">
                      <CommonIcon size={20} />
                    </span>
                    <span className="tool-info">
                      <strong>{item.label}</strong>
                      <small>{item.detail}</small>
                    </span>
                    <i className="diagonal">
                      <ArrowUpRight size={16} />
                    </i>
                  </button>
                )
              })}
            </div>
          )}
          <button
            className={'ht-card ' + (detail ? 'feature ' : 'compact ') + tint}
            onPointerEnter={wash}
            onClick={run}
            aria-label={label}
            aria-pressed={active}
            disabled={s.busy}
          >
            <i aria-hidden="true" className="wash" />
            {detail && (
              <span className={'sample pic' + (i === 3 ? 6 : i > 3 ? i - 1 : i)} aria-hidden="true">
                <i className="proof" />
                {i === 5 && <i className="cut" />}
              </span>
            )}
            <span className="tool-icon">
              <Icon size={detail ? 23 : 19} />
            </span>
            <span className="tool-info">
              <strong>{label}</strong>
              {detail && <small>{detail}</small>}
              {hint && <small>{hint}</small>}
            </span>
            {hint && <span className="ht-sheets" aria-hidden="true"><i /><i /><i /></span>}
            {!detail && (
              <i className="diagonal">
                <ArrowUpRight size={16} />
              </i>
            )}
          </button>
        </Fragment>
      ))}
    </section>
  )
}
