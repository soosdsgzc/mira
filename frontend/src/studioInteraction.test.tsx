// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { Composer } from './Canvas'
import { ChatDock } from './Conversation'
import { Properties, Overlay } from './Layers'
import { Light } from './Inspector'
import { Gallery } from './Gallery'
import { EditorRoom } from './EditorRoom'
import { Views } from './Views'
import { Home } from './Home'
import { ExportView } from './Output'
import { Modal } from './ui'
import { shortcutContext } from './studio'
import { returnWindow, withCatalogOrigin, type DeskWindow } from './desk'
import { readState, samples } from './document'
import { blank, defaultBoard } from './recipe'
import { initialLayers } from './layout'
import type { Studio, Startup } from './studio'
import { useStudio } from './studio'
import { api } from './api'
import DeskWindows from './DeskWindows'

const artState = vi.hoisted(() => ({
  merged: true,
  error: '',
  strokes: [] as { tool: string; size: number; points: number[] }[],
}))

vi.mock('./Artwork', async () => {
  const { blank: base, defaultBoard: board } = await import('./recipe')
  const boards = {
    '1:1': board,
    '9:16': board,
    '3:4': board,
    '16:9': board,
  }
  return {
    useArtwork: () => ({
      merged: artState.merged,
      error: artState.error || undefined,
      recipe: { ...base, boards, strokes: artState.strokes },
      base: null,
      masks: null,
      original: null,
      source: null,
      layer: null,
      reference: null,
      candidates: [],
      style: { texts: [] },
      hideLight: false,
    }),
    useImage: () => ({ image: null }),
    Print: () => null,
    Pixels: () => null,
    boardPixels: () => ({}),
    renderPNG: async () => new Blob(),
  }
})

vi.mock('./loft/LoftApp', async () => {
  const React = await import('react')
  return {
    default: ({ close }: { close?: () => void }) =>
      React.createElement(
        'button',
        { type: 'button', onClick: () => close?.() },
        '返回工作区测试',
      ),
  }
})

vi.mock('./PricingWorkspace', () => ({
  default: ({ s, win }: { s: Studio; win: DeskWindow }) => (
    <button
      onClick={() =>
        s.showWork({
          view: 'launch',
          launchPlan: win.launchPlan,
          launchUnit: win.launchUnit,
          launchPane: win.launchPane,
        })
      }
    >
      返回上新测试
    </button>
  ),
}))

const channels = [
  { key: '1:1', label: '主图', width: 800, height: 800 },
  { key: '9:16', label: '竖图', width: 1080, height: 1920 },
  { key: '3:4', label: '小红书', width: 1080, height: 1440 },
  { key: '16:9', label: '横版', width: 1920, height: 1080 },
]

beforeEach(() => {
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    }
  }
})

afterEach(() => {
  artState.merged = true
  artState.error = ''
  artState.strokes = []
  cleanup()
  vi.restoreAllMocks()
})

describe('全局快捷键与输入焦点', () => {
  it('区分文字输入、滑块/按钮与可撤销的原生输入', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<textarea></textarea><input type="text"><input type="number"><input type="range"><input type="checkbox"><input type="color"><button><span></span></button><div role="slider"></div><div contenteditable="true"><span></span></div><select></select>'
    const q = (selector: string) => root.querySelector(selector)!
    for (const selector of ['textarea', 'input[type="text"]', 'input[type="number"]', 'select']) {
      expect(shortcutContext(q(selector))).toMatchObject({
        control: true,
        nativeUndo: true,
        interactive: false,
      })
    }
    for (const selector of ['input[type="range"]', 'input[type="checkbox"]', 'input[type="color"]']) {
      expect(shortcutContext(q(selector))).toMatchObject({
        control: true,
        nativeUndo: false,
        interactive: false,
      })
    }
    expect(shortcutContext(q('button span'))).toMatchObject({
      control: false,
      nativeUndo: false,
      interactive: true,
    })
    expect(shortcutContext(q('[role="slider"]'))).toMatchObject({
      control: true,
      nativeUndo: false,
      interactive: true,
    })
    expect(shortcutContext(q('[contenteditable] span'))).toMatchObject({
      control: true,
      nativeUndo: true,
      interactive: false,
    })
    expect(shortcutContext(null)).toEqual({
      control: false,
      nativeUndo: false,
      interactive: false,
    })
    expect(shortcutContext(window)).toEqual({
      control: false,
      nativeUndo: false,
      interactive: false,
    })
  })

  it('创作提示词：⌘/Ctrl+Enter 提交，输入法组字或忙碌时不误触', () => {
    const edit = vi.fn()
    const submit = vi.fn()
    const setPage = vi.fn()
    const make = (busy = false, running?: unknown) =>
      ({
        doc: { prompt: '做一张主图', mode: 'draft', ratio: '1:1' },
        edit,
        selected: undefined,
        refAsset: undefined,
        running,
        busy,
        service: { channels },
        design: { ids: [], setRatio: vi.fn() },
        choose: vi.fn(),
        setPage,
        act: vi.fn(),
        submit,
        analyzeCanvas: vi.fn(),
      }) as unknown as Studio
    const view = render(<Composer s={make()} />)
    const area = screen.getByLabelText('创作提示词')
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true })
    expect(submit).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(area, { key: 'Enter' })
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true, altKey: true })
    expect(submit).toHaveBeenCalledTimes(1)
    view.rerender(<Composer s={make(true)} />)
    fireEvent.keyDown(screen.getByLabelText('创作提示词'), { key: 'Enter', metaKey: true })
    expect(submit).toHaveBeenCalledTimes(1)
    view.rerender(<Composer s={make(false, { id: 'job' })} />)
    fireEvent.keyDown(screen.getByLabelText('创作提示词'), { key: 'Enter', metaKey: true })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(setPage).toHaveBeenCalledWith('queue')
  })

  it('AI 对话输入：Enter 与 ⌘/Ctrl+Enter 提交一致，输入法/换行/忙碌不误触', () => {
    const send = vi.fn()
    const make = (busy = false) =>
      ({
        doc: { chat: true, prompt: '', preview: undefined },
        design: {
          draft: { id: 'pic', side: 'a', ratio: '1:1', local: false, prompt: '把水面调蓝' },
          tone: blank.tone,
          updateDraft: vi.fn(),
        },
        busy,
        running: undefined,
        refAsset: undefined,
        a: undefined,
        b: undefined,
        history: [],
        data: { assets: [] },
        send,
        choose: vi.fn(),
        setPage: vi.fn(),
        edit: vi.fn(),
        inspect: vi.fn(),
      }) as unknown as Studio
    const view = render(<ChatDock s={make()} />)
    const area = screen.getByLabelText('对话要求')
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(area, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(area, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(area, { key: 'Enter', altKey: true })
    expect(send).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true })
    expect(send).toHaveBeenCalledTimes(2)
    view.rerender(<ChatDock s={make(true)} />)
    fireEvent.keyDown(screen.getByLabelText('对话要求'), { key: 'Enter' })
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('组件内键盘、菜单与忙碌锁', () => {
  it('图层文字：输入法组字时 Escape/⌘Enter 不取消或结束编辑，正常确认仍生效', () => {
    const finish = vi.fn()
    const layer = initialLayers(false)[0]
    const s = {
      doc: { snap: true, blend: 'normal', opacity: 100 },
      design: {
        chosen: [layer],
        current: layer,
        ids: [layer.id],
        channel: { width: 800, height: 800 },
        edition: blank,
        board: { ...defaultBoard, items: [layer] },
        finish,
        replace: vi.fn(),
        clone: vi.fn(),
        drop: vi.fn(),
        add: vi.fn(),
        align: vi.fn(),
        point: vi.fn(),
      },
      edit: vi.fn(),
      setPage: vi.fn(),
      service: { channels: [] },
    } as unknown as Studio
    render(<Properties s={s} />)
    const area = screen.getByLabelText('图层文字')
    fireEvent.keyDown(area, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(finish).not.toHaveBeenCalled()
    fireEvent.keyDown(area, { key: 'Escape' })
    expect(finish).toHaveBeenCalledWith(true)
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true })
    expect(finish).toHaveBeenLastCalledWith()
  })

  it('图层右键菜单按 Escape 只关闭菜单，不触发画布取消编辑', () => {
    const finish = vi.fn()
    const layer = initialLayers(false)[0]
    const s = {
      doc: { snap: true, guide: false, hidden: [] },
      tool: 'pick',
      service: { channels: [] },
      a: undefined,
      b: undefined,
      design: {
        side: 'a',
        ratio: '1:1',
        channel: { width: 800, height: 800 },
        marquee: false,
        ids: [layer.id],
        chosen: [layer],
        current: layer,
        board: { ...defaultBoard, items: [layer] },
        edition: blank,
        finish,
        select: vi.fn(),
        point: vi.fn(),
        replace: vi.fn(),
        clone: vi.fn(),
        group: vi.fn(),
        drop: vi.fn(),
      },
    } as unknown as Studio
    render(<Overlay s={s} side="a" items={[layer]} />)
    fireEvent.contextMenu(screen.getByTitle(layer.text))
    expect(screen.getByRole('button', { name: /关闭菜单/ })).toBeTruthy()
    const bubble = vi.fn()
    window.addEventListener('keydown', bubble)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', bubble)
    expect(screen.queryByRole('button', { name: /关闭菜单/ })).toBeNull()
    expect(bubble).not.toHaveBeenCalled()
    expect(finish).not.toHaveBeenCalled()
  })

  it('光源方向滑块的方向键只调整角度，不再冒泡触发画布移动', () => {
    const edit = vi.fn()
    const s = {
      design: {
        lightSettings: { angle: 0, power: 50, soft: 50 },
        adjustLight: edit,
        lighting: true,
      },
    } as unknown as Studio
    const bubble = vi.fn()
    window.addEventListener('keydown', bubble)
    render(<Light s={s} />)
    fireEvent.keyDown(screen.getByRole('slider', { name: '光源方向' }), { key: 'ArrowRight' })
    window.removeEventListener('keydown', bubble)
    expect(edit).toHaveBeenCalledWith({ angle: 15, previewLight: true })
    expect(bubble).not.toHaveBeenCalled()
  })

  it('沉浸选稿方向键：输入框、组字与修饰键不切稿，普通方向键可切换', () => {
    const doc = readState({ selected: 'a', ratio: '9:16', ratios: { a: '9:16', b: '1:1' } })
    const s = {
      selected: samples[0],
      tasks: [],
      demo: false,
      doc,
      inspector: true,
      writer: { current: doc },
      service: { channels },
      edit: vi.fn(),
      close: vi.fn(),
      toastFor: vi.fn(),
      inspect: vi.fn(),
      design: {
        side: 'a',
        ratio: '9:16',
        channel: channels[1],
        edition: blank,
        board: defaultBoard,
        finish: vi.fn(),
      },
    } as unknown as Studio
    render(<Gallery s={s} />)
    expect(screen.getByRole('button', { name: '采用 B' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByRole('button', { name: '采用 A' })).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText('方案标题'), { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowRight', isComposing: true })
    fireEvent.keyDown(document.body, { key: 'ArrowRight', ctrlKey: true })
    expect(screen.getByRole('button', { name: '采用 A' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.getByRole('button', { name: '采用 B' })).toBeTruthy()
    cleanup()
    artState.merged = false
    artState.error = '无法载入商品图'
    render(<Gallery s={s} />)
    expect(screen.getByRole('alert').textContent).toContain('无法载入商品图')
    expect((screen.getByRole('button', { name: '采用 B' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('区域编辑：方向键快捷键在非编辑焦点可用，忙碌时返回画布按钮锁定', () => {
    const doc = readState({ selected: 'a', ratio: '1:1', ratios: { a: '1:1', b: '1:1' } })
    const make = (page: 'paint' | 'boards', busy = false) =>
      ({
        page,
        doc,
        selected: samples[0],
        focusId: '',
        history: [],
        data: { assets: [], layers: [], versions: [], exports: [] },
        writer: { current: doc },
        service: { channels },
        busy,
        running: undefined,
        canUndo: false,
        canRedo: false,
        undo: vi.fn(),
        edit: vi.fn(),
        close: vi.fn(),
        toastFor: vi.fn(),
        setPage: vi.fn(),
        setView: vi.fn(),
        act: vi.fn(),
        generatePatch: vi.fn(),
        design: {
          side: 'a',
          ratio: '1:1',
          channel: channels[0],
          edition: blank,
          board: defaultBoard,
          setRatio: vi.fn(),
        },
      }) as unknown as Studio
    const busyS = make('boards', true)
    const busyView = render(<EditorRoom s={busyS} />)
    expect((screen.getByRole('button', { name: '返回画布' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '返回画布' }))
    expect(busyS.close).not.toHaveBeenCalled()
    busyView.unmount()

    const paintView = render(<EditorRoom s={make('paint')} />)
    expect(() => fireEvent.keyDown(window, { key: ']' })).not.toThrow()
    expect((screen.getByRole('slider', { name: '画笔直径' }) as HTMLInputElement).value).toBe('5')
    fireEvent.keyDown(document.body, { key: '[', ctrlKey: true })
    expect((screen.getByRole('slider', { name: '画笔直径' }) as HTMLInputElement).value).toBe('5')
    fireEvent.keyDown(document.body, { key: '[' })
    expect((screen.getByRole('slider', { name: '画笔直径' }) as HTMLInputElement).value).toBe('4')
    paintView.unmount()
  })

  it('局部重绘候选：缺少涂抹选区或提示词时显示可执行提示，满足后按钮可用', () => {
    const doc = readState({ selected: 'a', ratio: '1:1', ratios: { a: '1:1', b: '1:1' } })
    const make = (extra: Record<string, unknown> = {}) =>
      ({
        page: 'paint',
        doc,
        selected: samples[0],
        focusId: '',
        history: [],
        data: { assets: [], layers: [], versions: [], exports: [] },
        writer: { current: doc },
        service: { channels },
        busy: false,
        offline: false,
        running: undefined,
        canUndo: false,
        canRedo: false,
        undo: vi.fn(),
        edit: vi.fn(),
        close: vi.fn(),
        toastFor: vi.fn(),
        setPage: vi.fn(),
        setView: vi.fn(),
        act: vi.fn(),
        generatePatch: vi.fn(),
        design: {
          side: 'a',
          ratio: '1:1',
          channel: channels[0],
          edition: blank,
          board: defaultBoard,
          setRatio: vi.fn(),
        },
        ...extra,
      }) as unknown as Studio
    const hintText = () =>
      document.querySelector('.edit-inspector p[role="status"]')?.textContent || ''
    const first = make()
    const view = render(<EditorRoom s={first} />)
    const candidate = () => screen.getByRole('button', { name: '生成候选' }) as HTMLButtonElement
    const input = screen.getByLabelText('重绘提示词') as HTMLInputElement
    fireEvent.change(input, { target: { value: '改成柔和的水面' } })
    expect(candidate().disabled).toBe(true)
    expect(hintText()).toContain('涂抹要重绘的区域')
    fireEvent.click(candidate())
    expect(first.generatePatch).not.toHaveBeenCalled()
    view.unmount()

    artState.strokes = [{ tool: 'paint', size: 0.04, points: [0.2, 0.2, 0.4, 0.4] }]
    const s = make({ selected: { ...samples[0], name: '试拍原图.png' } })
    const withPaint = render(<EditorRoom s={s} />)
    const paintCandidate = () =>
      screen.getByRole('button', { name: '生成候选' }) as HTMLButtonElement
    expect(paintCandidate().disabled).toBe(true)
    expect(hintText()).toContain('填写重绘提示词')
    const prompt = screen.getByLabelText('重绘提示词') as HTMLInputElement
    fireEvent.change(prompt, { target: { value: '改成柔和的水面' } })
    expect(paintCandidate().disabled).toBe(false)
    expect(hintText()).toBe('')
    fireEvent.click(paintCandidate())
    expect(s.generatePatch).toHaveBeenCalledWith(
      expect.objectContaining({ id: samples[0].id, name: '试拍原图.png' }),
      '改成柔和的水面',
    )
    withPaint.rerender(<EditorRoom s={make({ busy: true })} />)
    expect(paintCandidate().disabled).toBe(true)
    expect(hintText()).toContain('正在处理当前操作')
    withPaint.rerender(
      <EditorRoom s={make({ running: { id: 'task', progress: 0.4 } })} />,
    )
    expect(hintText()).toContain('任务正在进行')
    withPaint.rerender(<EditorRoom s={make({ offline: true })} />)
    expect(hintText()).toContain('本机服务暂时无法连接')
    withPaint.unmount()
  })

  it('确认、冲突与队列操作在忙碌时全部锁定', () => {
    const base = {
      busy: true,
      close: vi.fn(),
      act: vi.fn(),
      offline: false,
      tasks: [],
      history: [],
      data: undefined,
      service: { channels },
      edit: vi.fn(),
      preview: vi.fn(),
      command: vi.fn(),
      resolveConflict: vi.fn(),
      design: { finish: vi.fn() },
      writer: { status: '已保存' },
      confirm: { title: '确认使用云端模型', detail: '发送一次', accept: '确认发送一次', run: vi.fn(), back: null },
    }
    const confirmView = render(<Views s={{ ...base, page: 'confirm' } as unknown as Studio} />)
    expect((screen.getByRole('button', { name: '返回' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '确认发送一次' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement).disabled).toBe(true)
    confirmView.rerender(<Views s={{ ...base, page: 'confirm', busy: false } as unknown as Studio} />)
    expect((screen.getByRole('button', { name: '返回' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '确认发送一次' }) as HTMLButtonElement).disabled).toBe(false)
    confirmView.unmount()

    const conflictView = render(<Views s={{ ...base, page: 'conflict' } as unknown as Studio} />)
    expect((screen.getByRole('button', { name: '载入服务端版本' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '用本机草稿覆盖' }) as HTMLButtonElement).disabled).toBe(true)
    conflictView.unmount()

    const task = {
      id: 't1',
      created_at: '2026-12-29T10:00:00Z',
      type: 'generate_product_image',
      progress: 0.5,
      pause_requested: false,
      payload: {},
      steps: [],
      error_message: '',
    }
    const queueView = render(
      <Views
        s={{
          ...base,
          page: 'queue',
          tasks: [
            { ...task, id: 'paused', status: 'paused' },
            { ...task, id: 'failed', status: 'failed' },
          ],
        } as unknown as Studio}
      />,
    )
    expect((screen.getByRole('button', { name: '继续任务' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '取消当前任务' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '重试任务' }) as HTMLButtonElement).disabled).toBe(true)
    queueView.unmount()
  })

  it('首页忙碌时锁定侧栏、新建项目与返回画布，结束后恢复', () => {
    const make = (busy: boolean) =>
      ({
        home: 'start',
        page: 'home',
        busy,
        service: { model: { mode: 'mock', ready: true }, channels: [] },
        projects: [],
        demo: true,
        selected: undefined,
        create: vi.fn(),
        act: (action: () => Promise<void>) => action(),
        openBatch: vi.fn(),
        showWork: vi.fn(),
        setPage: vi.fn(),
        toastFor: vi.fn(),
        showHome: vi.fn(),
        close: vi.fn(),
        design: { edition: { boards: {} } },
      }) as unknown as Studio
    const view = render(<Home s={make(true)} />)
    expect((screen.getByRole('button', { name: '新建项目' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '首页' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '体验画布' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '新建项目' }))
    expect(screen.queryByLabelText('项目名称')).toBeNull()
    view.rerender(<Home s={make(false)} />)
    expect((screen.getByRole('button', { name: '新建项目' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '新建项目' }))
    expect(screen.getByLabelText('项目名称')).toBeTruthy()
  })

  it('导出记录下载按钮在忙碌时锁定，避免重复触发下载操作', () => {
    const doc = readState({ selected: 'a', ratio: '1:1', ratios: { a: '1:1', b: '1:1' } })
    const make = (busy: boolean) =>
      ({
        doc,
        selected: samples[0],
        history: [],
        demo: true,
        busy,
        focusId: '',
        focus: vi.fn(),
        setView: vi.fn(),
        processOutputs: vi.fn(),
        refresh: vi.fn(),
        close: vi.fn(),
        act: vi.fn(),
        service: { channels },
        data: {
          assets: [],
          layers: [],
          versions: [],
          exports: [{ id: 'out1', filename: 'a.png', channel_key: '1:1', file_url: '/out/a.png' }],
        },
      }) as unknown as Studio
    const view = render(<ExportView s={make(false)} />)
    fireEvent.click(screen.getByRole('button', { name: /已导出 1/ }))
    const download = screen.getByRole('button', { name: '下载 PNG' }) as HTMLButtonElement
    expect(download.disabled).toBe(false)
    const busy = make(true)
    view.rerender(<ExportView s={busy} />)
    const blocked = screen.getByRole('button', { name: '下载 PNG' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    fireEvent.click(blocked)
    expect(busy.act).not.toHaveBeenCalled()
  })
})


describe('队列刷新与轮询', () => {
  it('打开空队列只刷新一次，不再持续空转轮询', async () => {
    vi.useFakeTimers()
    const tasks = vi.spyOn(api, 'tasks').mockResolvedValue([])
    const startup = {
      id: 'p',
      open: vi.fn(),
      projects: [],
      seed: {
        catalog: { info: { id: 'p' }, assets: [], layers: [], versions: [], exports: [] },
        canvas: { revision: 0, state: {} },
        tasks: [],
      },
      service: { model: { mode: 'mock', ready: true }, channels },
    } as unknown as Startup
    try {
      const { result } = renderHook(() => useStudio({ ...startup, startAtHome: true }))
      await act(async () => {
        result.current.setPage('queue')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2200)
      })
      expect(tasks).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})


describe('冲突处理失败反馈', () => {
  it('覆盖保存失败时不关闭冲突弹窗，并提示本机草稿仍保留', async () => {
    const close = vi.fn()
    const toastFor = vi.fn()
    const writer = { status: '版本冲突' }
    const s = {
      page: 'conflict',
      busy: false,
      close,
      toastFor,
      design: { finish: vi.fn() },
      writer,
      resolveConflict: vi.fn(async () => {
        writer.status = '未保存'
      }),
      act: async (fn: () => Promise<void>) => {
        await fn()
      },
    } as unknown as Studio
    render(<Views s={s} />)
    fireEvent.click(screen.getByRole('button', { name: '用本机草稿覆盖' }))
    await waitFor(() =>
      expect(toastFor).toHaveBeenCalledWith('保存未完成，本机草稿已保留，请稍后重试'),
    )
    expect(close).not.toHaveBeenCalled()
    expect(vi.mocked(s.resolveConflict)).toHaveBeenCalledWith(true)
  })

  it('覆盖保存成功后才关闭冲突弹窗', async () => {
    const close = vi.fn()
    const writer = { status: '版本冲突' }
    const s = {
      page: 'conflict',
      busy: false,
      close,
      toastFor: vi.fn(),
      design: { finish: vi.fn() },
      writer,
      resolveConflict: vi.fn(async () => {
        writer.status = '已保存'
      }),
      act: async (fn: () => Promise<void>) => {
        await fn()
      },
    } as unknown as Studio
    render(<Views s={s} />)
    fireEvent.click(screen.getByRole('button', { name: '用本机草稿覆盖' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
  })
})


describe('忙碌时导入图片入口', () => {
  it('进行中的操作未结束时不再打开文件选择器，并提示稍后再导入', async () => {
    vi.useFakeTimers()
    const startup = {
      id: 'p',
      open: vi.fn(),
      projects: [],
      seed: {
        catalog: { info: { id: 'p' }, assets: [], layers: [], versions: [], exports: [] },
        canvas: { revision: 0, state: {} },
        tasks: [],
      },
      service: { model: { mode: 'mock', ready: true }, channels },
    } as unknown as Startup
    let release = () => {}
    try {
      const { result, unmount } = renderHook(() => useStudio({ ...startup, startAtHome: true }))
      const click = vi.fn()
      result.current.input.current = { click } as unknown as HTMLInputElement
      await act(async () => {
        void result.current.act(
          () =>
            new Promise<void>((done) => {
              release = done
            }),
        )
        await Promise.resolve()
      })
      expect(result.current.busy).toBe(true)
      act(() => result.current.choose())
      expect(click).not.toHaveBeenCalled()
      expect(result.current.toast).toContain('正在处理中')
      await act(async () => {
        release()
        await Promise.resolve()
      })
      expect(result.current.busy).toBe(false)
      act(() => result.current.choose())
      expect(click).toHaveBeenCalledOnce()
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})


describe('弹窗键盘焦点', () => {
  it('关闭通用弹窗后把焦点还给打开它的按钮', () => {
    const showModal = HTMLDialogElement.prototype.showModal
    const closeDialog = HTMLDialogElement.prototype.close
    let opener: HTMLElement | null = null
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      opener = document.activeElement as HTMLElement
      this.setAttribute('open', '')
      ;(this.querySelector('button') as HTMLElement | null)?.focus()
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
      if (this.isConnected) opener?.focus()
    }
    function Host() {
      const [open, set] = useState(false)
      return (
        <>
          <button onClick={() => set(true)}>打开测试弹窗</button>
          {open && (
            <Modal title="测试弹窗" close={() => set(false)}>
              <p>内容</p>
            </Modal>
          )}
        </>
      )
    }
    try {
      render(<Host />)
      const open = screen.getByRole('button', { name: '打开测试弹窗' })
      open.focus()
      fireEvent.click(open)
      expect(document.activeElement).not.toBe(open)
      fireEvent.click(screen.getByRole('button', { name: '关闭' }))
      expect(document.activeElement).toBe(open)
    } finally {
      HTMLDialogElement.prototype.showModal = showModal
      HTMLDialogElement.prototype.close = closeDialog
    }
  })
})


describe('商品中心来源与返回链', () => {
  const origin = { fromCatalog: true, catalogId: 'catalog-1' } as const

  it('商品中心→上新→核价→返回上新→关闭仍回商品中心', () => {
    const launch = { view: 'launch', launchPlan: 'p1', ...origin } as DeskWindow
    expect(returnWindow(launch)).toEqual({ view: 'catalog', catalogId: 'catalog-1' })
    const pricing = withCatalogOrigin(
      {
        view: 'pricing',
        fromLaunch: true,
        launchPlan: 'p1',
        launchUnit: 'u1',
        launchPane: 'product',
        priceQuery: 'SKU',
      },
      launch,
    )
    expect(pricing).toMatchObject({ ...origin, fromLaunch: true, view: 'pricing' })
    const back = returnWindow(pricing)
    expect(back).toMatchObject({
      view: 'launch',
      launchPlan: 'p1',
      launchUnit: 'u1',
      launchPane: 'product',
      fromCatalog: true,
      catalogId: 'catalog-1',
    })
    expect(returnWindow(back!)).toEqual({ view: 'catalog', catalogId: 'catalog-1' })
  })

  it('商品中心→上新→系列→摄影棚→返回系列→关闭仍回商品中心', () => {
    const launch = {
      view: 'launch',
      launchPlan: 'p1',
      launchPane: 'series',
      ...origin,
    } as DeskWindow
    const loft = withCatalogOrigin(
      {
        view: 'loft',
        fromSeries: true,
        launchPlan: 'p1',
        launchPane: 'series',
      },
      launch,
    )
    expect(loft).toMatchObject({ ...origin, view: 'loft', fromSeries: true })
    const series = returnWindow(loft)
    expect(series).toMatchObject({
      view: 'launch',
      launchPlan: 'p1',
      launchPane: 'series',
      fromCatalog: true,
      catalogId: 'catalog-1',
    })
    expect(returnWindow(series!)).toEqual({ view: 'catalog', catalogId: 'catalog-1' })
  })

  it('直达首页的上新与系列不伪造商品中心来源，下级返回后仍回原入口', () => {
    const launch = { view: 'launch', launchPlan: 'p1' } as DeskWindow
    const pricing = withCatalogOrigin(
      { view: 'pricing', fromLaunch: true, launchPlan: 'p1' },
      launch,
    )
    expect(pricing).toEqual({ view: 'pricing', fromLaunch: true, launchPlan: 'p1' })
    expect(returnWindow(pricing)).toEqual({ view: 'launch', launchPlan: 'p1' })
    expect(returnWindow({ view: 'launch', launchPlan: 'p1' })).toBeUndefined()
    const loft = withCatalogOrigin({ view: 'loft', fromSeries: true, launchPlan: 'p1' }, launch)
    expect(loft).toEqual({ view: 'loft', fromSeries: true, launchPlan: 'p1' })
    const series = returnWindow(loft)!
    expect(series).toEqual({ view: 'launch', launchPlan: 'p1', launchPane: 'series' })
    expect(returnWindow(series)).toBeUndefined()
    // 显式去商品中心时不再叠回 fromCatalog，避免关闭商品中心时又回到自己
    expect(withCatalogOrigin({ view: 'catalog', catalogId: 'catalog-1' }, origin as DeskWindow)).toEqual(
      { view: 'catalog', catalogId: 'catalog-1' },
    )
  })

  it('商品中心→交付→上新记录→返回交付仍保留返回商品中心来源', () => {
    const delivery = { view: 'delivery', ...origin } as DeskWindow
    const launch = withCatalogOrigin(
      { view: 'launch', launchPane: 'history', fromDelivery: true, catalogId: 'catalog-1' },
      delivery,
    )
    expect(launch).toMatchObject({ fromCatalog: true, catalogId: 'catalog-1' })
    const back = returnWindow(launch)!
    expect(back).toMatchObject({ view: 'delivery', fromCatalog: true, catalogId: 'catalog-1' })
    expect(returnWindow(back)).toEqual({ view: 'catalog', catalogId: 'catalog-1' })
  })

  it('核价子窗通过 s.showWork 返回上新时由 DeskWindows 带回真实来源', async () => {
    const showWork = vi.fn()
    const s = { showWork } as unknown as Studio
    const view = render(
      <DeskWindows
        s={s}
        win={{
          view: 'pricing',
          fromLaunch: true,
          launchPlan: 'p1',
          launchUnit: 'u1',
          launchPane: 'product',
          fromCatalog: true,
          catalogId: 'catalog-1',
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '返回上新测试' }))
    expect(showWork).toHaveBeenCalledWith({
      view: 'launch',
      launchPlan: 'p1',
      launchUnit: 'u1',
      launchPane: 'product',
      fromCatalog: true,
      catalogId: 'catalog-1',
    })
    view.unmount()
    cleanup()

    const directShowWork = vi.fn()
    render(
      <DeskWindows
        s={{ showWork: directShowWork } as unknown as Studio}
        win={{ view: 'pricing', fromLaunch: true, launchPlan: 'p1' }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '返回上新测试' }))
    expect(directShowWork).toHaveBeenCalledWith({
      view: 'launch',
      launchPlan: 'p1',
      launchUnit: undefined,
      launchPane: undefined,
    })
  })
})


describe('摄影棚顶层焦点隔离', () => {
  it('摄影棚使用原生模态顶层，关闭后焦点回到首页触发按钮', async () => {
    const showModal = HTMLDialogElement.prototype.showModal
    const closeDialog = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    }
    const trigger = document.createElement('button')
    trigger.textContent = '触发摄影棚'
    document.body.append(trigger)
    try {
      trigger.focus()
      const showWork = vi.fn()
      const view = render(
        <DeskWindows s={{ showWork } as unknown as Studio} win={{ view: 'loft' }} />,
      )
      const back = await screen.findByRole('button', { name: '返回工作区测试' })
      const dialog = view.container.querySelector('dialog.loft-host') as HTMLDialogElement
      expect(dialog).toBeTruthy()
      expect(dialog.getAttribute('aria-label')).toBe('实景摄影棚')
      expect(dialog.open).toBe(true)
      expect(dialog.contains(back)).toBe(true)
      expect(dialog.contains(trigger)).toBe(false)
      expect(dialog.contains(document.activeElement)).toBe(true)
      const cancel = new Event('cancel', { bubbles: true, cancelable: true })
      dialog.dispatchEvent(cancel)
      expect(cancel.defaultPrevented).toBe(true)
      expect(dialog.open).toBe(true)
      view.unmount()
      expect(trigger.isConnected).toBe(true)
      expect(document.activeElement).toBe(trigger)
    } finally {
      HTMLDialogElement.prototype.showModal = showModal
      HTMLDialogElement.prototype.close = closeDialog
      trigger.remove()
    }
  })
})
