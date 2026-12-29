// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { download } from './api'
import { batchApi } from './batch'
import {
  stage,
  toolApi,
  type Plan,
  type RecentTool,
  type Seed,
  type Shot,
  type ToolTask,
} from './desk'
import type { DeskProps } from './DeskWindows'
import Toolbox from './Toolbox'
import { defaultsFor } from './ToolSettings'

vi.mock('./api', async (origin) => ({
  ...(await origin<typeof import('./api')>()),
  download: vi.fn(async () => '已开始下载'),
}))
vi.mock('./desk', async (origin) => ({
  ...(await origin<typeof import('./desk')>()),
  stage: vi.fn(),
}))

const taskId = 'a'.repeat(32)
const keyFor = (name: string) => {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash.toString(16).padStart(8, '0').repeat(8).slice(0, 64)
}
const files = () => [
  new File(['ONE'], '包装1.png', { type: 'image/png' }),
  new File(['TWO'], '包装2.png', { type: 'image/png' }),
  new File(['THREE'], '包装3.png', { type: 'image/png' }),
]
const plan: Plan = { ...defaultsFor('convert', '1:1'), format: 'webp' }

function makeTask(
  status: ToolTask['data']['status'],
  ready: number[],
  opts: {
    done?: number
    error?: string
    revision?: number
    id?: string
    files?: Record<number, Partial<Shot>>
  } = {},
): ToolTask {
  const shots: Shot[] = [0, 1, 2].map((i) => ({
    index: i,
    source: i,
    width: 800,
    height: 800,
    name: `包装${i + 1}.webp`,
    ext: 'webp',
    ...(ready.includes(i) ? { size: 100 + i } : {}),
    ...(opts.files?.[i] ?? {}),
  }))
  return {
    id: opts.id ?? taskId,
    revision: opts.revision ?? 1,
    updated: 'now',
    data: {
      plan,
      status,
      files: shots,
      done: opts.done ?? shots.filter((f) => !!f.size).length,
      error: opts.error ?? '',
    },
  }
}

const defaultResult = async (_id: string, index?: number) =>
  new Blob([index === undefined ? 'ARCHIVE' : 'IMG-' + index], {
    type: index === undefined ? 'application/zip' : 'image/webp',
  })


async function openToolbox(
  task: ToolTask,
  opts: {
    get?: () => Promise<ToolTask>
    result?: (id: string, index?: number) => Promise<Blob>
    stop?: () => Promise<{ stopping: boolean }>
    resume?: (task: ToolTask) => Promise<ToolTask>
    fake?: boolean
  } = {},
) {
  if (opts.fake) vi.useFakeTimers()
  const get = vi.spyOn(toolApi, 'get').mockImplementation(opts.get ?? (async () => task))
  const stop = vi.spyOn(toolApi, 'stop').mockImplementation(opts.stop ?? (async () => ({ stopping: true })))
  const resume = vi.spyOn(toolApi, 'resume').mockImplementation(opts.resume ?? (async () => task))
  const result = vi
    .spyOn(toolApi, 'result')
    .mockImplementation(opts.result ?? defaultResult)
  const start = vi.spyOn(toolApi, 'start').mockResolvedValue(task)
  const preview = vi.spyOn(toolApi, 'preview').mockImplementation(async (p, index) => {
    const outputs = p.sources.map((s, i) => ({
      index: i,
      source: i,
      width: 800,
      height: 800,
      name:
        s.name.replace(/\.[^.]+$/, '') +
        '.' +
        (p.format === 'keep' ? 'png' : p.format),
      ext: (p.format === 'jpg' ? 'jpg' : p.format === 'webp' ? 'webp' : 'png') as
        | 'jpg'
        | 'png'
        | 'webp',
    }))
    return { files: outputs, index: Math.min(index, Math.max(0, outputs.length - 1)), preview: 'QQ==' }
  })
  const s = { showWork: vi.fn(), openBatch: vi.fn(), toastFor: vi.fn() } as unknown as DeskProps['s']
  const canvas = vi.fn(async (seed: Seed) => {
    void seed
    return undefined
  })
  const close = vi.fn()
  render(
    <Toolbox
      s={s}
      win={{ view: 'tools', seed: { files: files(), prompt: '原说明', ratio: '1:1' } }}
      close={close}
      canvas={canvas}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: '格式转换' }))
  fireEvent.click(screen.getByRole('button', { name: 'WebP' }))
  if (opts.fake) {
    for (let i = 0; i < 4 && !screen.queryByRole('button', { name: '确认处理 3 张' }); i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
    }
    fireEvent.click(screen.getByRole('button', { name: '确认处理 3 张' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const dialog = screen.getByRole('dialog', { name: '图片处理结果' })
    return {
      s,
      canvas,
      close,
      preview,
      start,
      get,
      result,
      stop,
      resume,
      dialog: within(dialog),
    }
  }
  fireEvent.click(await screen.findByRole('button', { name: '确认处理 3 张' }, { timeout: 3000 }))
  const dialog = await screen.findByRole('dialog', { name: '图片处理结果' }, { timeout: 2000 })
  return {
    s,
    canvas,
    close,
    preview,
    start,
    get,
    result,
    stop,
    resume,
    dialog: within(dialog),
  }
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  HTMLElement.prototype.scrollIntoView ??= vi.fn()
  URL.createObjectURL = vi.fn(() => 'blob:toolbox')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(download).mockClear()
  vi.mocked(download).mockResolvedValue('已开始下载')
  vi.mocked(stage).mockImplementation(async (file: File) => ({
    key: keyFor(file.name),
    width: 800,
    height: 800,
    size: file.size || 10,
    mime: 'image/png',
  }))
  vi.spyOn(batchApi, 'brandKit').mockResolvedValue({ logo_url: null } as never)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
})

describe('工具输出：处理中、完成与部分下载', () => {
  it('处理中禁用整包并显示进度，可单张下载；全部完成后才下载完整 ZIP', async () => {
    const running = makeTask('running', [0], { done: 1 })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3, revision: 2 })
    const x = await openToolbox(running, { get: async () => finished })
    expect(x.start).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'convert', format: 'webp' }),
      expect.stringMatching(/^[0-9a-f]{32}$/),
    )
    const progress = x.dialog.getByRole('button', { name: '处理中 1/3' }) as HTMLButtonElement
    expect(progress.disabled).toBe(true)
    fireEvent.click(progress)
    expect(x.result.mock.calls.filter(([, i]) => i === undefined)).toHaveLength(0)
    expect(x.dialog.queryByText(/成图已保存在本机/)).toBeNull()
    expect(x.dialog.getByText(/可逐张下载/)).toBeTruthy()
    fireEvent.click(x.dialog.getByRole('button', { name: '下载 包装1.webp' }))
    await waitFor(() => expect(vi.mocked(download)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(download).mock.calls[0][1]).toBe('包装1.webp')
    const zip = await x.dialog.findByRole('button', { name: '下载 ZIP · 3' }, { timeout: 2000 })
    expect((zip as HTMLButtonElement).disabled).toBe(false)
    expect(x.dialog.getByText(/全部 3 张成图已保存在本机/)).toBeTruthy()
    fireEvent.click(zip)
    await waitFor(() =>
      expect(x.result.mock.calls.filter(([, i]) => i === undefined)).toHaveLength(1),
    )
    await waitFor(() => expect(vi.mocked(download)).toHaveBeenCalledTimes(2))
    const zipCall = vi.mocked(download).mock.calls.at(-1)!
    expect(zipCall[1]).toMatch(/\.zip$/)
    expect(await (zipCall[0] as Blob).text()).toBe('ARCHIVE')
  })

  it('停止中仍显示进度并禁用整包；停止后只可下部分并保留继续与已完成数/总数', async () => {
    const running = makeTask('running', [0], { done: 1 })
    const cancelled = makeTask('cancelled', [0], {
      done: 1,
      error: '已停止处理，已完成的文件仍可取回。',
    })
    const x = await openToolbox(running, {
      get: async () => cancelled,
      stop: async () => ({ stopping: true }),
    })
    fireEvent.click(x.dialog.getByRole('button', { name: '停止处理' }))
    await waitFor(() => expect(x.stop).toHaveBeenCalledWith(taskId))
    expect(await x.dialog.findByRole('button', { name: '正在停止…' })).toBeTruthy()
    const heading = await x.dialog.findByRole('heading', { name: '已停止' }, { timeout: 1500 })
    expect(heading).toBeTruthy()
    expect(x.dialog.getByText(/已停止处理/)).toBeTruthy()
    expect(x.dialog.getByRole('button', { name: '继续未完成项' })).toBeTruthy()
    const partial = x.dialog.getByRole('button', { name: '下载部分 ZIP · 1/3' }) as HTMLButtonElement
    expect(partial.disabled).toBe(false)
    expect(x.dialog.getByText(/仅已完成 1\/3 张可下载/)).toBeTruthy()
    expect(x.dialog.queryByText(/成图已保存在本机/)).toBeNull()
    fireEvent.click(partial)
    await waitFor(() =>
      expect(x.result.mock.calls.filter(([, i]) => i === undefined)).toHaveLength(1),
    )
    await waitFor(() => expect(vi.mocked(download)).toHaveBeenCalledTimes(1))
  })

  it('失败与停止区分，无可用成图时整包禁用，继续后按实际可用数量显示进度', async () => {
    const failed = makeTask('failed', [], {
      done: 0,
      error: '无法处理此图，请检查原图和剩余空间',
      files: [{ error: '无法处理此图，请检查原图和剩余空间' }],
    })
    const fail = await openToolbox(failed, { get: async () => failed })
    expect(fail.dialog.getByRole('heading', { name: '处理失败' })).toBeTruthy()
    expect(fail.dialog.getAllByText(/无法处理此图/).length).toBeGreaterThan(0)
    expect(fail.dialog.getByRole('button', { name: '继续未完成项' })).toBeTruthy()
    const noZip = fail.dialog.getByRole('button', { name: '下载 ZIP' }) as HTMLButtonElement
    expect(noZip.disabled).toBe(true)
    expect(fail.dialog.getByText(/处理失败，还没有可下载的成图/)).toBeTruthy()
    expect(fail.dialog.queryByText(/部分完成|成图已保存在本机/)).toBeNull()
    cleanup()

    const partial = makeTask('partial', [0], {
      done: 1,
      files: { 1: { error: '无法处理此图' } },
    })
    const resumed = makeTask('running', [0, 1], { done: 1, revision: 2 })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3, revision: 3 })
    let release!: (task: ToolTask) => void
    let calls = 0
    const get = vi.fn(() => {
      calls++
      if (calls === 1) return new Promise<ToolTask>((resolve) => (release = resolve))
      return Promise.resolve(finished)
    })
    const x = await openToolbox(partial, {
      get,
      resume: async () => resumed,
    })
    expect(x.dialog.getByRole('heading', { name: '部分完成' })).toBeTruthy()
    expect(x.dialog.getByText(/仅已完成 1\/3 张可下载/)).toBeTruthy()
    fireEvent.click(x.dialog.getByRole('button', { name: '继续未完成项' }))
    await waitFor(() => expect(x.resume).toHaveBeenCalledWith(expect.objectContaining({ id: taskId })))
    const progress = await x.dialog.findByRole('button', { name: '处理中 2/3' }, { timeout: 1500 })
    expect((progress as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(get).toHaveBeenCalled())
    await act(async () => release(finished))
    expect(
      await x.dialog.findByRole('button', { name: '下载 ZIP · 3' }, { timeout: 2000 }),
    ).toBeTruthy()
  })

  it('另一窗口恢复任务后以实际可用数量为准，重新轮询到全部完成', async () => {
    const stopped = makeTask('cancelled', [0], {
      done: 1,
      error: '已停止处理，已完成的文件仍可取回。',
    })
    const resumed = makeTask('running', [0, 1], { done: 1, revision: 2 })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3, revision: 2 })
    const get = vi
      .fn<() => Promise<ToolTask>>()
      .mockResolvedValueOnce(resumed)
      .mockResolvedValue(finished)
    const x = await openToolbox(stopped, { get })
    expect(x.dialog.getByRole('button', { name: '下载部分 ZIP · 1/3' })).toBeTruthy()
    expect(
      await x.dialog.findByRole('button', { name: '处理中 2/3' }, { timeout: 3500 }),
    ).toBeTruthy()
    expect(
      await x.dialog.findByRole('button', { name: '下载 ZIP · 3' }, { timeout: 2000 }),
    ).toBeTruthy()
  })

  it('重复点击整包只请求一次，异常有明确反馈且可重试', async () => {
    const task = makeTask('succeeded', [0, 1, 2], { done: 3 })
    let archiveCalls = 0
    let fail = false
    let release!: (blob: Blob) => void
    const x = await openToolbox(task, {
      result: (_id, index) => {
        if (index !== undefined) return Promise.resolve(new Blob(['IMG-' + index], { type: 'image/webp' }))
        archiveCalls++
        if (fail) return Promise.reject(new Error('打包失败'))
        return new Promise<Blob>((resolve) => (release = resolve))
      },
    })
    const zip = await x.dialog.findByRole('button', { name: '下载 ZIP · 3' })
    fireEvent.click(zip)
    fireEvent.click(zip)
    expect(archiveCalls).toBe(1)
    expect(vi.mocked(download)).not.toHaveBeenCalled()
    await act(async () => release(new Blob(['ARCHIVE'], { type: 'application/zip' })))
    await waitFor(() => expect(vi.mocked(download)).toHaveBeenCalledTimes(1))
    fail = true
    await waitFor(() =>
      expect((x.dialog.getByRole('button', { name: '下载 ZIP · 3' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(x.dialog.getByRole('button', { name: '下载 ZIP · 3' }))
    await waitFor(() => expect(x.dialog.getByText('打包失败')).toBeTruthy())
    expect(vi.mocked(download)).toHaveBeenCalledTimes(1)
    expect(x.dialog.getByRole('alert')).toBeTruthy()
  })
})

describe('工具输出：有限复查、恢复检测与并发保护', () => {
  it('停止/失败后自动复查有限，焦点/可见/刷新状态可恢复，临时失败可重试且不并发', async () => {
    const failed = makeTask('failed', [], { done: 0, error: '处理失败' })
    const running = makeTask('running', [0], { done: 1, revision: 2, error: '' })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3, revision: 3 })
    let response = failed
    let active = 0
    let maxActive = 0
    let gate: Promise<ToolTask> | null = null
    const get = vi.fn(async () => {
      active++
      maxActive = Math.max(maxActive, active)
      try {
        if (gate) {
          const v = await gate
          gate = null
          return v
        }
        return response
      } finally {
        active--
      }
    })
    const x = await openToolbox(failed, { get, fake: true })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })
    expect(get).toHaveBeenCalledTimes(2)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(3)

    let release!: (v: ToolTask) => void
    gate = new Promise<ToolTask>((resolve) => {
      release = resolve
    })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(4)
    fireEvent.click(x.dialog.getByRole('button', { name: '刷新状态' }))
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(4)
    expect(active).toBe(1)
    await act(async () => {
      release(failed)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(4)
    expect(maxActive).toBe(1)

    get.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(5)
    expect(x.dialog.getByText(/正在重新连接/)).toBeTruthy()

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(5)

    response = running
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(get).toHaveBeenCalledTimes(6)
    expect(x.dialog.getByRole('button', { name: '处理中 1/3' })).toBeTruthy()
    expect(x.dialog.queryByText(/正在重新连接/)).toBeNull()

    response = finished
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(get).toHaveBeenCalledTimes(7)
    expect(x.dialog.getByRole('button', { name: '下载 ZIP · 3' })).toBeTruthy()
  })

  it('刷新更新不会抢走用户选中的可用图，只在所选图不可用时切到首张可用', async () => {
    const stopped = makeTask('cancelled', [1, 2], {
      done: 2,
      error: '已停止处理，已完成的文件仍可取回。',
    })
    let response = makeTask('cancelled', [1, 2], {
      done: 2,
      revision: 2,
      error: '已停止处理，已完成的文件仍可取回。',
    })
    const get = vi.fn(async () => response)
    const x = await openToolbox(stopped, { get, fake: true })
    const dialog = screen.getByRole('dialog', { name: '图片处理结果' })
    const picks = () => Array.from(dialog.querySelectorAll<HTMLButtonElement>('.mt-file-pick'))
    const caption = () => dialog.querySelector('.mt-caption strong')?.textContent
    expect(picks()[1].getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(picks()[2])
    expect(picks()[2].getAttribute('aria-pressed')).toBe('true')
    expect(caption()).toBe('包装3.webp')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1900)
    })
    expect(get).toHaveBeenCalledTimes(1)
    expect(picks()[2].getAttribute('aria-pressed')).toBe('true')
    expect(picks()[1].getAttribute('aria-pressed')).toBe('false')
    expect(caption()).toBe('包装3.webp')

    response = makeTask('cancelled', [1], {
      done: 1,
      revision: 3,
      error: '已停止处理，已完成的文件仍可取回。',
      files: { 2: { error: '此图不可用' } },
    })
    fireEvent.click(x.dialog.getByRole('button', { name: '刷新状态' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(picks()[1].getAttribute('aria-pressed')).toBe('true')
    expect(picks()[2].getAttribute('aria-pressed')).toBe('false')
    expect(caption()).toBe('包装2.webp')
  })

  it('继续时取消旧的停止复查，旧请求晚到不回写且不并发新轮询', async () => {
    const stopped = makeTask('cancelled', [0], {
      done: 1,
      error: '已停止处理，已完成的文件仍可取回。',
    })
    const resumed = makeTask('running', [0, 1], { done: 1, revision: 2, error: '' })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3, revision: 3 })
    const x = await openToolbox(stopped, {
      get: async () => stopped,
      resume: async () => resumed,
      fake: true,
    })
    let releaseOld!: (v: ToolTask) => void
    x.get.mockImplementationOnce(
      () =>
        new Promise<ToolTask>((resolve) => {
          releaseOld = resolve
        }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1800)
    })
    expect(x.get).toHaveBeenCalledTimes(1)

    fireEvent.click(x.dialog.getByRole('button', { name: '继续未完成项' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(x.resume).toHaveBeenCalledTimes(1)
    expect(x.dialog.getByRole('button', { name: '处理中 2/3' })).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(x.get).toHaveBeenCalledTimes(1)

    await act(async () => {
      releaseOld(stopped)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(x.get).toHaveBeenCalledTimes(1)
    expect(x.dialog.getByRole('button', { name: '处理中 2/3' })).toBeTruthy()

    x.get.mockResolvedValueOnce(finished)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(x.get).toHaveBeenCalledTimes(2)
    expect(x.dialog.getByRole('button', { name: '下载 ZIP · 3' })).toBeTruthy()
  })

  it('切换历史记录会重建结果视图，旧任务晚到请求不回写也不影响新记录', async () => {
    const oldTask = makeTask('running', [0], { done: 1 })
    const otherId = 'b'.repeat(32)
    const nextTask = makeTask('succeeded', [0, 1, 2], { done: 3, id: otherId })
    const recent: RecentTool = {
      id: otherId,
      updated: 'now',
      name: '另一批包装',
      tool: 'convert',
      count: 3,
      done: 3,
      status: 'succeeded',
    }
    const tasks = vi.spyOn(toolApi, 'tasks').mockResolvedValue([recent])
    const x = await openToolbox(oldTask, { fake: true })
    let releaseOld!: (v: ToolTask) => void
    x.get.mockImplementationOnce(
      () =>
        new Promise<ToolTask>((resolve) => {
          releaseOld = resolve
        }),
    )
    x.get.mockImplementation(async (id) => (id === otherId ? nextTask : oldTask))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(x.get).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /处理记录/ }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(tasks).toHaveBeenCalledTimes(1)
    const history = screen.getByRole('dialog', { name: '本机处理记录' })
    fireEvent.click(within(history).getByRole('button', { name: /另一批包装/ }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const current = () => within(screen.getByRole('dialog', { name: '图片处理结果' }))
    expect(x.get).toHaveBeenCalledTimes(2)
    expect(current().getByRole('heading', { name: '已完成' })).toBeTruthy()
    expect(current().getByRole('button', { name: '下载 ZIP · 3' })).toBeTruthy()

    await act(async () => {
      releaseOld(makeTask('cancelled', [0], { done: 1, error: '旧任务已停止' }))
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(20000)
    })
    expect(x.get).toHaveBeenCalledTimes(2)
    expect(current().getByRole('heading', { name: '已完成' })).toBeTruthy()
    expect(current().getByRole('button', { name: '下载 ZIP · 3' })).toBeTruthy()
    expect(current().queryByRole('button', { name: /处理中/ })).toBeNull()
  })

  it('关闭结果窗口会取消计时器与旧请求，晚到响应不回写', async () => {
    const running = makeTask('running', [0], { done: 1 })
    const finished = makeTask('succeeded', [0, 1, 2], { done: 3 })
    const x = await openToolbox(running, { fake: true })
    let release!: (v: ToolTask) => void
    x.get.mockImplementationOnce(
      () =>
        new Promise<ToolTask>((resolve) => {
          release = resolve
        }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(x.get).toHaveBeenCalledTimes(1)
    fireEvent.click(x.dialog.getByRole('button', { name: '返回工具箱' }))
    expect(screen.queryByRole('dialog', { name: '图片处理结果' })).toBeNull()
    await act(async () => {
      release(finished)
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(20000)
    })
    expect(x.get).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '图片处理结果' })).toBeNull()
  })
})

describe('工具输出：切换图片后继续使用当前图', () => {
  it('带入画布、带入批量与接着处理这张都使用切换后的成图', async () => {
    const task = makeTask('succeeded', [0, 1, 2], { done: 3 })
    let releaseSecond!: (blob: Blob) => void
    const x = await openToolbox(task, {
      result: (_id, index) => {
        if (index === 0) return Promise.resolve(new Blob(['FIRST'], { type: 'image/webp' }))
        if (index === 1) return new Promise<Blob>((resolve) => (releaseSecond = resolve))
        return Promise.resolve(new Blob(['IMG-' + index], { type: 'image/webp' }))
      },
    })
    const canvas = x.dialog.getByRole('button', { name: /带入画布/ }) as HTMLButtonElement
    await waitFor(() => expect(canvas.disabled).toBe(false))
    const picks = screen
      .getByRole('dialog', { name: '图片处理结果' })
      .querySelectorAll<HTMLButtonElement>('.mt-file-pick')
    fireEvent.click(picks[1])
    expect(canvas.disabled).toBe(true)
    fireEvent.click(canvas)
    expect(x.canvas).not.toHaveBeenCalled()
    await act(async () => releaseSecond(new Blob(['SECOND'], { type: 'image/webp' })))
    await waitFor(() => expect(canvas.disabled).toBe(false))
    fireEvent.click(canvas)
    await waitFor(() => expect(x.canvas).toHaveBeenCalledTimes(1))
    const next = x.canvas.mock.calls[0][0]
    expect(next.files[0].name).toBe('包装2.webp')
    expect(await next.files[0].text()).toBe('SECOND')
    await waitFor(() =>
      expect((x.dialog.getByRole('button', { name: /带入批量/ }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(x.dialog.getByRole('button', { name: /带入批量/ }))
    await waitFor(() => expect(x.s.openBatch).toHaveBeenCalledTimes(1))
    const batch = (
      x.s.openBatch as unknown as { mock: { calls: Array<[string, { files: File[] }]> } }
    ).mock.calls[0][1]
    expect(batch.files[0].name).toBe('包装2.webp')
    expect(await batch.files[0].text()).toBe('SECOND')
    await waitFor(() =>
      expect((x.dialog.getByRole('button', { name: '接着处理这张' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(x.dialog.getByRole('button', { name: '接着处理这张' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片处理结果' })).toBeNull())
    await waitFor(() => {
      const last = x.preview.mock.calls.at(-1)!
      expect(last[0].sources).toHaveLength(1)
      expect(last[0].sources[0].name).toBe('包装2.webp')
      expect(last[0].sources[0].key).toBe(keyFor('包装2.webp'))
    })
  })
})
