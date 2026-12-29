import { useRef, useState } from 'react'
import { Crop, History, ImagePlus, Search, X } from 'lucide-react'
import { type Box, type Source } from './api'
import { type Product, type Art, api } from '../launch/api'
import { ALL, refArt, type Ui } from '../launch/model'
import { useCatalogRead as useRead } from '../catalogState'
import { Thumb } from '../launch/Common'
import { sourceOf } from '../desk'
import { Empty, Icon, ErrorLine, Picture, Loading, Modal } from './shared'
import { RegionPick } from './Surface'

export type Reference = { source: Source; box?: Box }

function Library({
  ui,
  current,
  choose,
  close,
}: {
  ui: Ui
  current?: Product
  choose: (r: Reference) => void
  close: () => void
}) {
  const [q, write] = useState('')
  const [id, open] = useState(current?.row.unit || '')
  const board = useRead(ui.plan.id + q, () => api.board(ui.plan.id, { ...ALL, query: q.trim() }), 100)
  const lookup = useRead(id, () => api.read(ui.plan.id, id))
  const p = lookup.data
  const items: { art: Art; label: string }[] = p
    ? [
        ...p.plan.scheme.slots
          .filter((s) => p.edition.images[s.key])
          .map((s) => ({ art: p.edition.images[s.key], label: s.label })),
        ...p.choices
          .filter((c) => c.available)
          .map((c) => ({ art: refArt(c.shot.ref), label: c.shot.shot })),
      ]
    : []
  return (
    <Modal title="从历史好稿取色" wide close={close} blocked={ui.busy}>
      <p>从现有方案或历史通过稿提取色调与构图。参考图里的商品、标志和文字都不会直接放入新稿。</p>
      <ErrorLine message={ui.error || board.issue || lookup.issue} />
      <div className="sr-library">
        <aside className="sr-scroll">
          <label className="sr-search">
            <Search size={15} />
            <input
              aria-label="搜索历史好稿"
              type="search"
              placeholder="输入货号或名称"
              value={q}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          {board.data?.rows.map((r) => (
            <button key={r.unit} aria-pressed={r.unit === id} onClick={() => open(r.unit)}>
              {r.name}
              <small>{r.sku}</small>
            </button>
          ))}
          {board.data && !board.data.rows.length && <small>没有找到商品</small>}
        </aside>
        {!id ? (
          <Loading>请在左侧选择商品</Loading>
        ) : !p ? (
          <Loading>正在读取</Loading>
        ) : items.length ? (
          <div className="sr-refgrid sr-scroll">
            {items.map(({ art, label }, i) => (
              <button
                key={i}
                disabled={ui.busy}
                onClick={() =>
                  void ui.act(async () => {
                    const key =
                      art.media && !art.mark && !Object.keys(art.edits).length
                        ? art.media
                        : (await api.reference(p, art)).key
                    choose({ source: { key, name: p.row.sku + ' · ' + label } })
                  })
                }
              >
                <Thumb value={art} plan={ui.plan.id} unit={id} />
                <small>
                  {i < Object.keys(p.edition.images).length ? '方案' : '通过稿'} · {label}
                </small>
              </button>
            ))}
          </div>
        ) : (
          <Empty title="还没有可用稿件" desc="换一款商品，或上传自己的参考图。" />
        )}
      </div>
    </Modal>
  )
}
type Props = { ui: Ui; current?: Product; value?: Reference; set: (r?: Reference) => void; box?: Box }
export function ReferenceCard({ ui, current, value, set, box }: Props) {
  const el = useRef<HTMLInputElement>(null)
  const [selecting, pick] = useState(false)
  const [lib, browse] = useState(false)
  const load = (f?: File) => {
    if (f) void ui.act(async () => set({ source: await sourceOf(f) }))
  }
  return (
    <div
      className="sr-reference"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        load(e.dataTransfer.files[0])
      }}
    >
      <input
        type="file"
        hidden
        aria-label="上传自有参考图"
        ref={el}
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          load(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <div className="sr-split">
        <b>风格参考</b>
        <button className="la-link" onClick={() => browse(true)}>
          <History size={14} />
          历史好稿
        </button>
      </div>
      {value ? (
        <div className="sr-refset">
          <Picture media={value.source.key} />
          <span>
            <b title={value.source.name}>{value.source.name}</b>
            <button className="la-link" onClick={() => pick(true)}>
              <Crop size={13} />
              {value.box ? '调整构图' : '标出商品'}
            </button>
          </span>
          <Icon label="移除风格参考" click={() => set()}>
            <X size={15} />
          </Icon>
        </div>
      ) : (
        <button className="sr-refdrop" onClick={() => el.current?.click()}>
          <ImagePlus size={16} />
          拖放或选择自有参考图
        </button>
      )}
      {selecting && value && (
        <RegionPick
          media={value.source.key}
          value={value.box || box}
          close={() => pick(false)}
          save={(b) => {
            set({ ...value, box: b })
            pick(false)
          }}
        />
      )}
      {lib && (
        <Library
          ui={ui}
          current={current}
          close={() => {
            browse(false)
            ui.fail('')
          }}
          choose={(r) => {
            browse(false)
            set(r)
          }}
        />
      )}
    </div>
  )
}
