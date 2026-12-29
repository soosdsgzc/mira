// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from './api'
import { defaults, appendRows, type Entry } from './batch'
import { loadRows } from './batchDraft'
import {
  composeLocal,
  cleanBrief,
  example,
  localCopy,
  localKey,
  readCopy,
  sheet,
  showCopy,
} from './copywriting'
import {
  copyApi,
  packRow,
  sourceOf,
  type CopyTask,
  type DeskWindow,
  type StoredDraft,
} from './desk'
import ListingEditor from './ListingEditor'
import {
  changeRole,
  detachChangedCopy,
  effective,
  editShots,
  stepShots,
  joinViews,
  move,
  newShot,
  photoCount,
  shotCount,
  splitViews,
  startStory,
} from './story'
import type { Studio } from './studio'

const sample = readCopy(composeLocal(example))
const photo = (filename: string, index = 0): Entry => ({
  filename,
  index,
  file: new File(['sample'], filename, { type: 'image/png' }),
  sku_id: 'SKU' + index,
  price: '',
  product_name: example.name,
  selling_point: example.features,
  facts: example.facts,
})
const main = { ...photo('蓝瓶.png'), listing: sample }
const detail = photo('局部细节.png', 1)
const back = photo('瓶身背面.png', 2)
const quote = { model: 'test-text', estimate: 0.02, available: true }
const revised = { ...sample, title: '香氛 · 银色瓶盖' }
const received: CopyTask = {
  id: 'a'.repeat(32),
  updated: '2026-12-26',
  revision: 2,
  data: { brief: example, listing: revised, model: quote.model, status: 'succeeded', error: '' },
}
const ui = (win: DeskWindow = { view: 'copy' }) => {
  const close = vi.fn()
  render(<ListingEditor win={win} close={close} canvas={vi.fn()} s={{} as Studio} />)
  return close
}
const button = (name: string) => screen.findByRole('button', { name })
const click = async (name: string) => fireEvent.click(await button(name))
const title = () => (screen.getByLabelText('商品标题') as HTMLTextAreaElement).value
beforeEach(() => {
  localStorage.clear()
  vi.spyOn(copyApi, 'quote').mockResolvedValue(quote)
  URL.createObjectURL = () => 'blob:in-memory'
  URL.revokeObjectURL = vi.fn()
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})
describe('多角度商品', () => {
  it('根据文件名匹配并可交换角度，切换主图后保留商品身份', () => {
    const group = joinViews(main, [back, detail])
    expect(photoCount([group])).toBe(3)
    expect(effective(group, 'pack')).toBe(group)
    expect(effective(group, 'detail').file).toBe(detail.file)
    const exchanged = changeRole(group, 'detail', 'back')
    const front = changeRole(exchanged, 'back', 'front')
    expect(front.file).toBe(detail.file)
    expect(front.sku_id).toBe(main.sku_id)
    expect(front.listing).toBe(sample)
    expect(effective(front, 'back').file).toBe(main.file)
    expect(effective(front, 'detail').file).toBe(back.file)
    expect(main.filename).toBe('蓝瓶.png')
  })
  it('保留拆出的照片、商品数据和编号，并限制每组与整批原图数量', () => {
    const group = joinViews(main, [detail, back])
    const [remaining, separate] = splitViews(group, 'detail')
    expect(separate.file).toBe(detail.file)
    expect(separate.sku_id).toBe(detail.sku_id)
    expect(splitViews(remaining)).toHaveLength(2)
    expect(() => joinViews(main, [group])).toThrow(/先拆开/)
    expect(() => joinViews(group, Array(4).fill(detail))).toThrow(/6 张/)
    expect(() => appendRows(Array(10).fill(group), [back])).toThrow(/30 张/)
  })
  it('镜头排序不修改旧草稿，按镜头独立计算输出大小', () => {
    const story = startStory('3:4')
    const first = story[0]
    first.channels.push('1:1')
    const result = move(story, 0, 3)
    expect(story[0]).toBe(first)
    expect(result[3]).toBe(first)
    expect(move(result, -1, 1)).toBe(result)
    expect(shotCount(result)).toBe(5)
    const more = newShot('spec')
    expect(more.method).toBe('local')
    expect(more.caption).toBe('facts')
    expect(more.role).toBe('back')
  })
  it('只在商品资料变化时解除旧文案，保留可撤回的原稿', () => {
    const named = { ...main, sku_id: '2026' }
    expect(detachChangedCopy([main], [named])[0].listing).toEqual(sample)
    for (const change of [
      { facts: '容量 150 ml' },
      { product_name: '新产品' },
      { selling_point: '磨砂外观' },
    ]) {
      expect(detachChangedCopy([main], [{ ...main, ...change }])[0].listing).toBeUndefined()
    }
    expect(main.listing).toEqual(sample)
  })
  it('重开套图草稿后预览复用本机资源引用，无需再次上传', async () => {
    const all = joinViews(main, [detail, back])
    const keys = new Map([main, detail, back].map((r) => [r.file, String(r.index).repeat(64)]))
    const raw = packRow(all, (file) => keys.get(file)!)
    const draft: StoredDraft = {
      name: '夏日',
      rows: [raw],
      recipe: { ...defaults },
      styles: [],
      csv: '',
      suite: '',
      story: startStory(),
      story_active: true,
      ratio: '1:1',
      inherit_ink: true,
      brief: '',
    }
    const get = vi.spyOn(api, 'getBlob').mockResolvedValue(new Blob(['1'], { type: 'image/png' }))
    const call = vi.spyOn(api, 'call').mockRejectedValue(new Error('不应上传'))
    const [loaded] = await loadRows(draft)
    const files = [loaded, ...(loaded.views ?? [])]
    const refs = await Promise.all(files.map((r) => sourceOf(r.file)))
    expect(refs.map((r) => r.key)).toEqual([...keys.values()])
    expect(get).toHaveBeenCalledTimes(3)
    expect(call).not.toHaveBeenCalled()
    expect(packRow(loaded, (file) => refs[files.findIndex((v) => v.file === file)].key)).toEqual(
      raw,
    )
  })
})
describe('本机起草与导出', () => {
  it('整理填入的特点，规格可单独使用，语气和使用场合生效', () => {
    expect(readCopy(showCopy(sample))).toEqual(sample)
    expect(composeLocal({ ...example, platform: '搜索列表' }).title).toContain('50 ml')
    expect(composeLocal({ ...example, tone: '轻松' }).description).not.toBe(sample.description)
    expect(composeLocal({ ...example, features: '' }).points).toContain(example.facts)
    expect(() => cleanBrief({ ...example, features: '', facts: ' ' })).toThrow()
    expect(() => readCopy({ ...showCopy(sample), points: 'a\nb\nc\nd' })).toThrow()
    expect(readCopy({ ...showCopy(sample), keywords: 'abc、abc，def' }).keywords).toEqual([
      'abc',
      'def',
    ])
  })
  it('CSV 固定七列，处理引号、换行、全角公式和不可见前缀', () => {
    const csv = sheet([
      {
        sku: '\t＝2+1',
        listing: { ...sample, title: '\u200b@sum("x")', description: '第一个\n第二个' },
      },
    ])
    expect(csv.startsWith('\uFEFFSKU,商品标题,卖点一,卖点二,卖点三,商品描述,搜索关键词\r\n')).toBe(
      true,
    )
    expect(csv.split('\r\n')).toHaveLength(3)
    expect(csv).toContain('"\u0027＝2+1"')
    expect(csv).toContain('"\u0027\u200b@sum(""x"")"')
    expect(csv).toContain('第一个 第二个')
    expect(() => sheet([])).toThrow()
  })
  it('本机修改可以重开，不会用损坏的本地草稿覆盖商品', async () => {
    localStorage.setItem(localKey, '{oops')
    expect(localCopy()).toBeUndefined()
    ui()
    await button('AI 起草')
    fireEvent.change(screen.getByLabelText('商品标题'), { target: { value: '我的标题' } })
    expect(localCopy()?.text.title).toBe('我的标题')
    cleanup()
    ui()
    await button('AI 起草')
    expect(title()).toBe('我的标题')
  })
  it('本机自动保存失败不会静默丢稿：标题与关闭确认提示未保存，恢复后可正常关闭', async () => {
    const original = Storage.prototype.setItem
    const setItem = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === localKey) throw new DOMException('QuotaExceededError')
        return original.call(this, key, value)
      })
    const close = ui()
    fireEvent.change(screen.getByLabelText('商品标题'), { target: { value: '暂时无法落盘的标题' } })
    expect(screen.getByText(/暂时无法自动保存草稿/)).toBeTruthy()
    expect(screen.getByText('草稿尚未保存到本机')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭商品文案' }))
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByText('离开商品文案？')).toBeTruthy()
    expect(screen.getByText(/本机草稿自动保存失败，离开将丢失改动/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(title()).toBe('暂时无法落盘的标题')
    // 本机存储恢复后，再次编辑写入成功：标题恢复“已保留”，正常关闭不再拦截
    setItem.mockRestore()
    fireEvent.change(screen.getByLabelText('商品标题'), { target: { value: '已恢复保存的标题' } })
    expect(screen.getByText('草稿已保留在本机')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭商品文案' }))
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('文案人工确认', () => {
  it('取消不发请求，确认只传五项文字，回传后对照、采用与撤回分开', async () => {
    const generate = vi.spyOn(copyApi, 'generate').mockResolvedValue(received)
    const save = vi.spyOn(copyApi, 'save')
    vi.spyOn(copyApi, 'result').mockResolvedValue(received)
    const adopt = vi.fn()
    ui({ view: 'copy', product: main, adopt })
    await click('AI 起草')
    expect((await screen.findByText(/不发送图片或文件/)).textContent).toContain(quote.model)
    await click('返回修改')
    expect(generate).not.toHaveBeenCalled()
    await click('AI 起草')
    await click('确认发送一次')
    await screen.findByText('核对 AI 建议')
    expect(generate).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^[0-9a-f]{32}$/),
      example,
      quote,
    )
    expect(screen.getByText(revised.title)).toBeTruthy()
    expect(screen.getByText(sample.title, { selector: '.lc-compare > div' })).toBeTruthy()
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).matches(':disabled')).toBe(true)
    await click('采用建议')
    expect(title()).toBe(revised.title)
    await click('撤回')
    expect(title()).toBe(sample.title)
    expect(adopt).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  it('请求响应丢失后只查询同一个编号，不重新生成', async () => {
    const generate = vi
      .spyOn(copyApi, 'generate')
      .mockRejectedValue(new api.StudioError('OFFLINE', '连接中断'))
    const result = vi
      .spyOn(copyApi, 'result')
      .mockRejectedValueOnce(new Error('暂时断开'))
      .mockResolvedValueOnce(received)
    ui()
    await click('AI 起草')
    await click('确认发送一次')
    await click('查询结果')
    await screen.findByText('核对 AI 建议')
    expect(generate).toHaveBeenCalledTimes(1)
    const id = generate.mock.calls[0][0]
    expect(result.mock.calls).toEqual([[id], [id]])
    await click('保留原稿')
    expect(title()).toBe(sample.title)
  })
  it('保存前执行校验，只有确认后才带回商品，不默认替换商品名', async () => {
    const adopt = vi.fn()
    const review = vi.spyOn(copyApi, 'review').mockResolvedValue({ valid: true })
    const save = vi
      .spyOn(copyApi, 'save')
      .mockResolvedValue({ ...received, data: { brief: example, listing: revised } })
    const close = ui({ view: 'copy', product: main, adopt })
    await button('AI 起草')
    fireEvent.change(screen.getByLabelText('商品标题'), { target: { value: revised.title } })
    await click('应用到套图')
    await screen.findByText('确认商品文案')
    expect(review).toHaveBeenCalledWith(example, revised)
    expect(adopt).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    await click('确认应用')
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
    expect(save).toHaveBeenCalledTimes(1)
    expect(adopt).toHaveBeenCalledExactlyOnceWith(example, revised, false)
    expect(localCopy()).toBeUndefined()
  })
  it('服务不可用时仍可免费起草，不出现发送按钮', async () => {
    vi.mocked(copyApi.quote).mockResolvedValue({ ...quote, available: false })
    const generate = vi.spyOn(copyApi, 'generate')
    ui()
    await click('换成我的商品')
    fireEvent.change(screen.getByLabelText('商品名称'), { target: { value: '圆杯' } })
    fireEvent.change(screen.getByLabelText('商品特点'), { target: { value: '白色手柄' } })
    await click('本机起草')
    await waitFor(() => expect(title()).toContain('圆杯'))
    expect(screen.queryByRole('button', { name: 'AI 起草' })).toBeNull()
    expect(generate).not.toHaveBeenCalled()
  })
})

describe('撤回与重做镜头', () => {
  it('恢复替换前的列表、顺序和选中的镜头，换草稿不串用', () => {
    const old = startStory(),
      replacement = [newShot('spec')]
    const previous = { story: old, selected: old[2].key }
    const current = { story: replacement, selected: replacement[0].key }
    const edits = editShots(undefined, previous, replacement)
    expect(stepShots(edits, previous)).toBeUndefined()
    const undo = stepShots(edits, current)!
    expect(undo.edits.active).toBe(old)
    expect(undo.selected).toBe(old[2].key)
    const redo = stepShots(undo.edits, previous, true)!
    expect(redo.edits.active).toBe(replacement)
    expect(redo.selected).toBe(replacement[0].key)
    expect(editShots(undo.edits, previous, startStory()).after).toHaveLength(0)
  })
  it('合并同一输入框内的连续修改，最多保留 20 次', () => {
    const initial = startStory()
    const selected = initial[0].key
    const next = startStory()
    const first = editShots(undefined, { story: initial, selected }, next, selected + '-name')
    let edits = editShots(first, { story: next, selected }, startStory(), selected + '-name')
    expect(edits.before).toHaveLength(1)
    expect(edits.before[0].story).toBe(initial)
    for (let i = 0; i < 25; i++)
      edits = editShots(edits, { story: edits.active, selected }, startStory())
    expect(edits.before).toHaveLength(20)
  })
})
