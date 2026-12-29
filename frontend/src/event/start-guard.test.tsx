// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeskProps } from '../DeskWindows'
import { initialPage, setup, type Design, type Option, type State, type Summary } from './api'
import type { Run } from './Parts'
import { Start } from './Setup'

const mocks = vi.hoisted(() => ({
  stage: vi.fn(),
  cut: vi.fn(),
  detail: vi.fn(),
  example: vi.fn(),
  quote: vi.fn(),
  submit: vi.fn(),
  result: vi.fn(),
}))

vi.mock('../desk', async (origin) => {
  const actual = await origin<typeof import('../desk')>()
  return { ...actual, stage: mocks.stage }
})
vi.mock('./api', async (origin) => {
  const actual = await origin<typeof import('./api')>()
  return {
    ...actual,
    example: mocks.example,
    events: {
      ...actual.events,
      cut: mocks.cut,
      detail: mocks.detail,
      quote: mocks.quote,
      submit: mocks.submit,
      result: mocks.result,
    },
  }
})

const KEY = 'e'.repeat(64)
const IMG = 'c'.repeat(64)
const unitIds = ['1'.repeat(32), '2'.repeat(32)]
const options: Option[] = unitIds.map((unit, i) => ({
  unit,
  sku: 'SKU-0' + i,
  name: ['山雾', '栖木'][i],
  stamp: '',
  photos: [String(i + 1).repeat(64)],
  shots: 0,
}))

function designWithProducts(): Design {
  const d = setup(
    unitIds.map((unit, i) => ({
      name: options[i].name,
      sku: options[i].sku,
      role: i ? '搭配' : '主推',
      unit,
      original: String(i + 1).repeat(64),
      image: IMG,
      price: null,
      stamp: '',
      sub: '',
    })),
    false,
  )
  d.pages['100'] = initialPage()
  return d
}

function stateOf(d: Design): State {
  return {
    id: 'f'.repeat(32),
    revision: 1,
    updated: '2026-12-29T00:00:00Z',
    design: d,
    signatures: {},
    approved: {},
    notes: {},
    last: null,
    changed: [],
    removed: [],
    expired: false,
    warnings: [],
  }
}

const recent: Summary[] = [
  {
    id: '9'.repeat(32),
    revision: 2,
    updated: '2026-12-28T00:00:00Z',
    name: '旧活动',
    ends: '',
  },
]

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open')
    }
  }
})

beforeEach(() => {
  mocks.stage.mockReset().mockResolvedValue({ key: KEY })
  mocks.cut.mockReset().mockResolvedValue({ image: IMG })
  mocks.example.mockReset().mockResolvedValue(designWithProducts())
  mocks.detail.mockReset().mockResolvedValue(stateOf(designWithProducts()))
  mocks.quote.mockReset()
  mocks.submit.mockReset()
  mocks.result.mockReset()
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.clearAllMocks()
})

function renderStart(overrides: Partial<Parameters<typeof Start>[0]> = {}) {
  const tasks: Promise<void>[] = []
  const errors: unknown[] = []
  const run: Run = (fn) => {
    tasks.push(
      fn().catch((error) => {
        errors.push(error)
      }),
    )
  }
  const close = vi.fn()
  const open = vi.fn(async () => {})
  const create = vi.fn(async () => {})
  const reload = vi.fn(async () => {})
  const props: Parameters<typeof Start>[0] = {
    win: { view: 'event' } as DeskProps['win'],
    close,
    run,
    open,
    create,
    options: [],
    recent: [],
    reload,
    ...overrides,
  }
  const view = render(<Start {...props} />)
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 8; i++) {
        const batch = tasks.splice(0)
        if (batch.length) await Promise.all(batch)
        await Promise.resolve()
      }
    })
  return { ...view, flush, errors, close, open, create, reload, props }
}

function seedWin(file = new File(['img'], '首页图.png', { type: 'image/png' }), extra = {}) {
  return {
    view: 'event',
    seed: { files: [file], prompt: '', ratio: '1:1' },
    ...extra,
  } as unknown as DeskProps['win']
}

describe('活动创作台首页与离开保护', () => {
  it('0/1 款不承诺成片，提示还差几款；2/3 款显示准确张数', async () => {
    const seeded = renderStart({ win: seedWin() })
    expect(screen.getByText('还需添加 2 款才可试排')).toBeTruthy()
    expect(screen.queryByText(/8 张 · 预热和开售/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '加入首页图片' }))
    await seeded.flush()
    expect(screen.getByText('还需添加 1 款才可试排')).toBeTruthy()
    expect(screen.queryByText(/16 张/)).toBeNull()
    expect(screen.getByRole('button', { name: '已加入' })).toBeTruthy()
    cleanup()

    const multi = renderStart({
      win: seedWin(undefined, { eventUnits: unitIds }),
      options,
      recent,
    })
    expect(screen.getByText('还需添加 2 款才可试排')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '带入已选 2 款' }))
    await multi.flush()
    expect(screen.getByText('24 张 · 预热和开售')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '加入首页图片' }))
    await multi.flush()
    expect(screen.getByText('32 张 · 预热和开售')).toBeTruthy()
    expect(screen.queryByText(/还需添加/)).toBeNull()
  })

  it('首页素材加入后变为已加入且不可重复点击，移除后可重新添加', async () => {
    const { flush } = renderStart({ win: seedWin() })
    const add = screen.getByRole('button', { name: '加入首页图片' }) as HTMLButtonElement
    fireEvent.click(add)
    await flush()
    expect(mocks.stage).toHaveBeenCalledTimes(1)
    expect(mocks.cut).toHaveBeenCalledTimes(1)
    const joined = screen.getByRole('button', { name: '已加入' }) as HTMLButtonElement
    expect(joined.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '加入首页图片' })).toBeNull()
    fireEvent.click(joined)
    expect(mocks.stage).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '移除' }))
    expect(screen.getByRole('button', { name: '加入首页图片' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '加入首页图片' }))
    await flush()
    expect(mocks.stage).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: '已加入' })).toBeTruthy()
  })

  it('未改数据时返回不打扰，修改后返回需确认，继续编辑保留草稿并恢复焦点', async () => {
    const clean = renderStart()
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(clean.close).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '放弃未保存的活动？' })).toBeNull()
    cleanup()

    const edited = renderStart({ win: seedWin() })
    fireEvent.click(screen.getByRole('button', { name: '加入首页图片' }))
    await edited.flush()
    const back = screen.getByRole('button', { name: '返回' })
    fireEvent.click(back)
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的活动？' })
    expect(dialog).toBeTruthy()
    expect(edited.close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(edited.close).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '已加入' })).toBeTruthy()
    expect(document.activeElement).toBe(back)

    fireEvent.click(back)
    await screen.findByRole('dialog', { name: '放弃未保存的活动？' })
    fireEvent.click(screen.getByRole('button', { name: '放弃并离开' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(edited.close).toHaveBeenCalledTimes(1)
  })

  it('切换最近活动与试用示例同样先确认，取消不请求', async () => {
    const recentTest = renderStart({ recent, win: seedWin() })
    fireEvent.change(screen.getByLabelText('活动需求'), { target: { value: '改过的需求' } })
    const item = screen.getByRole('button', { name: /旧活动/ })
    fireEvent.click(item)
    await screen.findByRole('dialog', { name: '放弃未保存的活动？' })
    expect(mocks.detail).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mocks.detail).not.toHaveBeenCalled()
    expect((screen.getByLabelText('活动需求') as HTMLTextAreaElement).value).toBe('改过的需求')
    expect(document.activeElement).toBe(item)
    fireEvent.click(item)
    await screen.findByRole('dialog', { name: '放弃未保存的活动？' })
    fireEvent.click(screen.getByRole('button', { name: '放弃并离开' }))
    await recentTest.flush()
    expect(mocks.detail).toHaveBeenCalledWith(recent[0].id)
    expect(recentTest.open).toHaveBeenCalledTimes(1)
    cleanup()

    const exampleTest = renderStart({ win: seedWin() })
    fireEvent.change(screen.getByLabelText('活动需求'), { target: { value: '想做成冬日礼盒' } })
    const exampleButton = screen.getByRole('button', { name: /试改|冬日赠香|试用/ })
    fireEvent.click(exampleButton)
    await screen.findByRole('dialog', { name: '放弃未保存的活动？' })
    expect(mocks.example).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '放弃并离开' }))
    await exampleTest.flush()
    expect(mocks.example).toHaveBeenCalledTimes(1)
    expect(exampleTest.create).toHaveBeenCalledTimes(1)
  })

  it('处理中禁用返回与切换，完成后恢复确认流程', async () => {
    let finishReload: (() => void) | undefined
    const reload = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishReload = resolve
        }),
    )
    const { flush, close } = renderStart({ win: seedWin(), reload })
    fireEvent.change(screen.getByLabelText('活动需求'), { target: { value: '正在修改需求' } })
    fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
    const back = screen.getByRole('button', { name: '返回' }) as HTMLButtonElement
    expect(back.disabled).toBe(true)
    fireEvent.click(back)
    expect(close).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    finishReload?.()
    await flush()
    expect(back.disabled).toBe(false)
    fireEvent.click(back)
    expect(await screen.findByRole('dialog', { name: '放弃未保存的活动？' })).toBeTruthy()
  })
})


describe('活动首页金额意图提示', () => {
  const TEXT = '做一套宣传图，预热不标价，开售标价 299 元。'
  const quote = {
    model: '本机',
    available: false,
    estimate: 0,
    digest: 'd'.repeat(64),
    local: { layout: 0, scene: 0, teaser: true, sale: true },
    reason: '',
  }
  const promptWin = (text: string) =>
    ({ view: 'event', seed: { files: [], prompt: text, ratio: '1:1' } }) as unknown as DeskProps['win']

  it('本机预览后显眼提示未采用金额；改文案、修正为组合价重新解析后清除并正常自动填', async () => {
    mocks.quote.mockResolvedValue(quote)
    const { flush } = renderStart({ win: promptWin(TEXT) })
    fireEvent.click(screen.getByRole('button', { name: /本机预览清单/ }))
    await flush()
    expect(mocks.quote).toHaveBeenCalledTimes(1)
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.result).not.toHaveBeenCalled()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('有金额或标价没有自动写入')
    expect(alert.textContent).toContain('开售金额没说明是组合价还是单品价')
    expect(alert.textContent).toContain('本次未自动写入任何价格')
    expect(alert.textContent).toContain('可写「开售组合价 299 元」')
    expect(alert.textContent).not.toMatch(/已生效|已写入/)
    expect(document.body.textContent).toMatch(/已识别\s*预热和开售/)
    const before = screen.getAllByLabelText('组合价') as HTMLInputElement[]
    expect(before[0].checked).toBe(false)
    expect(before[1].checked).toBe(false)

    fireEvent.change(screen.getByLabelText('活动需求'), {
      target: { value: '预热不标价，开售礼盒价 299 元' },
    })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /本机预览清单/ }))
    await flush()
    expect(screen.queryByRole('alert')).toBeNull()
    const after = screen.getAllByLabelText('组合价') as HTMLInputElement[]
    expect(after[1].checked).toBe(true)
    expect((screen.getByLabelText('组合价（元）') as HTMLInputElement).value).toBe('299')
  })

  it('已有手填价时提示保留旧设置未自动改写，不宣称新价生效', async () => {
    mocks.quote.mockResolvedValue(quote)
    const { flush } = renderStart({ win: promptWin(TEXT) })
    const combos = screen.getAllByLabelText('组合价') as HTMLInputElement[]
    fireEvent.click(combos[1])
    const price = screen.getByLabelText('组合价（元）') as HTMLInputElement
    fireEvent.change(price, { target: { value: '399' } })
    fireEvent.click(screen.getByRole('button', { name: /本机预览清单/ }))
    await flush()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('已保留原有开售组合价 ¥399')
    expect(alert.textContent).toContain('本次未自动改写')
    expect(alert.textContent).toContain('复查')
    expect(alert.textContent).not.toContain('已生效')
    expect((screen.getByLabelText('组合价（元）') as HTMLInputElement).value).toBe('399')
    expect((screen.getAllByLabelText('组合价')[1] as HTMLInputElement).checked).toBe(true)
  })

  it('在线建议完成后同样提示未采用金额，改文案即清除且不新增无关请求', async () => {
    mocks.quote.mockResolvedValue({ ...quote, available: true, model: 'deepseek-flash', estimate: 0.01 })
    mocks.submit.mockResolvedValue({
      id: 'b'.repeat(32),
      status: 'succeeded',
      suggestion: quote.local,
      error: '',
      text: TEXT,
    })
    const { flush } = renderStart({ win: promptWin(TEXT) })
    fireEvent.click(screen.getByRole('button', { name: '在线建议' }))
    await screen.findByRole('dialog', { name: '核对在线解析' })
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('开售金额没说明是组合价还是单品价')
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(mocks.result).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('活动需求'), {
      target: { value: '预热不标价，开售组合价 299 元' },
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
