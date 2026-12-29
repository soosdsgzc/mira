// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Home } from './Home'
import { StudioError } from './api'
import { defaults } from './batch'
import { DraftWriter, type Change } from './batchDraft'
import {
  cardApi,
  draftApi,
  productBrief,
  stage,
  toolApi,
  withName,
  type Card,
  type Profile,
  type Seed,
} from './desk'
import ProductCard from './ProductCard'
import type { Studio } from './studio'
import { defaultsFor, ratioForOutput } from './ToolSettings'

const key = 'c'.repeat(64)
const file = new File(['test'], '原图.png', { type: 'image/png' })
const photo = { key, width: 500, height: 600, size: 1024, mime: 'image/png' as const }
const item = {
  sku_id: 'A1',
  index: 0,
  file,
  filename: file.name,
  price: '12',
  selling_point: '',
  product_name: '原图',
}
const source = { key, name: file.name }
const change: Change = {
  rows: [item],
  csv: '商品.csv',
  recipe: { ...defaults, seed: 0 },
  brief: '冰面',
  ratio: '3:4',
  styles: [],
  inherit_ink: true,
  suite: 'basic_suite',
  name: '初稿',
}
const profile: Profile = {
  name: '商品',
  category: '香氛',
  color: '银色',
  material: '金属质感',
  features: '圆角',
  audience: '年轻人',
  platform: '小红书',
  style: '简洁',
  scene: '冰面',
  facts: '用户核对',
}
function fakeStudio() {
  return {
    service: { model: { mode: 'mock' }, channels: [] },
    home: 'start',
    page: 'home',
    projects: [],
    showHome: vi.fn(),
    toastFor: vi.fn(),
    showWork: vi.fn(),
    openBatch: vi.fn(),
    act: (fn: () => Promise<void>) => fn(),
  } as unknown as Studio
}
beforeEach(() => {
  vi.spyOn(draftApi, 'list').mockResolvedValue([])
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }))
  URL.createObjectURL = () => 'blob:mock'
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
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
function setup() {
  const status = vi.fn(),
    saved = vi.fn()
  const writer = new DraftWriter(status, saved)
  const save = vi.spyOn(draftApi, 'save').mockImplementation(async (id, revision, data) => ({
    id,
    revision: revision + 1,
    data,
    updated: 'now',
  }))
  const upload = vi.spyOn(draftApi, 'source').mockResolvedValue(source)
  return { status, saved, writer, save, upload }
}
describe('本机草稿写入', () => {
  it('图片只存一次，反复编辑同一版本只写最后值，保留空值与零值', async () => {
    const { writer, save, upload } = setup()
    writer.queue(change)
    writer.queue({ ...change, name: '修改' })
    const id = await writer.flush()
    expect(id?.revision).toBe(1)
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0][2]).toMatchObject({
      name: '修改',
      recipe: { seed: 0 },
      rows: [{ ...source, price: '12', selling_point: '' }],
    })
    writer.queue({ ...change, name: '修改' })
    await writer.flush()
    expect(save).toHaveBeenCalledOnce()
    writer.queue({ ...change, name: '再次修改' })
    await writer.flush()
    expect(save.mock.calls.at(-1)?.slice(0, 2)).toEqual([id?.id, 1])
    expect(upload).toHaveBeenCalledOnce()
  })
  it('慢速保存中的多次修改串行合并，提交绑定最新修订号', async () => {
    const { writer, save } = setup()
    let release!: () => void
    const gate = new Promise<void>((ok) => {
      release = ok
    })
    save.mockImplementationOnce(async (id, revision, data) => {
      await gate
      return { id, revision: revision + 1, data, updated: 'now' }
    })
    writer.queue(change)
    const first = writer.flush()
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    writer.queue({ ...change, name: '过渡' })
    writer.queue({ ...change, name: '终稿' })
    const second = writer.forSubmit()
    release()
    await first
    expect((await second).revision).toEqual(2)
    expect(save.mock.calls.map((x) => [x[1], x[2].name])).toEqual([
      [0, '初稿'],
      [1, '终稿'],
    ])
    writer.queue({ ...change, name: '提交中' })
    writer.reset()
    expect(writer.current).toBeUndefined()
    expect(writer.dirty).toBe(false)
  })
  it('冲突阻止提交，不覆盖另一窗口，允许保存为新副本', async () => {
    const { writer, save, status } = setup()
    writer.queue(change)
    const a = await writer.flush()
    save.mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '需要副本'))
    writer.queue({ ...change, name: '老窗口' })
    await expect(writer.flush()).rejects.toThrow('需要副本')
    expect(status).toHaveBeenLastCalledWith('conflict', '需要副本')
    await expect(writer.forSubmit()).rejects.toThrow('冲突')
    const b = await writer.copy()
    expect(a?.id).not.toBe(b?.id)
    expect(b?.revision).toBe(1)
    expect(save.mock.calls.at(-1)?.[2].name).toBe('老窗口')
  })
  it('保存失败时保留最新编辑，重新提交前补写', async () => {
    const { writer, save } = setup()
    writer.queue(change)
    save.mockRejectedValueOnce(Error('离线'))
    await expect(writer.flush()).rejects.toThrow('离线')
    expect(writer.dirty).toBe(true)
    writer.queue({ ...change, rows: [{ ...item, price: '29' }] })
    await writer.flush()
    expect(save.mock.calls.at(-1)?.[2].rows[0].price).toBe('29')
    expect(writer.dirty).toBe(false)
  })
  it('重新打开草稿只复用原图键，不重写未改内容', async () => {
    const { writer, upload, save } = setup()
    writer.queue(change)
    await writer.flush()
    const saved = await save.mock.results[0].value
    writer.adopt(saved, [item])
    writer.queue(change)
    await writer.flush()
    expect(save).toHaveBeenCalledOnce()
    expect(upload).toHaveBeenCalledOnce()
    writer.queue({ ...change, rows: [] })
    await writer.flush()
    expect(save.mock.calls.at(-1)?.[2].rows).toHaveLength(0)
  })
})

describe('本机工具与工作流', () => {
  it('图片上传按文件复用，失败可重试', async () => {
    const input = new File(['abc'], '一.png', { type: 'image/png' })
    const send = vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(Response.json(photo))
    vi.stubGlobal('fetch', send)
    await expect(stage(input)).rejects.toThrow()
    const result = await Promise.all([stage(input), stage(input)])
    expect(result[0].key).toBe(key)
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('桌面端二进制恢复正确的图片格式', () => {
    expect(withName(new Blob(['a']), '规格.JPEG').type).toBe('image/jpeg')
    expect(withName(new Blob(['a']), '1.webp').type).toBe('image/webp')
  })
  it('从首页进入套图会同时带入素材、说明和已选画幅', async () => {
    const s = fakeStudio()
    render(<Home s={s} />)
    fireEvent.change(screen.getByLabelText('场景描述'), { target: { value: '保留文字' } })
    fireEvent.change(screen.getByLabelText('画布比例'), { target: { value: '3:4' } })
    await act(async () =>
      fireEvent.change(screen.getByLabelText('选择商品图'), { target: { files: [file] } }),
    )
    fireEvent.click(screen.getByRole('button', { name: '商品套图' }))
    expect(s.openBatch).toHaveBeenCalledWith(
      'suite',
      expect.objectContaining({ files: [file], prompt: '保留文字', ratio: '3:4' }),
    )
    fireEvent.click(screen.getByRole('button', { name: '图片工具箱' }))
    expect(s.showWork).toHaveBeenCalledWith(
      expect.objectContaining({ seed: expect.objectContaining({ files: [file] }) }),
    )
  })
  it.each(['analysis', 'tools'])('快捷链接 %s 沿用首页入口，重渲染不重复打开', async (view) => {
    const url = location.href
    try {
      history.replaceState({}, '', '/?home=' + view)
      const s = fakeStudio()
      const page = render(<Home s={s} />)
      expect(s.showWork).toHaveBeenCalledWith(expect.objectContaining({ view }))
      const win = vi.mocked(s.showWork).mock.calls[0][0]!
      if (view === 'analysis') {
        expect(win.apply).toBeTypeOf('function')
        await act(async () => {
          await win.apply!(profile, file)
        })
        expect((screen.getByLabelText('场景描述') as HTMLTextAreaElement).value).toContain(
          profile.scene,
        )
        fireEvent.click(screen.getByRole('button', { name: '商品套图' }))
        expect(s.openBatch).toHaveBeenCalledWith(
          'suite',
          expect.objectContaining({ files: [file], profile }),
        )
      }
      page.rerender(<Home s={{ ...s }} />)
      expect(s.showWork).toHaveBeenCalledTimes(1)
    } finally {
      history.replaceState({}, '', url)
    }
  })
  it('有效的多图粘贴直接进批量，保持顺序', async () => {
    const s = fakeStudio()
    render(<Home s={s} />)
    const another = new File(['x'], '蓝.png', { type: 'image/png' })
    fireEvent.paste(screen.getByLabelText('场景描述'), {
      clipboardData: { files: [file, another] },
    })
    expect(s.openBatch).toHaveBeenCalledWith(
      'styles',
      expect.objectContaining({ files: [file, another] }),
    )
  })
  it('免费改尺寸直接请求本机预览，不调用生成或创建任务', async () => {
    const plan = { ...defaultsFor('size', '3:4'), sources: [source] }
    expect(plan.sizes).toEqual([{ width: 1080, height: 1440 }])
    const send = vi.fn().mockResolvedValue(Response.json({ files: [], index: 0, preview: 'QQ==' }))
    vi.stubGlobal('fetch', send)
    await toolApi.preview(plan, 0)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toBe('/api/v1/studio-batch/toolbox/preview')
    expect(defaultsFor('rename')).toMatchObject({ format: 'keep', sizes: [] })
    expect(defaultsFor('mark').logo).toBeNull()
  })
  it('从处理记录或多规格结果继续时以选中成图为准，非预设画幅保留原选项', () => {
    const sizes = [
      [800, 800, '1:1'],
      [1080, 1440, '3:4'],
      [1920, 1080, '16:9'],
      [720, 1280, '9:16'],
    ] as const
    for (const [width, height, expected] of sizes) {
      expect(ratioForOutput({ width, height }, '3:4')).toBe(expected)
      expect(ratioForOutput({ width, height })).toBe(expected)
    }
    expect(ratioForOutput({ width: 1000, height: 600 }, '9:16')).toBe('9:16')
  })
  it('连续应用同份资料不会叠加已有文字', () => {
    const first = productBrief('保持瓶盖', profile)
    expect(first.startsWith('保持瓶盖')).toBe(true)
    expect(first).toContain('用户核对')
    expect(productBrief(first, profile)).toBe(first)
  })
})

describe('识别前的人工确认与资料确认', () => {
  const quote = { available: true, estimate: 0.0244, model: '本地单测' }
  const values: Card = {
    quote,
    profile: null,
    revision: 0,
    analysis: null,
    media: photo,
    observed: {
      palette: ['#ffffff'],
      frame: [0, 0, 1, 1],
      method: 'whole',
      scene: '白色',
      style: '极简',
      tone: '明亮',
    },
  }
  const seed: Seed = { files: [file], prompt: '原说明', ratio: '3:4' }
  function open(input: Card) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(photo)))
    vi.spyOn(cardApi, 'get').mockResolvedValue(input)
    const save = vi.spyOn(cardApi, 'save').mockImplementation(async (_, revision, data) => ({
      id: key,
      revision: revision + 1,
      data,
      updated: 'now',
    }))
    const analyze = vi.spyOn(cardApi, 'analyze').mockImplementation(async (_, id) => ({
      id,
      revision: 2,
      updated: 'now',
      data: {
        status: 'succeeded',
        key,
        model: quote.model,
        error: '',
        profile: {
          name: '云端建议',
          category: '容器',
          color: '蓝',
          material: '透明',
          features: '新亮点',
          audience: '青年',
          platform: '电视',
          scene: '新场景',
          style: '透明',
        },
      },
    }))
    const s = fakeStudio(),
      canvas = vi.fn(),
      close = vi.fn()
    render(<ProductCard s={s} win={{ view: 'analysis', seed }} canvas={canvas} close={close} />)
    return { s, canvas, save, analyze, close }
  }
  it('打开资料、取消与采用建议均不触发自动保存，手动信息不被覆盖', async () => {
    const { save, analyze } = open(values)
    const button = await screen.findByRole('button', { name: /^AI 识别/ })
    fireEvent.click(button)
    expect(analyze).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    expect(analyze).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('已核实信息'), { target: { value: '手动事实' } })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('button', { name: '确认付费识别' }))
    const accept = await screen.findByRole('button', { name: '采用建议' })
    expect(analyze).toHaveBeenCalledOnce()
    expect(analyze).toHaveBeenCalledWith(key, expect.stringMatching(/^[a-f0-9]{32}$/), quote)
    fireEvent.click(accept)
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('云端建议')
    expect((screen.getByLabelText('已核实信息') as HTMLInputElement).value).toBe('手动事实')
    fireEvent.change(screen.getByLabelText('已核实信息'), { target: { value: '更新事实' } })
    fireEvent.click(screen.getByRole('button', { name: '撤回建议' }))
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('原图')
    expect((screen.getByLabelText('已核实信息') as HTMLInputElement).value).toBe('更新事实')
    expect(save).not.toHaveBeenCalled()
  })
  it('资料未保存时关闭、重新读取与换图的确认标题各自准确，取消保留编辑', async () => {
    const { close } = open(values)
    const name = (await screen.findByLabelText('商品名称')) as HTMLInputElement
    fireEvent.change(name, { target: { value: '手改名称' } })
    // 关闭商品资料：标题应为离开前确认，而不是更换前确认
    fireEvent.click(screen.getByRole('button', { name: '关闭商品分析' }))
    expect(screen.getByRole('dialog', { name: '离开前确认' })).toBeTruthy()
    expect(screen.getByText('资料还有修改未保存')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    expect(screen.queryByRole('dialog', { name: '离开前确认' })).toBeNull()
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('手改名称')
    expect(close).not.toHaveBeenCalled()
    // 重新读取：标题应为重新读取前确认
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(screen.getByRole('dialog', { name: '重新读取前确认' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('手改名称')
    // 确认放弃后关闭
    fireEvent.click(screen.getByRole('button', { name: '关闭商品分析' }))
    fireEvent.click(screen.getByRole('button', { name: '放弃本次编辑' }))
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('未启用服务时可手填并明确保存，带入画布保留原说明', async () => {
    const { save, analyze, canvas } = open({ ...values, quote: { ...quote, available: false } })
    const name = await screen.findByLabelText('商品名称')
    expect(screen.queryByRole('button', { name: /^AI 识别/ })).toBeNull()
    fireEvent.change(name, { target: { value: '本机名称' } })
    fireEvent.click(screen.getByRole('button', { name: '带入画布' }))
    await waitFor(() => expect(canvas).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledWith(
      key,
      0,
      expect.objectContaining({ name: '本机名称', facts: '' }),
    )
    expect(analyze).not.toHaveBeenCalled()
    expect(canvas.mock.calls[0][0]).toMatchObject({
      files: [file],
      ratio: '3:4',
      prompt: expect.stringContaining('原说明'),
    })
  })
  it('恢复已确认的卡片并送入批量，无额外模型请求', async () => {
    const { s, save, analyze } = open({ ...values, profile, revision: 1 })
    fireEvent.click(await screen.findByRole('button', { name: '带入批量' }))
    await waitFor(() =>
      expect(s.openBatch).toHaveBeenCalledWith(
        'styles',
        expect.objectContaining({ profile, ratio: '3:4' }),
      ),
    )
    expect(save).not.toHaveBeenCalled()
    expect(analyze).not.toHaveBeenCalled()
  })
})
