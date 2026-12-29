// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { batchApi, defaults, type Job } from './batch'
import { draftApi } from './desk'
import { BatchStudio } from './BatchStudio'
import { AutoPromptPanel } from './BatchPrompts'
import type { Studio } from './studio'

const studio = {
  service: { model: { mode: 'mock', ready: true }, channels: [] },
  design: { edition: { boards: {} } },
} as unknown as Studio
const row = {
  id: 'i1',
  sku_id: 'A01',
  product_name: '商品一',
  original_filename: 'A01.png',
  status: 'queued',
  project_id: 'p1',
  exports: [],
}
const other = {
  ...row,
  id: 'i2',
  sku_id: 'B02',
  product_name: '商品二',
  status: 'succeeded',
  auto_prompt: '暖色台面',
  auto_prompt_en: 'Warm surface',
}
const batch: Job = {
  id: 'job',
  name: '测试批次',
  recipe_id: 'r',
  recipe_name: '光影',
  status: 'running',
  created_at: '2026-12-24',
  channels: ['1:1'],
  styles: [{ key: 'style1', recipe_id: 'r', recipe_name: '光影' }],
  estimated_cost_cny: 0,
  total_items: 2,
  counts: { queued: 1, running: 0, succeeded: 1, failed: 0, canceled: 0, paused: 0 },
  items: [row, other],
}

function start(job: Job = batch, entry?: 'brand' | 'suite', props: Partial<Studio> = {}) {
  vi.spyOn(draftApi, 'list').mockResolvedValue([])
  vi.spyOn(draftApi, 'source').mockImplementation(async (file) => ({
    name: file.name,
    key: 'a'.repeat(64),
  }))
  vi.spyOn(draftApi, 'save').mockImplementation(async (id, revision, data) => ({
    id,
    revision: revision + 1,
    data,
    updated: '2026-01-01',
  }))
  vi.spyOn(batchApi, 'jobs').mockResolvedValue([job])
  vi.spyOn(batchApi, 'recipes').mockResolvedValue([
    { ...defaults, id: 'r', scene_description: null },
  ])
  // jsdom lacks the native modal methods. Real focus and Escape are checked in ego lite.
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  return render(<BatchStudio s={{ ...studio, ...props, batchStart: entry }} />)
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.removeItem('studio.batch.last')
})

describe('按商品读取自动提示词', () => {
  it('新建批次和套用配方都只有场景描述输入框', async () => {
    start()
    expect(screen.getByLabelText('场景描述')).toBeTruthy()
    expect(document.querySelectorAll('textarea')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '我的配方' }))
    expect(await screen.findByText('自动识别场景')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '套用配方' }))
    expect(document.querySelectorAll('textarea')).toHaveLength(1)
    expect(screen.queryByLabelText('生成提示词')).toBeNull()
  })
  it('面板随当前商品轮询更新，切换后不会显示另一商品的内容', async () => {
    vi.useFakeTimers()
    localStorage.setItem('studio.batch.last', batch.id)
    const getJob = vi.spyOn(batchApi, 'job').mockResolvedValue({
      ...batch,
      items: [{ ...row, auto_prompt: '柔和窗光', auto_prompt_en: 'Soft light' }, other],
    })
    const submit = vi.spyOn(batchApi, 'submit')
    await act(async () => {
      start()
    })
    fireEvent.click(screen.getByRole('button', { name: 'A01 · 提示词待生成' }))
    const panel = within(screen.getByRole('dialog', { name: '自动提示词' }))
    expect(panel.getByText('待生成')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(getJob).toHaveBeenCalledWith(batch.id)
    expect(panel.getByText('柔和窗光')).toBeTruthy()
    expect(panel.getByText('Soft light')).toBeTruthy()
    expect(panel.queryByRole('textbox')).toBeNull()
    fireEvent.click(panel.getByRole('button', { name: '下一件商品的提示词' }))
    expect(panel.getByText('暖色台面')).toBeTruthy()
    expect(panel.queryByText('柔和窗光')).toBeNull()
    expect(submit).not.toHaveBeenCalled()
  })
  it('已取消的空结果不显示待生成，只有一门语言时不补造另一门', () => {
    const props = {
      items: [row],
      item: { ...row, status: 'canceled' },
      close: vi.fn(),
      select: vi.fn(),
      offline: false,
      simulated: true,
    }
    const view = render(<AutoPromptPanel {...props} />)
    expect(screen.getByText('暂无提示词')).toBeTruthy()
    expect(screen.queryByText('待生成')).toBeNull()
    view.rerender(
      <AutoPromptPanel
        {...props}
        item={{ ...row, status: 'failed', auto_prompt: '可查看的中文', auto_prompt_en: '  ' }}
      />,
    )
    expect(screen.getByText('可查看的中文')).toBeTruthy()
    expect(screen.queryByText('英文')).toBeNull()
  })
  it('复制只在点击时写入对应语言，权限不足保留原文', async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error('denied'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    render(
      <AutoPromptPanel
        items={[other]}
        item={other}
        close={vi.fn()}
        select={vi.fn()}
        offline={false}
        simulated={false}
      />,
    )
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '复制中文提示词' }))
    expect(await screen.findByText('已复制')).toBeTruthy()
    expect(writeText).toHaveBeenNthCalledWith(1, '暖色台面')
    fireEvent.click(screen.getByRole('button', { name: '复制英文提示词' }))
    expect(await screen.findByText('请选中文字复制')).toBeTruthy()
    expect(writeText).toHaveBeenNthCalledWith(2, 'Warm surface')
    expect(screen.getByText('Warm surface')).toBeTruthy()
  })
})

describe('v1.9 工作台', () => {
  const scenes = [
    {
      id: 'water-blue',
      name: '水影蓝调',
      category: '美妆',
      description: '水纹',
      scene_description: '服务端水影描述',
      accent: '#a8cff4',
    },
  ]
  const suite = {
    ...defaults,
    id: 'white_suite',
    name: '白底套图',
    description: '白底与细节',
    shots: [
      { key: 'white_hero', name: '白底主图', scene_description: '纯白' },
      { key: 'white_detail', name: '白底细节', scene_description: '近景' },
      { key: 'scene_accent', name: '场景点缀', scene_description: '柔光' },
    ],
  }
  const brand = {
    brand_name: null,
    slogan: null,
    primary_color: '#a8cff4',
    text_color: '#ffffff',
    font_family: 'pingfang' as const,
    price_prefix: '',
    logo_url: null,
    updated_at: null,
  }
  function library() {
    vi.spyOn(batchApi, 'sceneTemplates').mockResolvedValue(scenes)
    vi.spyOn(batchApi, 'suiteTemplates').mockResolvedValue([suite])
    vi.spyOn(batchApi, 'brandKit').mockResolvedValue(brand)
  }
  it('本机存储不可用时批量工作台仍可打开并查看任务，不因最近任务记录崩溃', async () => {
    library()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key: string) => {
      if (key === 'studio.batch.last') throw new Error('storage blocked')
      return null
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
      if (key === 'studio.batch.last') throw new Error('storage blocked')
    })
    start()
    expect(await screen.findByRole('button', { name: '水影蓝调' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '任务与结果' }))
    expect((await screen.findAllByText('测试批次')).length).toBeGreaterThan(0)
  })
  it('暂停过渡只显示禁用的状态，隐藏互斥操作', async () => {
    library()
    localStorage.setItem('studio.batch.last', batch.id)
    start({
      ...batch,
      counts: { ...batch.counts, paused: 1, running: 1, queued: 0, succeeded: 0 },
      items: [
        { ...row, status: 'paused' },
        { ...other, status: 'export_pending' },
      ],
    })
    expect(
      (await screen.findByRole('button', { name: '正在暂停…' })).hasAttribute('disabled'),
    ).toBe(true)
    expect(screen.queryByRole('button', { name: '暂停' })).toBeNull()
    expect(screen.queryByRole('button', { name: '继续' })).toBeNull()
    expect(screen.getByText('正在导出', { selector: 'em' })).toBeTruthy()
    expect(screen.getByText('正在导出', { selector: '.bt-pending' })).toBeTruthy()
  })
  it('仅导出失败时无需预算报价，仍需明确确认', async () => {
    library()
    localStorage.setItem('studio.batch.last', batch.id)
    const quote = vi.spyOn(batchApi, 'quote').mockRejectedValue(Error('额度不足'))
    const submit = vi.spyOn(batchApi, 'command')
    start({
      ...batch,
      status: 'partially_succeeded',
      counts: { ...batch.counts, queued: 0, failed: 1 },
      items: [{ ...row, status: 'failed', task_status: 'succeeded' }, other],
    })
    fireEvent.click(await screen.findByRole('button', { name: '重试失败项' }))
    expect(await screen.findByText(/仅重新尝试导出/)).toBeTruthy()
    expect(quote).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })
  it('混合重试只计算需要重新调用模型的商品', async () => {
    library()
    localStorage.setItem('studio.batch.last', batch.id)
    const quote = vi
      .spyOn(batchApi, 'quote')
      .mockResolvedValue({ mode: 'mock', count: 1, cost: 0, remaining: null })
    start({
      ...batch,
      status: 'failed',
      counts: { ...batch.counts, queued: 0, succeeded: 0, failed: 2 },
      items: [
        { ...row, status: 'failed', task_status: 'succeeded' },
        { ...other, status: 'failed', task_status: 'failed' },
      ],
    })
    fireEvent.click(await screen.findByRole('button', { name: '重试失败项' }))
    expect(await screen.findByText(/其余 1 项仅重新导出/)).toBeTruthy()
    expect(quote).toHaveBeenCalledWith(1)
  })
  it('提示条关闭也清空全局提示', async () => {
    library()
    const toastFor = vi.fn()
    start(batch, undefined, { toast: '本机提示', toastFor })
    fireEvent.click(await screen.findByText('本机提示'))
    expect(toastFor).toHaveBeenCalledWith('')
  })
  it('模板请求失败和空列表给出不同提示，保留可用的配方编辑', async () => {
    library()
    vi.mocked(batchApi.sceneTemplates).mockRejectedValue(Error('连接超时'))
    vi.mocked(batchApi.suiteTemplates).mockResolvedValue([])
    start()
    const msg = await screen.findByText(/场景模板加载失败/)
    expect(msg.textContent).toContain('连接超时')
    expect(msg.textContent).toContain('暂无套图模板')
    expect(screen.getByLabelText('场景描述')).toBeTruthy()
  })
  it('新配方继承品牌字色，手动指定字色后保留，关闭叠加同时隐藏标志', async () => {
    library()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.mocked(batchApi.brandKit).mockResolvedValue({
      ...brand,
      text_color: '#114477',
      logo_url: '/api/v1/brand-kit/logo',
    })
    vi.spyOn(batchApi, 'logoBlob').mockResolvedValue(new Blob(['logo']))
    const file = new File(['image'], '样品.png', { type: 'image/png' })
    const product = {
      file,
      index: 0,
      filename: file.name,
      sku_id: '主图',
      product_name: '精华液',
      selling_point: '',
      price: '',
    }
    const inspect = vi.spyOn(batchApi, 'inspect').mockResolvedValue([product])
    vi.spyOn(batchApi, 'quote').mockImplementation(async (count) => ({
      mode: 'mock',
      count,
      cost: 0,
      remaining: null,
    }))
    start()
    await screen.findByRole('button', { name: '水影蓝调' })
    fireEvent.change(screen.getByLabelText('商品图片'), { target: { files: [file] } })
    await screen.findByAltText('品牌 Logo')
    fireEvent.click(screen.getByRole('button', { name: '变量文案' }))
    expect((screen.getByLabelText('字色') as HTMLInputElement).value).toBe('#114477')
    fireEvent.change(screen.getByLabelText('字色'), { target: { value: '#ffffff' } })
    fireEvent.change(screen.getByLabelText('1 商品名'), { target: { value: '原商品名' } })
    fireEvent.change(screen.getByLabelText('1 SKU 编号'), { target: { value: '代号' } })
    const second = new File(['new'], file.name, { type: 'image/png' })
    vi.mocked(batchApi.inspect).mockResolvedValue([{ ...product, file: second }])
    fireEvent.change(screen.getByLabelText('商品图片'), { target: { files: [second] } })
    await screen.findByLabelText('2 商品名')
    expect(inspect.mock.calls[1][0]).toEqual([second])
    expect((screen.getByLabelText('1 SKU 编号') as HTMLInputElement).value).toBe('代号')
    expect((screen.getByLabelText('1 商品名') as HTMLInputElement).value).toBe('原商品名')
    expect((screen.getByLabelText('字色') as HTMLInputElement).value).toBe('#ffffff')
    fireEvent.click(screen.getByRole('checkbox', { name: /在成图上叠加/ }))
    expect(screen.queryByAltText('品牌 Logo')).toBeNull()
  })
  it('从首页进入套图后等模板加载再选中，不提交任务', async () => {
    library()
    const submit = vi.spyOn(batchApi, 'submit')
    start(batch, 'suite')
    expect(await screen.findByText('每件 12 张')).toBeTruthy()
    expect(submit).not.toHaveBeenCalled()
  })
  it('从首页进入品牌套件时直接显示已有设置，不自动保存', async () => {
    library()
    const save = vi.spyOn(batchApi, 'saveBrandKit')
    start(batch, 'brand')
    expect(await screen.findByRole('button', { name: '关闭品牌套件' })).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
  })

  it('选择接口场景不覆盖自定义名称，切换套图后能回到同一草稿', async () => {
    library()
    start()
    const preset = await screen.findByRole('button', { name: '水影蓝调' })
    fireEvent.change(screen.getByLabelText('配方名称'), { target: { value: '保留名称' } })
    fireEvent.click(preset)
    expect(screen.getByDisplayValue('服务端水影描述')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('场景描述'), { target: { value: '保留我的调整' } })
    fireEvent.click(screen.getByRole('button', { name: '套图模板' }))
    expect(screen.getByText('每件 12 张')).toBeTruthy()
    expect(screen.queryByLabelText('选择配方')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '配方模式' }))
    expect(screen.getByDisplayValue('保留我的调整')).toBeTruthy()
    expect(screen.getByDisplayValue('保留名称')).toBeTruthy()
  })
  it('套图确认前不创建，确认后不保存配方，按三个镜头报价', async () => {
    library()
    // jsdom File cannot be handed to Node's native object URL implementation.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.mocked(batchApi.brandKit).mockResolvedValue({ ...brand, price_prefix: '¥' })
    const product = {
      index: 0,
      sku_id: '001',
      filename: 'item.png',
      product_name: '精华',
      price: '¥499',
      selling_point: '',
      file: new File(['test'], 'item.png', { type: 'image/png' }),
    }
    const inspect = vi.spyOn(batchApi, 'inspect').mockResolvedValue([product])
    const quote = vi
      .spyOn(batchApi, 'quote')
      .mockImplementation(async (count) => ({ count, cost: 0, mode: 'mock', remaining: null }))
    const save = vi.spyOn(batchApi, 'save')
    const submit = vi.spyOn(batchApi, 'submit').mockResolvedValue({ ...batch, status: 'succeeded' })
    start()
    await screen.findByRole('button', { name: '水影蓝调' })
    fireEvent.click(screen.getByRole('button', { name: '套图模板' }))
    fireEvent.change(screen.getByLabelText('商品图片'), { target: { files: [product.file] } })
    await screen.findByText('共 12 张')
    expect(quote).toHaveBeenCalledWith(3)
    const startBatch = screen.getByRole('button', { name: '核对并开始' })
    await waitFor(() => expect(startBatch.hasAttribute('disabled')).toBe(false))
    fireEvent.click(startBatch)
    const confirm = within(await screen.findByRole('dialog', { name: '确认启动批次' }))
    expect(confirm.getByText('白底套图')).toBeTruthy()
    expect(confirm.getByText(/空价格会留白，已有的价格前缀只显示一次/)).toBeTruthy()
    expect(inspect).toHaveBeenLastCalledWith([product.file], expect.any(File), [suite])
    expect(confirm.getByText(/白底主图.*白底细节.*场景点缀/)).toBeTruthy()
    expect(inspect).toHaveBeenCalledTimes(2)
    expect(submit).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(confirm.getByRole('button', { name: '确认开始' })))
    expect(save).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledWith(
      expect.any(String),
      suite,
      [product],
      expect.objectContaining({ count: 3 }),
    )
  })
  it('旧任务重开可按镜头筛选，报告查询所有镜头并合并相同说明', async () => {
    library()
    localStorage.setItem('studio.batch.last', batch.id)
    const report = vi.spyOn(batchApi, 'consistency').mockImplementation(async (id, key) => ({
      job_id: id,
      style_key: key,
      score: 0.68,
      method: 'rgb',
      sku_count: 2,
      image_count: 2,
      channel_key: '3:4',
      shared_layout: true,
      note: '仅供参考',
    }))
    start({
      ...batch,
      workflow_name: suite.name,
      workflow_id: suite.id,
      status: 'succeeded',
      styles: suite.shots.map((s) => ({
        key: s.key,
        recipe_name: s.name,
        recipe_id: 'suite:white_suite',
      })),
      items: suite.shots.map((s, i) => ({
        ...other,
        id: 'item' + i,
        style_key: s.key,
        style_name: s.name,
        exports: i
          ? []
          : [
              {
                id: 'o',
                version_id: 'v',
                created_at: '2026-12-24',
                width: 800,
                height: 800,
                filename: 'a.png',
                file_url: '/api/v1/o',
                channel_key: '3:4',
              },
            ],
      })),
    })
    fireEvent.click(await screen.findByRole('button', { name: '白底细节' }))
    expect(screen.getAllByRole('button', { name: /自动提示词/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'B02 · 白底细节 · 自动提示词' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '一致性报告' }))
    expect(await screen.findByText('仅供参考')).toBeTruthy()
    expect(screen.getAllByText(/2 张 3:4 成图/)).toHaveLength(3)
    expect(report.mock.calls).toEqual(suite.shots.map((s) => [batch.id, s.key]))
  })
  it('品牌首次默认 ¥，关闭不保存，已清空前缀重开仍保留空白', async () => {
    library()
    const save = vi
      .spyOn(batchApi, 'saveBrandKit')
      .mockResolvedValue({ ...brand, updated_at: '2026-12-24' })
    start()
    await screen.findByRole('button', { name: '水影蓝调' })
    const open = () => fireEvent.click(screen.getByRole('button', { name: '品牌套件' }))
    open()
    expect(screen.getByDisplayValue('¥')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭品牌套件' }))
    expect(save).not.toHaveBeenCalled()
    open()
    fireEvent.change(screen.getByLabelText('价格前缀'), { target: { value: '' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存品牌套件' })))
    expect(save).toHaveBeenCalledTimes(1)
    open()
    expect((screen.getByLabelText('价格前缀') as HTMLInputElement).value).toBe('')
  })
  it('品牌套件编辑后显示未保存关闭提示，关闭仍直接放弃且不自动保存', async () => {
    library()
    const save = vi.spyOn(batchApi, 'saveBrandKit')
    start(batch, 'brand')
    await screen.findByRole('button', { name: '关闭品牌套件' })
    expect(screen.queryByText('未保存，关闭将放弃修改')).toBeNull()
    const name = screen.getByLabelText('品牌名') as HTMLInputElement
    fireEvent.change(name, { target: { value: '临时品牌' } })
    expect(screen.getByText('未保存，关闭将放弃修改')).toBeTruthy()
    expect(screen.getByRole('button', { name: '关闭品牌套件' }).getAttribute('title')).toBe(
      '关闭将放弃未保存修改',
    )
    // 关闭仍是“关闭不保存”：不自动保存、不弹确认，重开回到已保存的品牌内容
    fireEvent.click(screen.getByRole('button', { name: '关闭品牌套件' }))
    expect(save).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '关闭品牌套件' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '品牌套件' }))
    expect(((await screen.findByLabelText('品牌名')) as HTMLInputElement).value).toBe('')
    expect(screen.queryByText('未保存，关闭将放弃修改')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })
})
