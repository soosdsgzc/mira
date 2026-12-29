// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Home, wantsEventWorkspace } from './Home'
import { scenes } from './scenes'
import { api } from './api'
import type { Studio } from './studio'
import { BatchStudio } from './BatchStudio'
import { batchApi, defaults } from './batch'

afterEach(() => {
  cleanup()
  localStorage.removeItem('mira.home.rail')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function studio() {
  return {
    home: 'start',
    page: 'home',
    service: { model: { mode: 'mock', ready: true }, channels: [] },
    projects: [],
    demo: true,
    create: vi.fn(),
    act: (action: () => Promise<void>) => action(),
    openBatch: vi.fn(),
    toastFor: vi.fn(),
    showHome: vi.fn(),
    design: { edition: { boards: {} } },
  } as unknown as Studio
}
function button(name: string) {
  return screen.getByRole('button', { name })
}

describe('创作首页', () => {
  it('首页标题只留文字，品牌标志留在侧栏', () => {
    render(<Home s={studio()} />)
    const heading = screen.getByRole('heading', { name: '今天，想创作什么？' })
    expect(heading.closest('section')!.querySelector('img')).toBeNull()
    expect(button('创作首页').querySelector('img')?.getAttribute('src')).toBe('/mark.svg')
  })
  it('点阵响应鼠标，离开或启用减少动态效果时复位，不改变创作内容', async () => {
    const media = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal('matchMedia', () => media)
    const s = studio()
    render(<Home s={s} />)
    const section = screen.getByRole('heading', { name: '今天，想创作什么？' }).closest('section')!
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    fireEvent.change(prompt, { target: { value: '保留水纹' } })
    const move = () =>
      fireEvent.pointerMove(section, { clientX: 92, clientY: 125, pointerType: 'mouse' })
    const active = () => section.style.getPropertyValue('--dot-active')
    move()
    await waitFor(() => expect(active()).toBe('1'))
    fireEvent.pointerLeave(section)
    expect(active()).toBe('')
    move()
    await waitFor(() => expect(active()).toBe('1'))
    media.matches = true
    media.dispatchEvent(new Event('change'))
    move()
    await new Promise(requestAnimationFrame)
    expect(active()).toBe('')
    expect(prompt.value).toBe('保留水纹')
    expect(s.create).not.toHaveBeenCalled()
  })
  it('从场景与比例新建项目，进入画布前不触发生成', () => {
    const s = studio()
    const generate = vi.spyOn(api, 'submit')
    render(<Home s={s} />)
    fireEvent.click(button('套用暖阳石台 · 美妆个护'))
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    expect(prompt.value).toBe(scenes[1].prompt)
    fireEvent.change(screen.getByLabelText('画布比例'), { target: { value: '3:4' } })
    fireEvent.change(prompt, { target: { value: '暖阳，淡金色树影' } })
    fireEvent.click(button('开始创作'))
    const file = new File(['image'], '护肤.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择商品图'), { target: { files: [file] } })
    expect(s.create).toHaveBeenCalledWith('护肤', undefined, file, {
      ratio: '3:4',
      prompt: '暖阳，淡金色树影',
    })
    expect(generate).not.toHaveBeenCalled()
  })
  it('方向键挑选场景，保留原始要求，切换后可恢复', () => {
    const s = studio()
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    fireEvent.change(prompt, { target: { value: '保留文字' } })
    fireEvent.keyDown(prompt, { key: '/' })
    expect(
      screen
        .getAllByRole('option', { selected: true })
        .some((opt) => opt.textContent?.includes(scenes[0].name)),
    ).toBe(true)
    fireEvent.keyDown(prompt, { key: 'ArrowDown' })
    fireEvent.keyDown(prompt, { key: 'Enter' })
    expect(prompt.value).toBe(scenes[1].prompt + '\n保留文字')
    fireEvent.click(button('套用绯红光影 · 箱包配饰'))
    expect(prompt.value).toBe(scenes[0].prompt + '\n保留文字')
    fireEvent.click(button('恢复上一段描述'))
    expect(prompt.value).toBe(scenes[1].prompt + '\n保留文字')
    expect(s.create).not.toHaveBeenCalled()
  })
  it('输入法组字、选场景后取消和换行不误触提交，@ 独立选图', () => {
    const s = studio()
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述')
    const pick = vi.spyOn(screen.getByLabelText('选择商品图'), 'click')
    fireEvent.keyDown(prompt, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(prompt, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(prompt, { key: '/' })
    fireEvent.keyDown(prompt, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(pick).not.toHaveBeenCalled()
    fireEvent.keyDown(prompt, { key: '@' })
    expect(pick).toHaveBeenCalledOnce()
    expect(s.create).not.toHaveBeenCalled()
  })
  it('粘贴多张图或套用超长描述不会覆盖草稿', () => {
    const s = studio()
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    const note = '保留'.repeat(248)
    fireEvent.change(prompt, { target: { value: note } })
    fireEvent.click(button('套用绯红光影 · 箱包配饰'))
    expect(s.toastFor).toHaveBeenCalledWith(expect.stringContaining('500'))
    expect(prompt.value).toBe(note)
    fireEvent.paste(prompt, {
      clipboardData: { files: [new File([], 'a.png'), new File([], 'b.png')] },
    })
    expect(s.toastFor).toHaveBeenCalledWith('请在批量工作台导入多张商品图')
    expect(s.create).not.toHaveBeenCalled()
  })
  it('悬停预览不写入，回车选图带入输入的描述', () => {
    const s = studio()
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    fireEvent.focus(button('套用暖阳石台 · 美妆个护'))
    expect(prompt.placeholder).toBe(scenes[1].prompt)
    expect(prompt.value).toBe('')
    fireEvent.change(prompt, { target: { value: '白色背景' } })
    fireEvent.keyDown(prompt, { key: 'Enter' })
    const file = new File(['image'], '香水.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByLabelText('选择商品图'), { target: { files: [file] } })
    expect(s.create).toHaveBeenCalledWith('香水', undefined, file, {
      ratio: '1:1',
      prompt: '白色背景',
    })
  })
  it('批量入口直达对应设置，多张图片不会误开单图', () => {
    const s = studio()
    const { container } = render(<Home s={s} />)
    for (const name of ['批量改尺寸', '批量换风格', '多 SKU 一致']) fireEvent.click(button(name))
    expect(vi.mocked(s.openBatch).mock.calls).toEqual([['sizes'], ['styles'], ['consistent']])
    fireEvent.drop(container.firstChild!, {
      dataTransfer: { files: [new File([], 'a.jpg'), new File([], 'b.jpg')] },
    })
    expect(s.toastFor).toHaveBeenCalledWith('请在批量工作台导入多张商品图')
    expect(s.create).not.toHaveBeenCalled()
  })
  it('浏览示例只预览，场景图沿用当前示例，切到最近项目再回来可撤销', () => {
    const s = studio()
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    fireEvent.change(prompt, { target: { value: '保留小字' } })
    fireEvent.click(button('下一张示例'))
    expect(button('使用暖阳石台')).toBeTruthy()
    expect(prompt.value).toBe('保留小字')
    fireEvent.click(button('场景图'))
    expect(prompt.value).toBe(scenes[1].prompt + '\n保留小字')
    fireEvent.click(button('最近项目'))
    fireEvent.click(button('场景灵感'))
    fireEvent.click(button('恢复上一段描述'))
    expect(prompt.value).toBe('保留小字')
    expect(s.create).not.toHaveBeenCalled()
  })

  it('场景搜索筛选七种灵感，清空后全部恢复', () => {
    render(<Home s={studio()} />)
    const search = screen.getByLabelText('搜索场景')
    const cards = () => screen.getAllByRole('button', { name: /^套用/ })
    expect(cards()).toHaveLength(7)
    fireEvent.change(search, { target: { value: '暖阳石台' } })
    expect(cards()).toHaveLength(1)
    fireEvent.change(search, { target: { value: '' } })
    expect(cards()).toHaveLength(7)
  })

  it('侧栏固定后可隐藏，重开记住偏好，点显示后按 Escape 仅收起侧栏', () => {
    const s = { ...studio(), close: vi.fn() }
    const view = render(<Home s={s} />)
    fireEvent.click(button('创作首页'))
    fireEvent.click(button('固定侧栏'))
    expect(button('取消固定')).toBeTruthy()
    fireEvent.click(button('隐藏侧栏'))
    view.unmount()
    render(<Home s={s} />)
    expect(screen.queryByRole('navigation', { name: '工作空间' })).toBeNull()
    fireEvent.click(button('显示侧栏'))
    fireEvent.keyDown(button('创作首页'), { key: 'Escape' })
    expect(screen.getByLabelText('功能侧栏').getAttribute('data-expanded')).toBe('false')
    expect(s.close).not.toHaveBeenCalled()
  })

  it.each([
    ['主体修边', 'mask'],
    ['光影调整', 'light'],
    ['画板排版', 'boards'],
  ])('%s 选择商品图后带着比例、描述进入指定工具', (name, entry) => {
    const s = studio()
    const submit = vi.spyOn(api, 'submit')
    render(<Home s={s} />)
    fireEvent.change(screen.getByLabelText('画布比例'), { target: { value: '3:4' } })
    fireEvent.change(screen.getByLabelText('场景描述'), { target: { value: '柔光' } })
    fireEvent.click(button(name))
    const file = new File(['image'], '商品.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择商品图'), { target: { files: [file] } })
    expect(s.create).toHaveBeenCalledWith(
      '商品',
      undefined,
      file,
      { ratio: '3:4', prompt: '柔光' },
      entry,
    )
    expect(submit).not.toHaveBeenCalled()
  })
  it('详情页、草稿与文案各有独立入口，保留首页输入', () => {
    const showWork = vi.fn()
    render(<Home s={{ ...studio(), showWork }} />)
    fireEvent.change(screen.getByLabelText('场景描述'), { target: { value: '早晨窗景' } })
    for (const name of ['商品详情页', '详情页草稿', '商品文案']) fireEvent.click(button(name))
    expect(showWork.mock.calls.map(([v]) => [v.view, !!v.records, v.seed.prompt])).toEqual([
      ['detail', false, '早晨窗景'],
      ['detail', true, '早晨窗景'],
      ['copy', false, '早晨窗景'],
    ])
  })
  it('套图与品牌套件分别打开指定的批量入口', () => {
    const s = studio()
    render(<Home s={s} />)
    fireEvent.click(button('商品套图'))
    fireEvent.click(button('品牌套件'))
    expect(vi.mocked(s.openBatch).mock.calls).toEqual([['suite'], ['brand']])
  })

  it('搜索无匹配时不显示示例，清除后可重新打开', () => {
    const s = studio()
    render(<Home s={{ ...s, home: 'projects' }} />)
    fireEvent.change(screen.getByLabelText('搜索项目'), { target: { value: 'missing' } })
    expect(screen.getByRole('status').textContent).toContain('没有符合条件的项目')
    fireEvent.change(screen.getByLabelText('搜索项目'), { target: { value: '' } })
    expect(screen.getByRole('button', { name: /精华液主图.*内置示例/ })).toBeTruthy()
  })
})

describe('批量创作入口', () => {
  async function start(start: Studio['batchStart']) {
    HTMLDialogElement.prototype.showModal ??= function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close ??= function () {
      this.open = false
    }
    const stored = {
      ...defaults,
      id: 'warm',
      name: '暖色影棚',
      seed: 0,
      boards: { '3:4': { fill: 'solid' as const, paper: '#ffffff', zoom: 1.8, x: 0.4, y: 0.6 } },
    }
    vi.spyOn(batchApi, 'recipes').mockResolvedValue([
      stored,
      { ...defaults, name: '规格差异', id: 'alt', channels: ['3:4'] },
    ])
    vi.spyOn(batchApi, 'jobs').mockResolvedValue([])
    render(<BatchStudio s={{ ...studio(), batchStart: start }} />)
    await screen.findByRole('option', { name: '暖色影棚' })
  }
  it('批量改尺寸入口直接打开画板，套用后恢复适配、缩放与零值种子', async () => {
    await start('sizes')
    fireEvent.change(screen.getByLabelText('选择配方'), { target: { value: 'warm' } })
    expect((screen.getByLabelText('3:4 适配方式') as HTMLSelectElement).value).toBe('solid')
    expect((screen.getByLabelText('3:4 缩放') as HTMLInputElement).value).toBe('1.8')
    fireEvent.click(button('场景与光影'))
    expect((screen.getByLabelText('固定种子') as HTMLInputElement).value).toBe('0')
  })
  it('选择附加风格时包含当前未保存风格，规格变化后移除附加风格', async () => {
    await start('styles')
    const second = screen.getByRole('checkbox', { name: '暖色影棚' })
    fireEvent.click(second)
    expect(screen.getByText('已选 2 / 3')).toBeTruthy()
    fireEvent.click(button('冷调悬浮'))
    expect((screen.getByLabelText('场景描述') as HTMLTextAreaElement).value).toBe(scenes[2].prompt)
    fireEvent.click(button('输出 16:9'))
    await waitFor(() => expect(screen.getByText('已选 1 / 3')).toBeTruthy())
    expect((second as HTMLInputElement).disabled).toBe(true)
  })
  it('统一风格预填可编辑的种子，不替用户开始任务', async () => {
    const submit = vi.spyOn(batchApi, 'submit')
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    await start('consistent')
    expect((screen.getByLabelText('固定种子') as HTMLInputElement).value).toBe('2147483648')
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('首页键盘与搜索', () => {
  it('Esc 在首页保持原位，在我的项目返回创作首页', () => {
    const s = { ...studio(), close: vi.fn() }
    const view = render(<Home s={s} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(s.close).not.toHaveBeenCalled()
    expect(s.showHome).not.toHaveBeenCalled()
    view.rerender(<Home s={{ ...s, home: 'projects' }} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(s.showHome).toHaveBeenCalledWith('start')
  })
  it.each(['3c', ' 3C '])('关键词 %s 找到数码场景', (keyword) => {
    render(<Home s={studio()} />)
    fireEvent.change(screen.getByLabelText('搜索场景'), { target: { value: keyword } })
    expect(button('套用冷调悬浮 · 数码电子')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^套用/ })).toHaveLength(1)
  })
})


describe('首页入口分流、常用入口与首页种子', () => {
  async function uploadSource(file: File) {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: vi.fn() })),
    )
    const original = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:home-source')
    try {
      fireEvent.change(screen.getByLabelText('选择商品图'), { target: { files: [file] } })
      await waitFor(() => expect(screen.getByAltText(file.name)).toBeTruthy())
    } finally {
      URL.createObjectURL = original
    }
  }

  it.each([
    ['礼盒白底主图，保留包装和标签，不加其他文字', false],
    ['白底礼盒主图，保留商标', false],
    ['做活动海报', true],
    ['活动海报主图', true],
    ['活动创作台', true],
    ['组合海报', true],
    ['预热与开售海报', true],
    ['做一套宣传图，预热不标价，开售标价 299 元。', true],
    ['做一套宣传图\n预热不标价\n开售标价 299 元', true],
    ['不要预热，只做开售单图', false],
    ['不做预热，也不做开售', false],
    ['不做活动海报，只要白底主图', false],
    ['不要做活动海报，但做好预热和开售', true],
    ['不要做预热和开售', false],
    ['不要做活动海报，做礼盒白底主图', false],
    ['别做活动海报', false],
    ['不需要活动创作', false],
    ['不做组合海报，只做白底主图', false],
    ['不做活动海报', false],
    ['活动海报别太花，保留标签', true],
    ['不要做活动海报但是做组合海报', true],
    ['不要做活动海报而是做活动创作', true],
  ])('活动意图判定 %s → %s', (text, expected) => {
    expect(wantsEventWorkspace(text)).toBe(expected)
  })

  it('礼盒单品上传后点开始创作仍走单品，不误入活动工作台；否定句同样不误触', async () => {
    const showWork = vi.fn()
    const s = { ...studio(), showWork } as unknown as Studio
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    const file = new File(['image'], '礼盒.png', { type: 'image/png' })
    fireEvent.change(prompt, {
      target: { value: '礼盒白底主图，保留包装和标签，不加其他文字' },
    })
    await uploadSource(file)
    fireEvent.click(button('开始创作'))
    expect(showWork).not.toHaveBeenCalled()
    expect(s.create).toHaveBeenCalledWith('礼盒', undefined, file, {
      ratio: '1:1',
      prompt: '礼盒白底主图，保留包装和标签，不加其他文字',
    })
    fireEvent.change(prompt, { target: { value: '不要做活动海报，礼盒白底主图' } })
    fireEvent.click(button('开始创作'))
    expect(showWork).not.toHaveBeenCalled()
    expect(s.create).toHaveBeenLastCalledWith('礼盒', undefined, file, {
      ratio: '1:1',
      prompt: '不要做活动海报，礼盒白底主图',
    })
  })

  it('明确活动海报仍进入活动创作台，并带入首页已有图片、比例与文字', async () => {
    const showWork = vi.fn()
    const s = { ...studio(), showWork } as unknown as Studio
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    const file = new File(['image'], '新品礼盒.png', { type: 'image/png' })
    fireEvent.change(prompt, { target: { value: '做活动海报，组合两个礼盒' } })
    fireEvent.change(screen.getByLabelText('画布比例'), { target: { value: '3:4' } })
    await uploadSource(file)
    fireEvent.click(button('开始创作'))
    expect(s.create).not.toHaveBeenCalled()
    expect(showWork).toHaveBeenCalledOnce()
    expect(showWork.mock.calls[0][0]).toMatchObject({
      view: 'event',
      seed: {
        files: [file],
        prompt: '做活动海报，组合两个礼盒',
        ratio: '3:4',
      },
    })
  })

  it('预热…开售跨逗号仍进入活动，否定预热或否定活动仍走单品', async () => {
    const showWork = vi.fn()
    const s = { ...studio(), showWork } as unknown as Studio
    render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    const file = new File(['image'], '宣传图.png', { type: 'image/png' })
    fireEvent.change(prompt, {
      target: { value: '做一套宣传图，预热不标价，开售标价 299 元。' },
    })
    await uploadSource(file)
    fireEvent.click(button('开始创作'))
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'event',
        seed: expect.objectContaining({
          files: [file],
          prompt: '做一套宣传图，预热不标价，开售标价 299 元。',
        }),
      }),
    )
    expect(s.create).not.toHaveBeenCalled()
    showWork.mockClear()
    for (const text of ['不要预热，只做开售单图', '不做预热，也不做开售', '不做活动海报，只要白底主图']) {
      fireEvent.change(prompt, { target: { value: text } })
      fireEvent.click(button('开始创作'))
      expect(showWork).not.toHaveBeenCalled()
      expect(s.create).toHaveBeenLastCalledWith('宣传图', undefined, file, {
        ratio: '1:1',
        prompt: text,
      })
    }
  })
  it('首页常用入口独立成行并保留全部入口和首页种子，系列走系列面板', async () => {
    const showWork = vi.fn()
    const s = { ...studio(), showWork } as unknown as Studio
    const { container } = render(<Home s={s} />)
    const prompt = screen.getByLabelText('场景描述') as HTMLTextAreaElement
    const file = new File(['image'], '礼盒.png', { type: 'image/png' })
    fireEvent.change(prompt, { target: { value: '保留包装和标签' } })
    fireEvent.change(screen.getByLabelText('画布比例'), { target: { value: '3:4' } })
    await uploadSource(file)
    const tools = screen.getByRole('region', { name: '快捷创作' })
    const direct = Array.from(tools.children)
    expect(direct.filter((el) => el.classList.contains('feature'))).toHaveLength(7)
    expect(direct.filter((el) => el.classList.contains('compact'))).toHaveLength(11)
    const common = tools.querySelector('.home-tools-common') as HTMLElement
    expect(common).toBeTruthy()
    expect(common.getAttribute('role')).toBe('group')
    expect(common.getAttribute('aria-label')).toBe('常用入口')
    expect(common.querySelectorAll('button.common')).toHaveLength(4)
    expect(common.textContent).toContain('实景布光与试拍')
    expect(common.textContent).toContain('同系列统一出图')
    expect(common.textContent).toContain('活动海报组合创作')
    expect(common.textContent).toContain('商品资料批量上新')
    for (const name of [
      '商品主图',
      '场景图',
      '商品套图',
      '商品详情页',
      '主体修边',
      '光影调整',
      '商品分析',
      '批量改图',
      '上架交付',
      '详情页草稿',
      '商品图还原',
      '店铺样板',
      '图片工具箱',
      '批量改尺寸',
      '批量换风格',
      '多 SKU 一致',
      '画板排版',
      '品牌套件',
    ])
      expect(within(tools).getByRole('button', { name })).toBeTruthy()
    expect(container.querySelectorAll('.compact.delivery-launch')).toHaveLength(1)
    // 新入口用独立可访问名称，不与侧栏「实景摄影棚 / 系列出图 / 活动创作台 / 批量上新」重名
    expect(button('实景摄影棚')).toBeTruthy()
    expect(button('系列出图')).toBeTruthy()
    expect(button('活动创作台')).toBeTruthy()
    expect(button('批量上新')).toBeTruthy()
    const entries: [string, Record<string, unknown>][] = [
      ['进入实景摄影棚', { view: 'loft' }],
      ['进入系列出图', { view: 'launch', launchPane: 'series' }],
      ['进入活动创作台', { view: 'event' }],
      ['进入批量上新', { view: 'launch' }],
    ]
    for (const [name] of entries) fireEvent.click(button(name))
    expect(showWork).toHaveBeenCalledTimes(4)
    for (let i = 0; i < entries.length; i++) {
      expect(showWork.mock.calls[i][0]).toMatchObject({
        ...entries[i][1],
        seed: {
          files: [file],
          prompt: '保留包装和标签',
          ratio: '3:4',
        },
      })
    }
    expect(common.querySelectorAll('button.common')).toHaveLength(4)
  })
})


describe('首页窄窗商品文案入口', () => {
  it('390 窄窗仍渲染可点击的商品文案与本机试拍同排控件，并由样式网格保留图标/短文字', () => {
    render(<Home s={studio()} />)
    const controls = document.querySelector('.brief-controls') as HTMLElement
    const write = screen.getByRole('button', { name: '商品文案' })
    const trial = screen.getByRole('button', { name: '本机试拍' })
    const start = screen.getByRole('button', { name: '开始创作' })
    expect(controls.contains(write)).toBe(true)
    expect(controls.contains(trial)).toBe(true)
    expect(controls.contains(start)).toBe(true)
    expect(write.querySelector('svg')).toBeTruthy()
    expect(write.querySelector('span')?.textContent).toBe('商品文案')
    expect(write.getAttribute('title')).toContain('撰写商品标题')
    expect(controls.children.length).toBeGreaterThanOrEqual(6)

    const css = readFileSync(resolve(process.cwd(), 'src/home.css'), 'utf8')
    const narrow = css.slice(css.lastIndexOf('@container (max-width: 550px)'))
    expect(narrow).toMatch(/button\.brief-write\s*\{[^}]*display:\s*inline-flex/)
    expect(narrow).toMatch(/button\.brief-write svg\s*\{[^}]*display:\s*block/)
    expect(narrow).toMatch(/button\.brief-write span\s*\{[^}]*display:\s*inline/)
    expect(narrow).toMatch(/button\.brief-write\s*\{[^}]*grid-row:\s*2/)
    expect(narrow).toMatch(/button\.brief-trial\s*\{[^}]*grid-row:\s*2/)
    expect(narrow).toMatch(/button\.brief-go\s*\{[^}]*grid-column:\s*1 \/ -1/)
    expect(narrow).toMatch(/button\.brief-go\s*\{[^}]*width:\s*100%/)
  })

  it('≤340 窄窗的图标显示规则优先级高于旧的 svg 隐藏规则，按钮不会再次变空白', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/home.css'), 'utf8')
    const narrow340 = css.slice(css.lastIndexOf('@container (max-width: 340px)'))
    const show = narrow340.match(
      /\.hs \.lead \.brief-controls > button\.brief-write > svg:first-child\s*\{([^}]*)\}/,
    )
    expect(show).toBeTruthy()
    expect(show![1]).toMatch(/display:\s*block/)
    expect(show![1]).toMatch(/width:\s*17px/)
    expect(show![1]).toMatch(/height:\s*17px/)
    const oldHide = css.match(
      /\.hs \.brief-controls button svg:first-child:not\(\.brief-undo svg\)\s*\{([^}]*)\}/,
    )
    expect(oldHide).toBeTruthy()
    expect(oldHide![1]).toMatch(/display:\s*none/)
    const specificity = (selector: string) => {
      const expanded = selector.replace(/:not\(([^)]*)\)/g, ' $1 ')
      const ids = (expanded.match(/#[\w-]+/g) || []).length
      const classes = (
        expanded.match(/\.[\w-]+|:(?!not\b)[\w-]+(?!\s)|\[[^\]]+\]/g) || []
      ).length
      const types = (
        expanded
          .replace(/#[\w-]+|\.[\w-]+|:[^\s]+|\[[^\]]+\]/g, ' ')
          .match(/\b[a-zA-Z][\w-]*\b/g) || []
      ).length
      return [ids, classes, types]
    }
    const next = specificity('.hs .lead .brief-controls > button.brief-write > svg:first-child')
    const old = specificity('.hs .brief-controls button svg:first-child:not(.brief-undo svg)')
    expect(next[0]).toBe(old[0])
    expect(next[1]).toBeGreaterThan(old[1])
    expect(narrow340).toMatch(/button\.brief-write span\s*\{[^}]*display:\s*none/)
    expect(narrow340).toMatch(/button\.brief-write\s*\{[^}]*padding-inline:\s*4px/)
  })
})
