// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Studio } from '../studio'
import LoftApp from './LoftApp'
import { activeSlots, loftApi, type Design } from './api'
import { prepareFileImage } from './intake'
import { loadPracticeScene, PRACTICE_UID } from './practice'

const seen = vi.hoisted(() => ({ boot: null as null | { uid: string; design: Design; warning: string } }))

vi.mock('./Studio', async () => {
  const React = await import('react')
  return {
    Studio: (props: { boot: { uid: string; design: Design; warning: string } }) => {
      seen.boot = props.boot
      return React.createElement(
        'div',
        { 'data-testid': 'seed-studio' },
        props.boot.design.products.length + ' 款 · ' + props.boot.design.products[0]?.name,
      )
    },
  }
})

vi.mock('./practice', async (origin) => {
  const real = await origin<typeof import('./practice')>()
  const { makeScene } = await import('./model')
  const scene = makeScene('a'.repeat(64), null)
  return {
    ...real,
    loadPracticeScene: vi.fn(async () => ({
      background: 'a'.repeat(64),
      overlay: null,
      scene,
    })),
  }
})

vi.mock('./intake', async (origin) => {
  const real = await origin<typeof import('./intake')>()
  return {
    ...real,
    prepareFileImage: vi.fn(async () => ({
      original: 'b'.repeat(64),
      image: 'c'.repeat(64),
      shape: 'box',
      cut: false,
      method: '原图',
    })),
  }
})

vi.mock('../desk', async (origin) => {
  const real = await origin<typeof import('../desk')>()
  let serial = 100
  return {
    ...real,
    nextId: () => (++serial).toString(16).padStart(32, '0'),
    stage: vi.fn(async (file: File) => ({
      key: 'a'.repeat(64),
      width: 1,
      height: 1,
      size: file.size,
      mime: 'image/png',
    })),
  }
})

const studio = () => ({ showHome: vi.fn() }) as unknown as Studio
const seed = (file: File) => ({
  files: [file],
  prompt: '首页里的场景文字不应自动应用',
  ratio: '1:1' as const,
})

beforeEach(() => {
  seen.boot = null
  localStorage.clear()
  vi.spyOn(loftApi, 'projects').mockResolvedValue([])
  vi.spyOn(loftApi, 'sets').mockResolvedValue([])
  vi.mocked(prepareFileImage).mockReset()
  vi.mocked(prepareFileImage).mockResolvedValue({
    original: 'b'.repeat(64),
    image: 'c'.repeat(64),
    shape: 'box',
    cut: false,
    method: '原图',
  })
  vi.mocked(loadPracticeScene).mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new Error('本机试摆不应发起网络请求')
  }))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

describe('摄影棚欢迎页带入首页商品图', () => {
  it('没带图片时欢迎页保持原样，不出现试摆入口', async () => {
    render(<LoftApp s={studio()} win={{ view: 'loft' }} close={vi.fn()} />)
    expect(await screen.findByRole('button', { name: /试用 · 窗边石台/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '用这张商品图试摆' })).toBeNull()
    expect(screen.queryByText('已带入的商品图')).toBeNull()
  })

  it('点击后用首页图片在本机新建 1 款、方图竖版各 1 张的全新草稿，不改旧稿也不应用首页文字', async () => {
    const file = new File(['image'], '礼盒白底.png', { type: 'image/png' })
    const oldDraftKey = 'mira.loft.draft.v1.' + PRACTICE_UID
    localStorage.setItem(oldDraftKey, '旧练习草稿-不得覆盖')
    render(
      <LoftApp
        s={studio()}
        win={{ view: 'loft', seed: seed(file) }}
        close={vi.fn()}
      />,
    )
    const entry = await screen.findByRole('button', { name: '用这张商品图试摆' })
    expect(screen.getByText('礼盒白底.png')).toBeTruthy()
    expect(screen.getByText('已带入的商品图')).toBeTruthy()
    expect(seen.boot).toBeNull()
    fireEvent.click(entry)
    await waitFor(() => expect(screen.getByTestId('seed-studio')).toBeTruthy())
    expect(loadPracticeScene).toHaveBeenCalledTimes(1)
    expect(prepareFileImage).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ stageFn: expect.any(Function) }),
    )
    const boot = seen.boot!
    expect(boot.uid).not.toBe(PRACTICE_UID)
    expect(boot.uid).toMatch(/^[a-f0-9]{32}$/)
    expect(boot.design.products).toHaveLength(1)
    expect(boot.design.products[0]).toMatchObject({
      name: '礼盒白底',
      image: 'c'.repeat(64),
      original: 'b'.repeat(64),
      shape: 'box',
      sku: 'SEED-01',
    })
    expect(boot.design.samples).toEqual([boot.design.products[0].id])
    const slots = activeSlots(boot.design)
    expect(slots).toHaveLength(2)
    expect(slots.map((view) => view.format).sort()).toEqual(['pt', 'sq'])
    expect(JSON.stringify(boot.design)).not.toContain('首页里的场景文字不应自动应用')
    expect(localStorage.getItem(oldDraftKey)).toBe('旧练习草稿-不得覆盖')
  })

  it('导入失败时保留错误与重试/返回入口，重试成功后再进入新草稿', async () => {
    const file = new File(['image'], '礼盒.png', { type: 'image/png' })
    vi.mocked(prepareFileImage).mockRejectedValueOnce(new Error('无法读取这张商品图'))
    const close = vi.fn()
    render(
      <LoftApp s={studio()} win={{ view: 'loft', seed: seed(file) }} close={close} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '用这张商品图试摆' }))
    expect(await screen.findByText('无法读取这张商品图')).toBeTruthy()
    expect(screen.getByRole('button', { name: '返回入口' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.getByTestId('seed-studio')).toBeTruthy())
    expect(seen.boot?.design.products).toHaveLength(1)
    expect(close).not.toHaveBeenCalled()
  })

  it('带图入口失败时可直接返回原工作区', async () => {
    const file = new File(['image'], '礼盒.png', { type: 'image/png' })
    vi.mocked(prepareFileImage).mockRejectedValueOnce(new Error('图片解码失败'))
    const close = vi.fn()
    render(
      <LoftApp s={studio()} win={{ view: 'loft', seed: seed(file) }} close={close} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '用这张商品图试摆' }))
    expect(await screen.findByText('图片解码失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回入口' }))
    expect(close).toHaveBeenCalledOnce()
  })

  it('直接进入摄影棚（无窗口）仍保留原来的返回首页行为', async () => {
    const s = studio()
    const onLeave = vi.fn()
    render(<LoftApp s={s} onLeave={onLeave} />)
    expect(await screen.findByRole('button', { name: /试用 · 窗边石台/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '用这张商品图试摆' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回映造首页' }))
    expect(onLeave).toHaveBeenCalledOnce()
    expect(vi.mocked(s.showHome)).toHaveBeenCalledWith('start')
  })
})
