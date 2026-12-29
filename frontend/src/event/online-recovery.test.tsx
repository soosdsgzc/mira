// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { StudioError } from '../api'
import type { DeskProps } from '../DeskWindows'
import type { Run } from './Parts'
import { Start } from './Setup'

const mocks = vi.hoisted(() => ({
  quote: vi.fn(),
  submit: vi.fn(),
  result: vi.fn(),
}))
vi.mock('./api', async (origin) => {
  const actual = await origin<typeof import('./api')>()
  return {
    ...actual,
    events: {
      ...actual.events,
      quote: mocks.quote,
      submit: mocks.submit,
      result: mocks.result,
    },
  }
})

const TEXT = '暖白礼盒，开售 299 元'
const ID = 'b'.repeat(32)
const QUOTE = {
  model: 'deepseek-flash',
  available: true,
  estimate: 0.01,
  digest: 'a'.repeat(64),
  local: { layout: 0, scene: 0, teaser: true, sale: true },
  reason: '',
}
const SUCCESS = {
  id: ID,
  status: 'succeeded',
  suggestion: { layout: 0, scene: 0, teaser: true, sale: true },
  error: '',
  text: TEXT,
}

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
  localStorage.clear()
  mocks.quote.mockReset().mockResolvedValue(QUOTE)
  mocks.submit.mockReset()
  mocks.result.mockReset()
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.clearAllMocks()
})

function setup() {
  const errors: unknown[] = []
  const tasks: Promise<void>[] = []
  const run: Run = (fn) => {
    const task = fn().catch((error) => {
      errors.push(error)
    })
    tasks.push(task)
  }
  const flush = () =>
    (async () => {
      for (let i = 0; i < 6; i++) {
        const pending = tasks.splice(0)
        if (pending.length) await Promise.all(pending)
        await Promise.resolve()
      }
    })()
  render(
    <Start
      win={{ view: 'event' } as DeskProps['win']}
      close={vi.fn()}
      run={run}
      open={vi.fn(async () => {})}
      create={vi.fn(async () => {})}
      options={[]}
      recent={[]}
      reload={vi.fn(async () => {})}
    />,
  )
  fireEvent.change(screen.getByLabelText('活动需求'), { target: { value: TEXT } })
  return { flush, errors }
}

async function openConfirm() {
  fireEvent.click(screen.getByRole('button', { name: '在线建议' }))
  await screen.findByRole('dialog', { name: '核对在线解析' })
}

describe('活动在线解析长任务防重复', () => {
  it('提交响应丢失后再次确认只按同一编号查询，不重复提交', async () => {
    const { flush } = setup()
    await openConfirm()
    let ticket = ''
    mocks.submit.mockImplementation(async (_text: string, _q: unknown, id: string) => {
      ticket = id
      throw new StudioError('OFFLINE', '连接中断')
    })
    mocks.result.mockImplementation(async (id: string) => {
      expect(id).toBe(ticket)
      return SUCCESS
    })
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(ticket).toMatch(/^[a-f0-9]{32}$/)
    expect(localStorage.getItem('mira-event-order')).toBe(ticket)

    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(mocks.result).toHaveBeenCalledWith(ticket)
    expect(localStorage.getItem('mira-event-order')).toBeNull()
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '核对在线解析' })).toBeNull(),
    )
  })

  it('查询明确 404 时沿用原请求编号重试，不生成第二个编号', async () => {
    const { flush } = setup()
    await openConfirm()
    const ids: string[] = []
    mocks.submit.mockImplementationOnce(async (_text: string, _q: unknown, id: string) => {
      ids.push(id)
      throw new StudioError('OFFLINE', '连接中断')
    })
    mocks.result.mockRejectedValueOnce(new StudioError('NOT_FOUND', '没有找到该解析', 404))
    mocks.submit.mockImplementationOnce(async (_text: string, _q: unknown, id: string) => {
      ids.push(id)
      return SUCCESS
    })
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
    expect(mocks.result).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('mira-event-order')).toBeNull()
  })

  it('查询网络失败时保留编号与确认弹窗，不自动重发', async () => {
    const { flush } = setup()
    await openConfirm()
    let ticket = ''
    mocks.submit.mockImplementationOnce(async (_text: string, _q: unknown, id: string) => {
      ticket = id
      throw new StudioError('OFFLINE', '连接中断')
    })
    mocks.result.mockRejectedValueOnce(new StudioError('OFFLINE', '仍然无法连接'))
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '确认发送一次' }))
    await flush()
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(mocks.result).toHaveBeenCalledWith(ticket)
    expect(localStorage.getItem('mira-event-order')).toBe(ticket)
    expect(screen.getByRole('dialog', { name: '核对在线解析' })).toBeTruthy()
  })
})
