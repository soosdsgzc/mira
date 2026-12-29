import { useState } from 'react'
import { blank, defaultBoard, type Edition, type Board } from './recipe'
import {
  type Ratio,
  type Item,
  type Align,
  duplicate,
  fitCopy,
  expand,
  alignItems,
  price,
  item,
  uid,
  suggestTone,
} from './layout'
import { light, type Picture, type useDocument, type Doc } from './document'
import type { Channel } from './api'

export type Side = 'a' | 'b'
export function ratios(d: Doc) {
  return d.ratios ?? { a: d.ratio, b: d.ratio }
}
type Input = {
  state: ReturnType<typeof useDocument>
  a?: Picture
  b?: Picture
  selected?: Picture
  channels: Channel[]
  inspect: (i: number) => void
  toast: (msg: string) => void
}
export function useDesign({ state, a, b, selected, channels, inspect, toast }: Input) {
  const { edit, doc, writer } = state
  const side: Side = b && doc.selected === 'b' ? 'b' : 'a'
  const id = selected?.id || ''
  const ratio = ratios(doc)[side]
  const channel = channels.find((c) => c.key === ratio) ?? channels[0]
  const edition = doc.editions[id] || blank
  const board = edition.boards[ratio] ?? defaultBoard
  const tone = board.tone ?? edition.tone
  const lightSettings = board.light ?? (board.light === null ? light : doc)
  const lighting = board.light !== undefined ? !!board.light : doc.previewLight
  function adjustLight(patch: Partial<typeof light> & { previewLight?: boolean }, tag = '') {
    const { angle, power, soft } = { ...lightSettings, ...patch }
    arrange({ light: patch.previewLight === false ? null : { angle, power, soft } }, tag)
  }
  const [sel, set] = useState({ id: '', ratio: '', ids: [] as string[], before: [] as Item[] })
  const [focus, point] = useState('')
  const [hold, compare] = useState(false)
  const [marquee, box] = useState(false)
  const ids = sel.id === id && sel.ratio === ratio ? expand(board.items, sel.ids) : []
  const chosen = board.items.filter((l) => ids.includes(l.id))
  const current = chosen.find((l) => l.id === focus) ?? chosen[0]
  const draft = doc.draft ?? { id, side, ratio, local: false, prompt: '' }
  const matches = draft.id === id && draft.ratio === ratio && draft.side === side
  const preview =
    doc.preview?.id === id && doc.preview.ratio === ratio && doc.preview.side === side
      ? doc.preview
      : undefined
  function change(fields: Partial<Edition>, tag = '', pid = id) {
    if (!pid) return
    const all = writer.current.editions
    const e = all[pid] ?? blank
    edit({ editions: { ...all, [pid]: { ...e, ...fields } } }, tag)
  }
  function arrange(fields: Partial<Board>, tag = '', pid = id, r: Ratio = ratio) {
    const ed = writer.current.editions[pid] ?? blank
    const patched = { ...(ed.boards[r] ?? defaultBoard), ...fields }
    if (patched.items.some((l) => l.x < -2 || l.y < -2 || l.x > 2 || l.y > 2)) {
      toast('图层已超出可编辑范围')
      return
    }
    if (patched.items.length > 120) {
      toast('一张画板最多 120 个图层')
      return
    }
    change({ boards: { ...ed.boards, [r]: patched } }, tag, pid)
  }
  function select(keys: string[], target: Side = side, keep = false) {
    const pic = target === 'a' ? a : b
    if (!pic) return
    const r = ratios(doc)[target]
    const items = doc.editions[pic.id]?.boards[r]?.items ?? []
    const next = expand(items, keys)
    if (doc.selected !== target || doc.ratio !== r)
      edit({ selected: target, ratio: r, ratios: ratios(doc) }, 'silent')
    set({
      id: pic.id,
      ratio: r,
      ids: next,
      before: keep && sel.id === pic.id && ids.length ? sel.before : items,
    })
    point(keys.at(-1) ?? '')
    if (next.length && window.innerWidth > 900) inspect(1)
  }
  function finish(cancel = false) {
    if (cancel && ids.length) arrange({ items: sel.before })
    set({ ...sel, ids: [] })
    box(false)
  }
  function replace(updates: Item[], tag = '') {
    const latest = writer.current.editions[id]?.boards[ratio]?.items ?? []
    arrange({ items: latest.map((l) => updates.find((t) => t.id === l.id) ?? l) }, tag)
  }
  function add(layers: Item[], base = board.items) {
    if (!id || layers.length + base.length > 120) {
      toast('请先选图，每张画板最多 120 个图层')
      return
    }
    arrange({ items: [...base, ...layers] })
    set({ id, ratio, ids: layers.map((l) => l.id), before: board.items })
    point(layers.at(-1)!.id)
    inspect(1)
  }
  function create(kind: 'title' | 'price' | 'tag' | 'text') {
    const k = uid(),
      color = board.veil === 'blue' ? '#ffffff' : '#191713'
    if (kind === 'price')
      add(fitCopy(price(k, 0.11, 0.6, color), 1, channel.width / channel.height, board))
    else {
      const str = kind === 'title' ? '主标题' : kind === 'tag' ? '新品' : '产品卖点'
      add([
        item(
          k,
          str,
          str,
          0.1,
          kind === 'title' ? 0.18 : kind === 'tag' ? 0.78 : 0.4,
          kind === 'tag' ? 0.2 : 0.5,
          kind === 'title' ? 0.092 : 0.05,
          { font: kind === 'title' ? '宋体' : '苹方', color },
        ),
      ])
    }
  }
  function group(ungroup = false) {
    if (!ungroup && chosen.length < 2) {
      toast('按住 Shift 多选，或使用框选工具')
      return
    }
    const k = ungroup ? '' : uid()
    replace(chosen.map((l) => ({ ...l, group: k })))
  }
  function align(how: Align) {
    replace(alignItems(chosen, how))
  }
  function clone(to: Side = side, targetRatio: Ratio = ratios(doc)[to]) {
    const dest = to === 'a' ? a : b
    if (!dest || !chosen.length) return
    const same = dest.id === id && targetRatio === ratio
    const original = writer.current.editions[dest.id]?.boards[targetRatio] ?? defaultBoard
    if (original.items.length + chosen.length > 120) {
      toast('目标画板图层已满')
      return
    }
    const copies = duplicate(chosen, same ? 0.025 : 0, same ? 0.025 : 0)
    if (same) {
      add(copies)
      return
    }
    const destination = channels.find((c) => c.key === targetRatio) ?? channel
    const fitted = fitCopy(
      copies,
      channel.width / channel.height,
      destination.width / destination.height,
      original,
    )
    arrange({ items: [...original.items, ...fitted] }, '', dest.id, targetRatio)
    edit({ selected: to, ratio: targetRatio, ratios: { ...ratios(doc), [to]: targetRatio } }, 'silent')
    set({ id: dest.id, ratio: targetRatio, ids: copies.map((l) => l.id), before: original.items })
    point(copies.at(-1)!.id)
    toast('已复制为独立图层 · ' + targetRatio)
  }
  function drop() {
    arrange({ items: board.items.filter((l) => !ids.includes(l.id)) })
    finish()
  }
  function setRatio(r: Ratio) {
    finish()
    edit({ ratio: r, ratios: { ...ratios(doc), [side]: r } })
  }
  function updateDraft(prompt: string, local = draft.local, rebind = false) {
    const target = matches || rebind || !draft.prompt ? { id, side, ratio } : draft
    edit({ draft: { ...target, prompt, local }, chat: true }, 'silent')
  }
  function previewTone(suggestion?: string) {
    const prompt = suggestion ?? draft.prompt
    if ((!suggestion && !matches) || !prompt.trim() || doc.preview) return false
    const tone = suggestTone(prompt, board.tone ?? edition.tone, suggestion ? false : draft.local)
    if (!tone) return false
    if (tone.local && !edition.strokes.some((s) => s.tool === 'paint')) {
      toast('请先在局部重绘中涂抹选区')
      return true
    }
    edit({ preview: { id, side, ratio, tone, prompt } }, 'silent')
    inspect(2)
    return true
  }
  function apply() {
    if (!preview) return
    const { tone, prompt } = preview
    const entry = {
      prompt,
      local: tone.local,
      tone,
      ratio,
      reply: (tone.local ? '选区' : '背景') + '高光 ' + tone.high + '% · 本机调整',
    }
    edit({
      preview: undefined,
      draft: matches && draft.prompt === prompt && draft.local === tone.local ? undefined : doc.draft,
      editions: {
        ...doc.editions,
        [id]: {
          ...edition,
          boards: { ...edition.boards, [ratio]: { ...board, tone } },
          log: [...edition.log, entry],
        },
      },
    })
    compare(false)
  }
  return {
    id,
    side,
    ratio,
    tone,
    lightSettings,
    lighting,
    adjustLight,
    channel,
    edition,
    board,
    chosen,
    current,
    ids,
    select,
    finish,
    change,
    arrange,
    replace,
    add,
    create,
    group,
    align,
    clone,
    drop,
    point,
    marquee,
    box,
    setRatio,
    draft,
    matches,
    updateDraft,
    previewTone,
    preview,
    apply,
    hold,
    compare,
  }
}
