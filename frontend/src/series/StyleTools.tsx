import { useState, type ReactNode } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ChevronDown,
  Check,
  LockKeyhole,
  Paintbrush,
  RotateCcw,
} from 'lucide-react'
import { useBlobImage } from '../TemplateMedia'
import { layouts, themes } from '../detail'
import type { Style } from './api'
import { Icon, Check as Pick } from './shared'

const systems: Record<Style['set'], [string, string, string?]> = {
  soft: ['柔光', '#e6eef5'],
  stage: ['暖白', '#f6e7d3'],
  arch: ['拱廊', '#bddae0'],
  plain: ['纯色', '#ffffff'],
  ice: ['冰川', '#CFE4FA', '0 0'],
  stone: ['石台', '#F7E9D8', '100% 0'],
  pearl: ['银白', '#EFEBF8', '100% 100%'],
  rouge: ['绯红', '#741526', '0 100%'],
}
export const styleName = (s: Style) => systems[s.set][0]
function Slider({
  title,
  value,
  change,
  min = 0,
  max = 100,
}: {
  title: string
  value: number
  change: (v: number) => void
  min?: number
  max?: number
}) {
  const n = Math.round(value * 100)
  return (
    <label className="sr-range">
      <span>{title}</span>
      <input
        style={{
          background:
            'linear-gradient(to right,var(--ice) ' + (100 * (n - min)) / (max - min) + '%, #dfe7f2 0)',
        }}
        type="range"
        min={min}
        max={max}
        value={n}
        aria-label={title}
        onChange={(e) => change(Number(e.target.value) / 100)}
      />
      <output>{n}%</output>
    </label>
  )
}
function Fold({
  title,
  extra,
  children,
  open = true,
}: {
  title: string
  extra?: ReactNode
  children: ReactNode
  open?: boolean
}) {
  const [on, show] = useState(open)
  return (
    <section className="sr-fold">
      <header>
        <button aria-expanded={on} onClick={() => show(!on)}>
          <ChevronDown size={14} />
          {title}
        </button>
        {extra}
      </header>
      {on && <div>{children}</div>}
    </section>
  )
}
export function StyleTools({
  value,
  change,
  reset,
  mask,
  children,
  details = true,
  small = false,
  colors = [],
  onlyDetail = false,
  scene = false,
}: {
  value: Style
  change: (v: Style) => void
  reset?: () => void
  mask?: () => void
  children?: ReactNode
  details?: boolean
  small?: boolean
  colors?: string[]
  onlyDetail?: boolean
  scene?: boolean
}) {
  const tiles = useBlobImage('/api/v1/studio-trial/sets')
  const update = (patch: Partial<Style>) => change({ ...value, ...patch })
  return (
    <div className="sr-tools">
      {children}
      <Fold
        title="背景与光影"
        extra={
          reset && (
            <Icon label="恢复当前试样参数" click={reset}>
              <RotateCcw size={14} />
            </Icon>
          )
        }
      >
        <div className="sr-backdrops">
          {(Object.keys(systems) as Style['set'][]).map((k) => {
            const [name, tone, position] = systems[k]
            return (
              <button
                key={k}
                onClick={() =>
                  update({
                    set: k,
                    paper: tone,
                    accent:
                      (
                        { stage: '#d3af88', arch: '#84adbd', soft: '#AFC6D9' } as Partial<
                          Record<string, string>
                        >
                      )[k] || value.accent,
                  })
                }
                aria-pressed={value.set === k}
                aria-label={name + '背景'}
              >
                <span
                  style={
                    position
                      ? {
                          backgroundColor: tone,
                          backgroundImage: tiles?.url ? 'url(' + tiles.url + ')' : undefined,
                          backgroundSize: '202% 202%',
                          backgroundPosition: position,
                        }
                      : { backgroundColor: tone }
                  }
                  data-set={k}
                >
                  {value.set === k && (
                    <i>
                      <Check size={11} strokeWidth={2.5} />
                    </i>
                  )}
                </span>
                {name}
              </button>
            )
          })}
        </div>
        <div className="sr-split sr-colors">
          <label>
            <input
              type="color"
              value={value.paper}
              aria-label="背景颜色"
              onChange={(e) => update({ paper: e.target.value })}
            />
            <span>{value.paper.toUpperCase()}</span>
          </label>
          {colors.length > 0 && (
            <span>
              {colors.map((c, i) => (
                <button
                  key={i}
                  style={{ background: c }}
                  title={'使用提取色 ' + c}
                  aria-label={'使用提取色 ' + (i + 1)}
                  onClick={() => update({ paper: c })}
                />
              ))}
            </span>
          )}
          <label title="背景辅色">
            <input
              type="color"
              value={value.accent}
              aria-label="背景辅色"
              onChange={(e) => update({ accent: e.target.value })}
            />
            辅色
          </label>
        </div>
        {scene && (
          <label>
            场景图
            <select
              aria-label="场景图背景"
              value={value.scene_backdrop}
              onChange={(e) => update({ scene_backdrop: e.target.value as Style['scene_backdrop'] })}
            >
              <option value="match">沿用试样背景</option>
              <option value="stone">暖白石台</option>
              <option value="ice">冰川蓝</option>
              <option value="pearl">银白微光</option>
              <option value="rouge">绯红展台</option>
            </select>
          </label>
        )}
        <Slider title="投影浓度" value={value.shadow} change={(shadow) => update({ shadow })} />
        <Slider title="光源方向" min={-100} value={value.light} change={(light) => update({ light })} />
      </Fold>
      <Fold
        title="商品主体"
        extra={
          <span className="sr-lock">
            <LockKeyhole size={12} />
            原图锁定
          </span>
        }
        open={!small}
      >
        <Slider
          title="主体大小"
          min={22}
          max={120}
          value={value.scale}
          change={(scale) => update({ scale })}
        />
        <Slider title="水平位置" min={12} max={88} value={value.x} change={(x) => update({ x })} />
        <Slider title="垂直位置" min={12} max={88} value={value.y} change={(y) => update({ y })} />
        {mask && (
          <button className="sr-edge" onClick={mask}>
            <Paintbrush size={14} />
            修边与保留整图
          </button>
        )}
      </Fold>
      {!onlyDetail && (
        <Fold title="图片文字" open={false}>
          <div className="sr-split">
            <Pick label="显示标题" value={value.headline} onChange={(headline) => update({ headline })}>
              标题
            </Pick>
            <Pick
              label="显示卖点"
              value={value.show_selling}
              onChange={(show_selling) => update({ show_selling })}
            >
              卖点
            </Pick>
            <Pick
              label="显示价格"
              value={value.show_price}
              onChange={(show_price) => update({ show_price })}
            >
              价格
            </Pick>
          </div>
          <div className="sr-split">
            <div className="sr-group">
              {(['left', 'center', 'right'] as const).map((k, i) => {
                const Symbol = [AlignLeft, AlignCenter, AlignRight][i]
                return (
                  <button
                    key={k}
                    aria-pressed={value.align === k}
                    aria-label={['靠左', '居中', '靠右'][i]}
                    onClick={() => update({ align: k })}
                  >
                    <Symbol size={16} />
                  </button>
                )
              })}
            </div>
            <select
              aria-label="标题字体"
              value={value.font}
              onChange={(e) => update({ font: e.target.value as Style['font'] })}
            >
              <option value="modern">现代黑体</option>
              <option value="song">典雅宋体</option>
            </select>
          </div>
          <Slider
            title="文字横移"
            min={-42}
            max={42}
            value={value.text_x}
            change={(text_x) => update({ text_x })}
          />
          <Slider
            title="文字纵移"
            min={-50}
            max={65}
            value={value.text_y}
            change={(text_y) => update({ text_y })}
          />
        </Fold>
      )}
      {details && (
        <Fold title={onlyDetail ? '详情版式' : '详情与文案'} open={false}>
          {!onlyDetail && (
            <label>
              详情主题
              <select
                aria-label="详情主题"
                value={value.theme}
                onChange={(e) => update({ theme: e.target.value as Style['theme'] })}
              >
                {Object.entries(themes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v[0]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            图文布局
            <select
              aria-label="详情图文布局"
              value={value.arrangement}
              onChange={(e) => update({ arrangement: e.target.value as Style['arrangement'] })}
            >
              {Object.entries(layouts).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {!onlyDetail && (
            <label>
              文案顺序
              <select
                aria-label="文案顺序"
                value={value.copy_order}
                onChange={(e) => update({ copy_order: e.target.value as Style['copy_order'] })}
              >
                <option value="selling">卖点优先</option>
                <option value="facts">规格优先</option>
              </select>
            </label>
          )}
        </Fold>
      )}
    </div>
  )
}
