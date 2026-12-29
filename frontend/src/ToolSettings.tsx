import { useState, type ReactNode } from 'react'
import {
  ArrowRightLeft,
  Check,
  Crop,
  FilePenLine,
  GalleryHorizontalEnd,
  ImageDown,
  ImagePlus,
  Scaling,
  Stamp,
  X,
} from 'lucide-react'
import { ChooseButton } from './DeskUI'
import { type Plan, type Tool } from './desk'
import type { Doc } from './document'

export const tools = {
  size: ['批量改尺寸', Scaling],
  compress: ['图片压缩', ImageDown],
  convert: ['格式转换', ArrowRightLeft],
  mark: ['批量加 Logo', Stamp],
  collage: ['图片拼接', GalleryHorizontalEnd],
  rename: ['批量重命名', FilePenLine],
  crop: ['裁切补边', Crop],
} as const
const presets = [
  ['1:1', '方形主图', 800, 800],
  ['3:4', '竖版主图', 1080, 1440],
  ['9:16', '全屏竖图', 1080, 1920],
  ['16:9', '横幅封面', 1920, 1080],
] as const
// Match actual output dimensions, including custom sizes at a supported aspect ratio.
export function ratioForOutput(
  { width, height }: { width: number; height: number },
  fallback: Doc['ratio'] = '1:1',
): Doc['ratio'] {
  return presets.find(([, , w, h]) => width * h === height * w)?.[0] ?? fallback
}
export function defaultsFor(tool: Tool, ratio?: Doc['ratio']): Plan {
  const [, , width, height] = presets.find(([key]) => key === ratio) ?? presets[0]
  return {
    tool,
    sources: [],
    sizes:
      tool === 'collage'
        ? [{ width: 1920, height: 1080 }]
        : tool === 'size' || tool === 'crop'
          ? [{ width, height }]
          : [],
    format: tool === 'compress' ? 'jpg' : tool === 'rename' ? 'keep' : 'png',
    quality: tool === 'compress' ? 80 : 90,
    limit_kb: 0,
    fit: tool === 'crop' ? 'cover' : 'contain',
    x: 0.5,
    y: 0.5,
    scale: 1,
    paper: tool === 'collage' ? '#edf4ff' : '#ffffff',
    transparent: tool === 'convert' || tool === 'mark',
    prefix: tool === 'rename' ? '新品' : '',
    naming: tool === 'rename' ? 'serial' : 'original',
    start: 1,
    logo: null,
    logo_x: 1,
    logo_y: 0,
    logo_scale: 0.18,
    opacity: 0.85,
    columns: 2,
    gap: 14,
  }
}
type Patch = (diff: Partial<Plan>) => void
function Choice<T extends string | number>({
  title,
  options,
  value,
  change,
}: {
  title: string
  options: readonly (readonly [T, ReactNode])[]
  value: T
  change: (v: T) => void
}) {
  return (
    <div role="group" aria-label={title} className="mt-options">
      {options.map(([key, label]) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => change(key)}>
          {label}
        </button>
      ))}
    </div>
  )
}
function Range({
  label,
  value,
  min = 0,
  max = 100,
  suffix = '%',
  change,
}: {
  label: string
  value: number
  min?: number
  max?: number
  suffix?: string
  change: (n: number) => void
}) {
  return (
    <label className="mt-range">
      <span>{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={Math.round(value)}
        onChange={(e) => change(+e.target.value)}
      />
      <output>
        {Math.round(value)}
        {suffix}
      </output>
    </label>
  )
}
function NumberInput({
  label,
  value,
  min,
  max,
  change,
}: {
  label: string
  value: number
  min: number
  max: number
  change: (value: number) => void
}) {
  return (
    <input
      aria-label={label}
      type="number"
      min={min}
      max={max}
      value={value || ''}
      placeholder={min === 0 ? '0' : label}
      onChange={(e) => change(Math.max(0, Math.min(max, Math.floor(+e.target.value))))}
    />
  )
}
function Anchor({
  x,
  y,
  change,
}: {
  x: number
  y: number
  change: (x: number, y: number) => void
}) {
  return (
    <div className="mt-anchor">
      {['左上', '上方', '右上', '左侧', '居中', '右侧', '左下', '下方', '右下'].map((label, i) => (
        <button
          title={label}
          key={label}
          aria-label={label}
          aria-pressed={x === (i % 3) / 2 && y === Math.floor(i / 3) / 2}
          onClick={() => change((i % 3) / 2, Math.floor(i / 3) / 2)}
        >
          <i />
        </button>
      ))}
    </div>
  )
}
type Settings = {
  plan: Plan
  patch: Patch
  brand: boolean
  logo: (file?: File) => void
  logoName: string
}
type Size = Plan['sizes'][number]
const same = ({ width: w, height: h }: Size, { width, height }: Size) => width === w && height === h
function Dimensions({ plan, patch }: { plan: Plan; patch: Patch }) {
  const { tool, sizes } = plan
  const multi = tool === 'size'
  const [custom, edit] = useState<Size>(sizes[0] ?? { width: 1000, height: 1000 })
  function select(size: Size) {
    if (!multi) {
      patch({ sizes: [size] })
      edit(size)
      return
    }
    const active = sizes.some((v) => same(size, v))
    patch({ sizes: active ? sizes.filter((v) => !same(v, size)) : [...sizes, size] })
  }
  const selected = sizes.some((v) => same(v, custom))
  const latest = multi ? custom : (sizes[0] ?? custom)
  function update(diff: Partial<Size>) {
    const size = { ...latest, ...diff }
    edit(size)
    if (!multi) patch({ sizes: [size] })
  }
  return (
    <section className="mt-sizes">
      <div className="md-line">
        <h3>输出尺寸</h3>
        <span className="grow" />
        <span className="md-quiet">{multi ? '可多选 · 最多 5 种' : '像素 px'}</span>
      </div>
      <div className="mt-presets">
        {presets.map(([ratio, label, width, height]) => {
          const shape = { width, height },
            active = sizes.some((v) => same(shape, v))
          return (
            <button
              key={ratio}
              aria-label={label + ' ' + ratio}
              aria-pressed={active}
              disabled={multi && !active && sizes.length === 5}
              onClick={() => select(shape)}
            >
              <i
                style={{
                  width: Math.min(18, (18 * width) / height),
                  height: Math.min(18, (18 * height) / width),
                }}
              />
              <span>
                {label}
                <small>
                  {width} × {height}
                </small>
              </span>
              {active && <Check size={14} />}
            </button>
          )
        })}
      </div>
      <div className="mt-custom">
        <NumberInput
          label="自定义宽度"
          min={16}
          max={8192}
          value={latest.width}
          change={(width) => update({ width })}
        />
        ×
        <NumberInput
          label="自定义高度"
          min={16}
          max={8192}
          value={latest.height}
          change={(height) => update({ height })}
        />
        {multi ? (
          <button
            className="md-soft"
            disabled={
              custom.width < 16 ||
              custom.height < 16 ||
              selected ||
              sizes.length >= 5 ||
              custom.width * custom.height > 24e6
            }
            onClick={() => select(custom)}
          >
            添加
          </button>
        ) : (
          <span>px</span>
        )}
      </div>
      {latest.width * latest.height > 24e6 || Math.min(latest.width, latest.height) < 16 ? (
        <p role="alert">每边至少 16 px，单图最多 2400 万像素</p>
      ) : null}
      {multi &&
        sizes.map((size) =>
          presets.some(([, , width, height]) => same(size, { width, height })) ? null : (
            <button
              key={size.width + 'x' + size.height}
              className="md-soft"
              aria-label={'移除 ' + size.width + ' × ' + size.height}
              onClick={() => select(size)}
            >
              {size.width} × {size.height}
              <X size={12} />
            </button>
          ),
        )}
    </section>
  )
}
function Options({ plan: p, patch }: { plan: Plan; patch: Patch }) {
  const canAlpha = p.format !== 'jpg'
  return (
    <section>
      <h3>文件格式</h3>
      <Choice
        title="输出格式"
        options={
          [
            ['png', 'PNG'],
            ['jpg', 'JPG'],
            ['webp', 'WebP'],
            ['keep', '跟随原图'],
          ] as const
        }
        value={p.format}
        change={(format) =>
          patch({ format, limit_kb: ['jpg', 'webp'].includes(format) ? p.limit_kb : 0 })
        }
      />
      {['webp', 'jpg', 'keep'].includes(p.format) && (
        <Range
          label="图像质量"
          min={10}
          value={p.quality}
          change={(quality) => patch({ quality })}
        />
      )}
      {p.tool === 'compress' &&
        (['jpg', 'webp'].includes(p.format) ? (
          <>
            <div className="mt-custom">
              <label>
                <input
                  type="checkbox"
                  checked={!!p.limit_kb}
                  onChange={(e) => patch({ limit_kb: e.target.checked ? 500 : 0 })}
                />{' '}
                限制文件大小
              </label>
              {p.limit_kb > 0 && (
                <>
                  <input
                    type="number"
                    min={1}
                    max={20000}
                    aria-label="大小上限 KB"
                    defaultValue={p.limit_kb}
                    onBlur={(e) => {
                      const limit_kb = Math.min(20000, Math.max(1, Math.round(+e.target.value)))
                      if (limit_kb !== p.limit_kb) patch({ limit_kb })
                      e.target.value = String(limit_kb)
                    }}
                    onChange={(e) => {
                      if (+e.target.value > 0) patch({ limit_kb: Math.round(+e.target.value) })
                    }}
                  />{' '}
                  KB
                </>
              )}
            </div>
            <p>优先保留像素尺寸。实际大小以导出为准。</p>
          </>
        ) : (
          <p>PNG 采用无损压缩。设置大小上限可选 JPG 或 WebP。</p>
        ))}
      <div className="md-line mt-papers">
        <span>底色</span>
        <div className="grow" />
        {['#ffffff', '#edf4ff', '#f9f4eb', '#182335'].map((c) => (
          <button
            key={c}
            className="mt-color"
            aria-label={'使用底色 ' + c}
            aria-pressed={(!canAlpha || !p.transparent) && p.paper === c}
            style={{ background: c }}
            onClick={() => patch({ paper: c, transparent: false })}
          />
        ))}
        <input
          type="color"
          value={p.paper}
          aria-label="自定义底色"
          onChange={(e) => patch({ paper: e.target.value, transparent: false })}
        />
        {canAlpha && (
          <button
            className="mt-color mt-checkers"
            aria-pressed={p.transparent}
            aria-label="保留透明"
            title="保留透明"
            onClick={() => patch({ transparent: true })}
          />
        )}
      </div>
      {p.format === 'jpg' && <p>JPG 会用底色填充透明区域。</p>}
    </section>
  )
}
export default function ToolSettings({ plan: p, patch, brand, logo, logoName }: Settings) {
  const { tool } = p
  return (
    <>
      {tool === 'mark' && (
        <section>
          <h3>品牌标志</h3>
          <div className="md-line">
            <ChooseButton label="选择 Logo 文件" select={(files) => logo(files[0])}>
              <ImagePlus size={16} />
              {p.logo ? '更换 Logo' : '上传 Logo'}
            </ChooseButton>
            {brand && (
              <button className="md-soft" onClick={() => logo()}>
                用品牌套件
              </button>
            )}
          </div>
          <p className="truncate">{logoName || '支持透明 PNG、JPG 和 WebP，最大 5 MB'}</p>
          <div className="mt-position">
            <Anchor
              x={p.logo_x}
              y={p.logo_y}
              change={(logo_x, logo_y) => patch({ logo_x, logo_y })}
            />
            <div>
              <Range
                label="宽度"
                min={3}
                max={80}
                value={p.logo_scale * 100}
                change={(v) => patch({ logo_scale: v / 100 })}
              />
              <Range
                label="透明度"
                value={(1 - p.opacity) * 100}
                change={(v) => patch({ opacity: 1 - v / 100 })}
              />
            </div>
          </div>
        </section>
      )}
      {tool === 'collage' && (
        <section>
          <h3>排列方式</h3>
          <Choice
            title="拼图排布"
            options={[
              [1, '竖排'],
              [30, '横排'],
              [2, '两列'],
              [3, '三列'],
            ]}
            value={p.columns}
            change={(columns) => patch({ columns })}
          />
          <Range
            label="间距"
            max={160}
            value={p.gap}
            suffix=" px"
            change={(gap) => patch({ gap })}
          />
        </section>
      )}
      {['size', 'crop', 'collage'].includes(tool) && (
        <>
          <Dimensions plan={p} patch={patch} />
          <section>
            <h3>画面适配</h3>
            <Choice
              title="画面适配"
              options={
                [
                  ['contain', '完整保留'],
                  ['cover', '铺满裁切'],
                ] as const
              }
              value={p.fit}
              change={(fit) => patch({ fit })}
            />
            <div className="mt-position">
              <Anchor x={p.x} y={p.y} change={(x, y) => patch({ x, y })} />
              <div>
                <Range
                  label="缩放"
                  min={25}
                  max={300}
                  value={p.scale * 100}
                  change={(n) => patch({ scale: n / 100 })}
                />
                <button className="md-tertiary" onClick={() => patch({ x: 0.5, y: 0.5, scale: 1 })}>
                  居中并还原
                </button>
              </div>
            </div>
          </section>
        </>
      )}
      {tool !== 'rename' && <Options plan={p} patch={patch} />}
      {tool === 'rename' && (
        <section>
          <h3>命名规则</h3>
          <p>按下方缩略图的顺序另存副本，原文件保留。</p>
          <label className="mt-field">
            文件名前缀
            <input
              aria-label="文件名前缀"
              value={p.prefix}
              maxLength={40}
              placeholder="例如 春季上新"
              onChange={(e) => patch({ prefix: e.target.value })}
            />
          </label>
          <Choice
            title="命名方式"
            options={
              [
                ['serial', '序号'],
                ['original', '原名'],
                ['both', '序号 + 原名'],
              ] as const
            }
            value={p.naming}
            change={(naming) => patch({ naming })}
          />
          {p.naming !== 'original' && (
            <label className="mt-field">
              起始序号
              <NumberInput
                label="起始序号"
                value={p.start}
                min={0}
                max={99999}
                change={(start) => patch({ start })}
              />
            </label>
          )}
          <p>遇到重名时自动追加数字，保持原始格式与画质。</p>
        </section>
      )}
    </>
  )
}
