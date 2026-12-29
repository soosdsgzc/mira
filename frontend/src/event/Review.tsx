import { useState, useRef, useLayoutEffect } from 'react'
import { Check, Download, FileImage, PackageCheck, Images, MessageSquare, ChevronRight } from 'lucide-react'
import { events, slots, cash, phases, formats, sizes, label, type Art, type State, type Pack } from './api'
import { Pic, Poster, Modal, type Run } from './Parts'
import { paint, issues, output } from './render'
import { localTime, stage } from '../desk'
import { download } from '../api'
export type Control = { s: State; art: Art; run: Run; set: (state: State) => void; close: () => void }
const todo = (s: State, k: string) => !s.approved[k]
export function Grid({
  s,
  art,
  filter,
  choose,
  jump,
  review,
  price,
  y,
}: {
  s: State
  art: Art
  filter: string
  choose: (f: string) => void
  jump: (k: string) => void
  review: (ks: string[]) => void
  price: () => void
  y: React.RefObject<number>
}) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    ref.current!.scrollTop = y.current
  }, [filter, y])
  const d = s.design,
    all = slots(d),
    pending = all.filter((k) => todo(s, k))
  const tabs: [string, string, string[]][] = [
    ['all', '全部', all],
    ['0', '预热', all.filter((k) => k[0] === '0')],
    ['1', '开售', all.filter((k) => k[0] === '1')],
    ['todo', '待复审', pending],
    ['diff', s.last ? '有改动' : '首次交付', s.changed],
  ]
  const view = tabs.find((v) => v[0] === filter)![2],
    rest = view.filter((k) => todo(s, k))
  return (
    <section ref={ref} id="contact" onScroll={(e) => (y.current = e.currentTarget.scrollTop)}>
      <div className="contactHead">
        <div className="gridHead">
          <div>
            <h2>{d.name}</h2>
            <p>
              已通过 {all.length - pending.length} / {all.length} 张　
              {s.last ? '沿用 ' + (all.length - s.changed.length) + ' 张' : '首次交付前请核对每张图'}
            </p>
          </div>
          <div className="gridMenu">
            {tabs.map(([v, n, keys]) => (
              <button
                className="filterBtn"
                key={v}
                aria-pressed={filter === v}
                onClick={() => {
                  y.current = 0
                  ref.current!.scrollTop = 0
                  choose(v)
                }}
              >
                {n} <span>{keys.length}</span>
              </button>
            ))}
          </div>
          <div className="line">
            <button className="quiet" onClick={price}>
              调整组合价
            </button>
            <button className="button primary" disabled={!rest.length} onClick={() => review(rest)}>
              复审 {rest.length} 张
            </button>
          </div>
        </div>
      </div>
      <div className="gridBody">
        {!view.length && (
          <div className="noChanges">
            <Check />
            <h3>{filter === 'todo' ? '全部画面已通过' : '没有新增变化'}</h3>
            <p>已交付的文件可在交付记录中找回。</p>
          </div>
        )}
        {phases.map((phase, p) => {
          const inPhase = view.filter((k) => +k[0] === p)
          if (!inPhase.length) return null
          const g = d.phases[p]
          return (
            <div key={p}>
              <div className="boardtitle">
                <h3>{phase}</h3>
                <small>
                  {g.show ? '组合价 ¥' + (cash(g.price) || '待填') : '组合不标价'}　{g.starts || '日期待填'}
                </small>
                <i className="rule" />
                <small>{inPhase.length} 张</small>
              </div>
              {['组合海报', ...d.products.map((m) => m.name)].map((n, i) => {
                const ks = inPhase.filter((k) => +k[1] === i)
                return ks.length ? (
                  <div key={i} className="gridRow">
                    <div className="rowlabel">
                      <h4>{n}</h4>
                      <small>{i ? d.products[i - 1].sku : d.products.length + ' 款组合'}</small>
                    </div>
                    <div className="frames">
                      {ks.map((k) => (
                        <button
                          className="frame"
                          key={k}
                          aria-label={'打开' + label(d, k)}
                          onClick={() => jump(k)}
                        >
                          <div className="previewImage">
                            <Poster d={d} k={k} art={art} />
                            {s.notes[k] && !s.notes[k].resolved ? (
                              <span className="changeBadge">待处理</span>
                            ) : todo(s, k) ? (
                              <span className="changeBadge">{s.last ? '待复审' : '待审'}</span>
                            ) : (
                              <span className="changeBadge ok">已通过</span>
                            )}
                          </div>
                          <div className="between">
                            <b>{formats[+k[2]]}</b>
                            <small>{sizes[+k[2]].join(' × ')}</small>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null
              })}
            </div>
          )
        })}
      </div>
    </section>
  )
}
export function CheckPages({
  s,
  set,
  art,
  run,
  close,
  keys,
  edit,
}: Control & { keys: string[]; edit: (k: string) => void }) {
  const [k, select] = useState(keys[0]),
    [verified, tick] = useState(false)
  const d = s.design
  const flags = keys.map((id) => {
    const cv = document.createElement('canvas')
    return issues(d, id, paint(cv, d, id, art, 250))
  })
  const blocked =
    flags.some((f) => f.includes('图层超出边缘')) ||
    keys.some((id) => s.notes[id] && !s.notes[id].resolved) ||
    s.expired ||
    !!s.warnings.length
  async function approve() {
    const files: Record<string, string> = {}
    const cv = document.createElement('canvas')
    for (const id of keys) {
      const boxes = paint(cv, d, id, art)
      if (issues(d, id, boxes).includes('图层超出边缘')) throw Error('请先修正越界图层')
      const blob = await output(cv)
      files[id] = (await stage(new File([blob], '活动-' + id + '.jpg', { type: 'image/jpeg' }))).key
    }
    set(await events.review(s, files))
    close()
  }
  return (
    <Modal
      heading={'复审 ' + keys.length + ' 张海报'}
      hint="按最终尺寸检查图层。切换缩略图核对价格、遮挡和包装文字，存在未处理批注时请先返工。"
      close={close}
      kind="layoutReview"
      footer={
        <>
          <button className="button" onClick={() => edit(k)}>
            调整本张
          </button>
          <button
            className="button primary"
            disabled={blocked || !verified}
            onClick={() => run(approve, '正在保存 ' + keys.length + ' 张复审稿')}
          >
            确认通过 {keys.length} 张
          </button>
        </>
      }
    >
      <div className="reviewSplit">
        <div>
          <div className="pair">
            {s.last?.files[k] && (
              <div>
                <div className="tileImg">
                  <Pic hash={s.last.files[k]} />
                </div>
                <p>上次交付 {s.last.prices[k] ? '¥' + cash(s.last.prices[k]) : ''}</p>
              </div>
            )}
            <div>
              <div className="tileImg">
                <Poster k={k} d={d} art={art} size={1920} />
              </div>
              <p>{label(d, k)}</p>
            </div>
          </div>
          {s.notes[k] && !s.notes[k].resolved && <p className="msg">{s.notes[k].text}</p>}
        </div>
        <div className="reviewList">
          {keys.map((id, i) => (
            <button className="itemRow" key={id} aria-pressed={k === id} onClick={() => select(id)}>
              <Poster k={id} d={d} art={art} size={110} />
              <span>
                {label(d, id)}
                <small>
                  {s.notes[id] && !s.notes[id].resolved ? '批注待处理' : flags[i].join(' · ') || '未发现越界'}
                </small>
              </span>
            </button>
          ))}
        </div>
      </div>
      {blocked ? (
        <p className="msg">
          {s.expired ? '活动已结束，请更新日期' : s.warnings.join(' ') || '请先修正越界或处理未解决的批注'}
        </p>
      ) : (
        <label className="confirm">
          <input type="checkbox" checked={verified} onChange={(e) => tick(e.target.checked)} />{' '}
          已逐张核对主体、价格、日期和赠品，包含图片中无法直接修改的文字。
        </label>
      )}
    </Modal>
  )
}
export function Annotate({ s, set, art, run, close, k }: Control & { k: string }) {
  const old = s.notes[k]
  const [text, write] = useState(old?.text || ''),
    [dot, mark] = useState({ x: old?.x ?? 0.5, y: old?.y ?? 0.5 })
  function send(resolved: boolean) {
    run(async () => {
      set(await events.review(s, {}, { [k]: { ...dot, text, resolved } }))
      close()
    })
  }
  return (
    <Modal
      heading="画面批注"
      hint="点图标记需修改的位置。保存批注后，这张图需要重新通过复审。"
      close={close}
      footer={
        <>
          {old && !old.resolved && (
            <button className="button" onClick={() => send(true)}>
              标记已处理
            </button>
          )}
          <button className="button primary" disabled={!text.trim()} onClick={() => send(false)}>
            保存批注
          </button>
        </>
      }
    >
      <button
        className="annotate"
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect()
          mark({ x: (e.clientX - b.x) / b.width, y: (e.clientY - b.y) / b.height })
        }}
      >
        <Poster d={s.design} art={art} k={k} size={900} />
        <MessageSquare style={{ left: dot.x * 100 + '%', top: dot.y * 100 + '%' }} />
      </button>
      <input
        className="field"
        value={text}
        maxLength={280}
        onChange={(e) => write(e.target.value)}
        placeholder="写下调整意见"
      />
    </Modal>
  )
}
export function Ship({
  s,
  set,
  art,
  run,
  close,
  k,
  history,
  grid,
}: Control & { k: string; history: Pack[]; grid: () => void }) {
  const count = slots(s.design).length,
    n = s.changed.length,
    missing = count - Object.keys(s.approved).length
  const [mode, choose] = useState(s.last && (n || s.removed.length) ? 'delta' : 'full')
  const enabled =
    !s.expired &&
    (mode === 'one' ? !!s.approved[k] : !missing && (mode === 'full' || (s.last && (n || s.removed.length))))
  async function save() {
    if (mode === 'one') {
      const cv = document.createElement('canvas')
      paint(cv, s.design, k, art)
      await download(await output(cv, 'image/png'), '活动-' + k + '-V' + s.revision + '.png')
    } else {
      const updated = await events.pack(s, mode)
      set(updated)
      await events.fetchPack(updated.id, updated.last!)
    }
    close()
  }
  return (
    <Modal
      heading="交付活动海报"
      hint={
        s.last
          ? '与上次交付 V' + s.last.version + ' 对比，保留未变化的文件'
          : '首次请先生成完整包。文件仅在本机保存。'
      }
      close={close}
      kind="exports"
      footer={
        <>
          <button className="button" onClick={grid}>
            查看复审
          </button>
          <button className="button primary" disabled={!enabled} onClick={() => run(save, '核对交付文件')}>
            <Download />
            {mode === 'one' ? '下载 PNG' : '确认打包并下载'}
          </button>
        </>
      }
    >
      {(
        [
          ['full', '完整包 · ' + count + ' 张', '两个档期按组合、单品分目录，附清单', Images],
          [
            'delta',
            '仅交变化 · ' + n + ' 张',
            s.last
              ? '沿用 ' + (count - n) + ' 张，需核对移除 ' + s.removed.length + ' 张'
              : '交付完整包后可用',
            PackageCheck,
          ],
          ['one', '当前海报 · PNG', label(s.design, k), FileImage],
        ] as const
      ).map(([v, h, t, Icon]) => (
        <button
          className="modeItem"
          key={v}
          onClick={() => choose(v)}
          aria-pressed={mode === v}
          disabled={v === 'delta' && (!s.last || (!n && !s.removed.length))}
        >
          <Icon />
          <span>
            <b>{h}</b>
            <small>{t}</small>
          </span>
          {mode === v && <Check />}
        </button>
      ))}
      {s.expired ? (
        <p className="msg">活动已结束，请重新核对日期和价格。</p>
      ) : (
        missing > 0 && <p className="msg">还有 {missing} 张未通过，请先复审。</p>
      )}
      <p className="exportNote">生成包后即建立本机交付记录。下载中断可从下方找回，不会重复计入改动。</p>
      {history.length > 0 && <h3>历史交付</h3>}
      {history.map((p) => (
        <button
          key={p.id}
          className="history"
          onClick={() =>
            run(async () => {
              await events.fetchPack(s.id, p)
            }, '读取历史交付')
          }
        >
          <span>
            {p.mode === 'full' ? '完整包' : '补发包'} · V{p.version}　{localTime(p.time)}
          </span>
          <ChevronRight />
        </button>
      ))}
    </Modal>
  )
}
