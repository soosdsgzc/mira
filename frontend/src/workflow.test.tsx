// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  renderHook,
  act,
} from '@testing-library/react'
import { api, StudioError, pathGuard, validateImage, type Task } from './api'
import { active, direction, payload, readState, Writer, useDocument, fromVersion } from './document'
import { loadProject, startOnHome, rememberView, type Startup, useStudio } from './studio'
import { taskStatus } from './Views'
import { Range, Select } from './ui'
import { ExportView, originalRepairFilename } from './Output'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})
describe('本机接口约束', () => {
  it.each([
    'https://example.org/file',
    '/api/v1/../env',
    '//host/api/v1/',
    '/api/v1/item?token=value',
  ])('拒绝未受控地址 %s', (url) => expect(() => pathGuard(url)).toThrow())
  it('允许受保护的项目文件', () =>
    expect(pathGuard('/api/v1/projects/p/assets/asset/file')).toContain('assets'))
  it('拒绝格式错误的服务响应', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"items":[{"name":4}]}')))
    await expect(api.projects()).rejects.toThrow('返回数据不完整')
  })
  it('保留预算拒绝的原因，不重复提交', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'BUDGET_EXCEEDED', message: '超出预算' } }), {
        status: 402,
      }),
    )
    vi.stubGlobal('fetch', fetch)
    await expect(api.submit('p', 'pipeline', {})).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('过滤无效图片与空文件', async () => {
    await expect(validateImage(new File([], 'empty.png'))).rejects.toThrow('为空')
    await expect(
      validateImage(new File(['abc'], 'image.svg', { type: 'image/svg+xml' })),
    ).rejects.toThrow('静态图片')
  })
})
describe('画布持久化', () => {
  it('合并连续编辑并保留其他应用状态', async () => {
    vi.useFakeTimers()
    const save = vi.spyOn(api, 'save').mockResolvedValue({ revision: 8, state: {} })
    const writer = new Writer('one', { revision: 7, state: { other: 'keep' } }, () => {})
    writer.queue(readState({ prompt: 'first' }))
    writer.queue(readState({ prompt: 'last' }))
    expect(writer.status).toBe('保存中')
    await vi.advanceTimersByTimeAsync(299)
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(save).toHaveBeenCalledWith('one', 7, {
      other: 'keep',
      studio: expect.objectContaining({ prompt: 'last' }),
    })
    expect(writer.status).toBe('已保存')
    expect(writer.pending).toBeUndefined()
  })
  it('等待上一次 revision 再写入后续编辑', async () => {
    vi.useFakeTimers()
    const save = vi
      .spyOn(api, 'save')
      .mockImplementation(async (_, base) => ({ revision: base + 1, state: {} }))
    const writer = new Writer('two', { revision: 0, state: {} }, () => {})
    writer.queue(readState({ zoom: 2 }))
    const first = writer.flush()
    writer.queue(readState({ zoom: 3 }))
    await writer.flush()
    await first
    expect(save.mock.calls.map((args) => args[1])).toEqual([0, 1])
  })
  it('冲突阻止覆盖，重开仍能找到本机草稿', async () => {
    vi.useFakeTimers()
    const save = vi
      .spyOn(api, 'save')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '冲突'))
    vi.spyOn(api, 'canvas').mockResolvedValue({ revision: 4, state: {} })
    const writer = new Writer('p', { revision: 2, state: {} }, () => {})
    writer.queue(readState({ zoom: 3 }))
    await writer.flush()
    expect(writer.status).toBe('版本冲突')
    const restore = new Writer('p', { revision: 4, state: {} }, () => {})
    expect(restore.current.zoom).toBe(3)
    await restore.flush()
    expect(save).toHaveBeenCalledOnce()
  })
  it('示例可撤销与重做，不产生项目数据', () => {
    const { result } = renderHook(() => useDocument('', { revision: 0, state: {} }))
    act(() => result.current.edit({ zoom: 2 }))
    act(() => result.current.undo())
    expect(result.current.doc.zoom).toBe(1)
    act(() => result.current.undo(true))
    expect(result.current.doc.zoom).toBe(2)
    expect(localStorage.length).toBe(0)
  })
})
describe('生成与任务队列', () => {
  it('按接口映射光向、参考图及精修，生成不附带导出授权', () => {
    const data = payload(
      readState({ ref: 'ref', mode: 'refine', angle: 315, power: 72 }),
      'a',
      'pipeline',
    )
    expect(data).toMatchObject({
      asset_id: 'a',
      reference_asset_id: 'ref',
      mode: 'refine',
      relight_direction: 'top-left',
      relight_intensity: 0.72,
    })
    expect(data).not.toHaveProperty('export')
    expect(direction(359)).toBe('top')
  })
  it('光影处理使用所选版本', () =>
    expect(payload(readState({}), 'a', 'relight_image', 'v2')).toMatchObject({ version_id: 'v2' }))
  it('请求暂停时仍需轮询', () => {
    const task = { status: 'running', pause_requested: true } as Task
    expect(active(task)).toBe(true)
    expect(taskStatus(task)).toBe('正在暂停')
    expect(active({ ...task, status: 'paused' })).toBe(false)
    expect(active({ ...task, status: 'new-state' })).toBe(true)
  })
})
const version = {
  id: 'v',
  kind: 'upscale',
  created_at: '2026-12-23',
  file_url: '/api/v1/images/1',
  is_current: true,
  width: 2048,
  height: 2048,
}
const startup = {
  id: 'p',
  open: vi.fn(),
  projects: [],
  seed: {
    catalog: {
      info: { id: 'p' },
      assets: [{ id: 'a', original_filename: 'test.png', preview_url: '/api/v1/test' }],
      layers: [],
      versions: [version],
      exports: [],
    },
    canvas: { revision: 0, state: {} },
    tasks: [],
  },
  service: {
    model: { mode: 'api', ready: true },
    channels: [{ key: '1:1', label: '主图', width: 800, height: 800 }],
  },
} as unknown as Startup
describe('界面确认', () => {
  it('云端提交必须先弹窗，关闭后没有任务', () => {
    const submit = vi.spyOn(api, 'submit')
    const { result } = renderHook(() => useStudio(startup))
    act(() => result.current.submit())
    expect(result.current.page).toBe('confirm')
    expect(result.current.confirm?.detail).toContain('AIHubMix')
    act(() => result.current.close())
    expect(submit).not.toHaveBeenCalled()
  })
  it('控件反馈真实数值', () => {
    const onChange = vi.fn()
    render(
      <>
        <Range label="强度" value={42} change={onChange} />
        <Select
          label="规格"
          value="1"
          items={[
            ['1', '一'],
            ['2', '二'],
          ]}
          change={onChange}
        />
      </>,
    )
    fireEvent.change(screen.getByLabelText('强度'), { target: { value: '68' } })
    expect(onChange).toHaveBeenCalledWith(68)
    fireEvent.change(screen.getByLabelText('规格'), { target: { value: '2' } })
    expect(onChange).toHaveBeenCalledWith('2')
  })
  it('命中文案不写文件，覆盖必须二次确认', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('test')))
    vi.spyOn(api, 'check')
      .mockResolvedValueOnce({ passed: false, hits: [{ term: '最佳', suggestion: '修改' }] })
      .mockResolvedValue({ passed: true, hits: [] })
    const write = vi
      .spyOn(api, 'export')
      .mockRejectedValue(new StudioError('OVERWRITE_CONFIRMATION_REQUIRED', '需要确认'))
    const { result } = renderHook(() => useStudio(startup))
    expect(result.current.b).toEqual(fromVersion(version, 1))
    render(<ExportView s={{ ...result.current, refresh: vi.fn() }} />)
    fireEvent.click(screen.getByText('检查文案'))
    await screen.findByText(/请修改命中的文案/)
    expect(write).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('检查文案'))
    fireEvent.click(await screen.findByText('确认导出 PNG'))
    await waitFor(() => expect(write).toHaveBeenCalledOnce())
    expect(write.mock.calls[0][4]).toBe(false)
    fireEvent.click(await screen.findByText('确认覆盖 1 个同名文件'))
    await waitFor(() => expect(write.mock.calls[1][4]).toBe(true))
  })
  it('已确认修复版本提供原尺寸下载，先过文案检查、人工确认，直接取版本字节不覆写画板导出', async () => {
    let holdFile = false
    let held: (() => void) | null = null
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      const url = String(args[0])
      if (holdFile && url.includes('/versions/rv/file')) {
        return await new Promise<Response>((resolve) => {
          held = () =>
            resolve(
              new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200 }),
            )
        })
      }
      return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const check = vi
      .spyOn(api, 'check')
      .mockResolvedValueOnce({ passed: false, hits: [{ term: '最佳', suggestion: '修改' }] })
      .mockResolvedValue({ passed: true, hits: [] })
    const write = vi.spyOn(api, 'export')
    const clicked: Array<{ href: string; download: string }> = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download })
    })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:orig') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const repairVersion = {
      ...version,
      id: 'rv',
      kind: 'repair',
      width: 887,
      height: 887,
      file_url: '/api/v1/projects/p/versions/rv/file',
      meta: { adapter: 'local_repair', mock: false, repair: { reference_asset_id: 'a' } },
    }
    const repairStartup = {
      ...startup,
      service: {
        ...startup.service,
        channels: [
          { key: '1:1', label: '主图', width: 800, height: 800 },
          { key: '3:4', label: '副图', width: 1080, height: 1440 },
        ],
      },
      seed: {
        ...startup.seed,
        catalog: {
          ...startup.seed.catalog,
          info: { id: 'p', name: '测试项目' },
          versions: [repairVersion],
        },
      },
    } as unknown as Startup
    const { result } = renderHook(() => useStudio(repairStartup))
    render(<ExportView s={{ ...result.current, refresh: vi.fn() }} />)
    await screen.findByText('原尺寸修复图 887 × 887')
    expect(screen.getByText(/不含后来画布的文案、光影及排版/)).toBeTruthy()
    const board34 = () => screen.getByRole('button', { name: /^3:4/ })
    const channel11 = () => screen.getByRole('button', { name: /^1:1/ })
    const originalButton = () => screen.getByRole('button', { name: /原尺寸修复图 887 × 887/ })
    fireEvent.click(board34())
    expect(board34().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(originalButton())
    expect(originalButton().getAttribute('aria-pressed')).toBe('true')
    expect(board34().getAttribute('aria-pressed')).toBe('false')
    expect(channel11().getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/已选原尺寸修复图 887 × 887/)).toBeTruthy()
    expect(screen.getByText(/当前选择原尺寸修复图/)).toBeTruthy()
    // Clicking back to a board channel selects that channel only and switches to board mode.
    fireEvent.click(board34())
    expect(originalButton().getAttribute('aria-pressed')).toBe('false')
    expect(board34().getAttribute('aria-pressed')).toBe('true')
    expect(channel11().getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/当前为画板导出/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '检查文案' })).toBeTruthy()
    // Board mode still supports multi-select.
    fireEvent.click(channel11())
    expect(board34().getAttribute('aria-pressed')).toBe('true')
    expect(channel11().getAttribute('aria-pressed')).toBe('true')
    // Selecting original again clears board selection; no double check marks.
    fireEvent.click(originalButton())
    expect(originalButton().getAttribute('aria-pressed')).toBe('true')
    expect(board34().getAttribute('aria-pressed')).toBe('false')
    expect(channel11().getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/已选原尺寸修复图 887 × 887/)).toBeTruthy()
    const fileCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/versions/rv/file')).length
    const initialFileCalls = fileCalls()
    fireEvent.click(screen.getByText('检查文案'))
    await screen.findByText(/请修改命中的文案/)
    expect(clicked).toHaveLength(0)
    expect(write).not.toHaveBeenCalled()
    expect(fileCalls()).toBe(initialFileCalls)
    await new Promise((resolve) => setTimeout(resolve, 0))
    fireEvent.click(screen.getByText('检查文案'))
    await screen.findByText('确认下载原尺寸修复图')
    expect(check).toHaveBeenLastCalledWith('p', 'rv', expect.any(Array))
    expect(clicked).toHaveLength(0)
    expect(fileCalls()).toBe(initialFileCalls)
    // Switching back from a board to original requires running the copy check again.
    holdFile = true
    fireEvent.click(screen.getByText('确认下载原尺寸修复图'))
    await waitFor(() => expect(held).toBeTruthy())
    expect(clicked).toHaveLength(0)
    expect(screen.queryByText('原尺寸修复图已开始下载')).toBeNull()
    expect(screen.queryByText('原尺寸修复图已保存')).toBeNull()
    held!()
    await waitFor(() => expect(clicked).toHaveLength(1))
    expect(clicked[0]).toEqual({
      href: 'blob:orig',
      download: '测试项目-原尺寸修复-887x887.png',
    })
    expect(fileCalls()).toBe(initialFileCalls + 1)
    expect(write).not.toHaveBeenCalled()
    await screen.findByText('原尺寸修复图已开始下载')
    expect(screen.getByText(/不含后来画布的文案、光影及排版/)).toBeTruthy()
  })
  it('原尺寸导出文件名处理长中文、连续点与表情，避免 Tauri 保存异常', () => {
    const long = '超长中文商品名称'.repeat(20) + '...//..😀🎉  杯'
    const name = originalRepairFilename(long, 887, 887)
    expect(name.startsWith('超长中文商品名称')).toBe(true)
    expect(name.endsWith('-原尺寸修复-887x887.png')).toBe(true)
    expect(name).not.toContain('..')
    expect(name).not.toContain('/')
    expect(name).not.toContain('\\')
    expect(name).not.toMatch(/[\p{Extended_Pictographic}]/u)
    expect(name.length).toBeLessThanOrEqual(40 + '-原尺寸修复-887x887.png'.length)
    expect(new TextEncoder().encode(name.slice(0, -4)).length).toBeLessThanOrEqual(210)
    expect(() => encodeURIComponent(name)).not.toThrow()
    expect(originalRepairFilename('..😀..', 120, 96)).toBe('商品图-原尺寸修复-120x96.png')
    expect(originalRepairFilename('', 1, 2)).toBe('商品图-原尺寸修复-1x2.png')
  })
})

describe('前端恢复与导航', () => {
  it('试拍直达链接打开首页后只消费一次，关掉试拍仍可刷新回首页', () => {
    const before = location.href,
      state = history.state
    try {
      history.replaceState({}, '', '/?home=trial&other=1')
      expect(startOnHome('saved')).toBe(true)
      rememberView(true, false)
      expect(new URL(location.href).searchParams.get('home')).toBe('')
      expect(startOnHome('saved')).toBe(true)
      rememberView(false, false)
      expect(location.search).toBe('?other=1')
      expect(startOnHome('saved')).toBe(false)
    } finally {
      history.replaceState(state, '', before)
    }
  })
  it('从首页进入画布后刷新仍停留画布，保留其他参数和页面状态', () => {
    const before = location.href,
      state = history.state
    try {
      history.replaceState({ source: 'share' }, '', '/?home&view=test#piece')
      expect(startOnHome('saved')).toBe(true)
      rememberView(false, false)
      expect(location.search + location.hash).toBe('?view=test#piece')
      expect(history.state.source).toBe('share')
      expect(startOnHome('saved')).toBe(false)
      expect(startOnHome('')).toBe(true)
      rememberView(false, true)
      expect(startOnHome('')).toBe(false)
      rememberView(true, true)
      expect(startOnHome('')).toBe(true)
    } finally {
      history.replaceState(state, '', before)
    }
  })
  it('仅失效项目回退，断线时保留重试路径', async () => {
    vi.spyOn(api, 'canvas').mockResolvedValue({ revision: 1, state: {} })
    vi.spyOn(api, 'tasks').mockResolvedValue([])
    vi.spyOn(api, 'catalog')
      .mockRejectedValueOnce(new StudioError('PROJECT_NOT_FOUND', '不存在'))
      .mockRejectedValueOnce(new StudioError('NOT_FOUND', '不存在', 404))
      .mockRejectedValueOnce(new StudioError('OFFLINE', '断线'))
    for (const id of ['missing', 'removed'])
      expect(await loadProject(id)).toMatchObject({
        id: '',
        missing: true,
        seed: { catalog: null },
      })
    await expect(loadProject('valid')).rejects.toThrow('断线')
  })
  it('接受带连字符的风格键，继续拒绝其他查询及路径穿越', () => {
    const path = '/api/v1/batch-jobs/test/consistency?style_key='
    expect(pathGuard(path + 'warm-2_a')).toBe(path + 'warm-2_a')
    for (const key of ['x&mode=1', '../x', 'x%2Fy', 'x?y'])
      expect(() => pathGuard(path + key)).toThrow('文件地址无效')
  })
  it.each(['{', 'null', '{}', '{"base":1,"doc":{"zoom":0}}'])(
    '清理损坏草稿 %s 后仍可编辑和保存',
    async (bad) => {
      localStorage.setItem('studio.draft.p', bad)
      const writer = new Writer(
        'p',
        { revision: 3, state: { studio: { prompt: '服务端' } } },
        () => {},
      )
      expect(writer.status).toBe('已保存')
      expect(writer.current.prompt).toBe('服务端')
      expect(localStorage.getItem('studio.draft.p')).toBeNull()
      vi.spyOn(api, 'save').mockResolvedValue({ revision: 4, state: {} })
      writer.queue({ ...writer.current, prompt: '新内容' })
      await writer.flush()
      expect(writer.status).toBe('已保存')
    },
  )
  it('刷新前同步备份，页面隐藏时立即写入，服务器收到相同内容时不再提示冲突', async () => {
    const save = vi.spyOn(api, 'save').mockResolvedValue({ revision: 2, state: {} })
    const { result } = renderHook(() => useDocument('p', { revision: 1, state: {} }))
    act(() => result.current.edit({ prompt: '窗光' }))
    const backup = localStorage.getItem('studio.draft.p')!
    expect(JSON.parse(backup).doc.prompt).toBe('窗光')
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(save).toHaveBeenCalledOnce()
    localStorage.setItem('studio.draft.p', backup)
    const reopened = new Writer(
      'p',
      { revision: 2, state: { studio: result.current.doc } },
      () => {},
    )
    expect(reopened.status).toBe('已保存')
    expect(reopened.pending).toBeUndefined()
  })
  it('画布按字节数启用小请求 keepalive，较大内容走常规请求', async () => {
    const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response('{"revision":2,"state":{}}'),
    )
    vi.stubGlobal('fetch', send)
    await api.save('p', 1, { note: '短' })
    await api.save('p', 2, { note: '画'.repeat(23000) })
    expect(send.mock.calls.map(([, request]) => request.keepalive)).toEqual([true, false])
  })
  it('冲突选择服务端版本时才读取，替换画布并清除旧撤销栈，新编辑继承服务端版本', async () => {
    const save = vi
      .spyOn(api, 'save')
      .mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '冲突'))
      .mockResolvedValue({ revision: 7, state: {} })
    const latest = vi
      .spyOn(api, 'canvas')
      .mockResolvedValue({ revision: 6, state: { other: true, studio: { prompt: '服务端更新' } } })
    const { result } = renderHook(() => useDocument('p', { revision: 1, state: {} }))
    act(() => result.current.edit({ prompt: '本机草稿' }))
    await act(async () => result.current.writer.flush())
    expect(latest).not.toHaveBeenCalled()
    expect(result.current.status).toBe('版本冲突')
    await act(async () => result.current.resolveConflict(false))
    expect(latest).toHaveBeenCalledOnce()
    expect(result.current.doc.prompt).toBe('服务端更新')
    expect(result.current.status).toBe('已保存')
    expect(result.current.canUndo).toBe(false)
    expect(localStorage.getItem('studio.draft.p')).toBeNull()
    act(() => result.current.edit({ zoom: 2 }))
    await act(async () => result.current.writer.flush())
    expect(save).toHaveBeenLastCalledWith('p', 6, expect.objectContaining({ other: true }))
  })
  it.each(['mask', 'assets', 'boards'] as const)('从首页进入 %s 后关闭回到画布', (view) => {
    const { result } = renderHook(() => useStudio({ ...startup, startAtHome: true }))
    act(() => result.current.setPage(view))
    expect(result.current.home).toBeNull()
    expect(result.current.page).toBe(view)
    act(() => result.current.close())
    expect(result.current.page).toBeNull()
  })
})

it('一个窗口完成保存时不会清掉另一个窗口刚刚写入的新草稿', async () => {
  vi.useFakeTimers()
  vi.spyOn(api, 'save').mockResolvedValue({ revision: 2, state: {} })
  const a = new Writer('p', { revision: 1, state: {} }, () => {})
  const b = new Writer('p', { revision: 1, state: {} }, () => {})
  a.queue(readState({ prompt: '先提交的内容' }))
  const done = a.flush()
  b.queue(readState({ prompt: '另一窗口的新草稿' }))
  await done
  expect(JSON.parse(localStorage.getItem('studio.draft.p')!).doc.prompt).toBe('另一窗口的新草稿')
})
