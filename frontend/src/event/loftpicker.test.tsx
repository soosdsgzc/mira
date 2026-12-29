// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initialPage, setup, type Art, type Design, type LoftKit, type Product } from './api'
import { makeScene } from '../loft/model'
import { applyLoft } from './loft'
import { LoftPicker } from './LoftPicker'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  version: vi.fn(),
  load: vi.fn(),
}))

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    loft: { list: mocks.list, version: mocks.version },
    load: mocks.load,
  }
})

vi.mock('./Parts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./Parts')>()
  return {
    ...actual,
    Modal: ({
      heading,
      children,
      footer,
      kind,
    }: {
      heading: string
      children?: ReactNode
      footer?: ReactNode
      kind?: string
    }) => (
      <div role="dialog" aria-label={heading} className={kind}>
        <div className="dlgTop">
          <h2>{heading}</h2>
        </div>
        <div className="dlgContent">{children}</div>
        {footer && <div className="dlgFoot">{footer}</div>}
      </div>
    ),
    Poster: ({ d, k }: { d: Design; k: string }) => (
      <div
        data-testid="poster"
        data-k={k}
        data-loft={
          d.pages[k]?.loft ? d.pages[k].loft.name + ' V' + d.pages[k].loft.revision : 'none'
        }
      />
    ),
  }
})

const BG = 'd'.repeat(64)
const products: Product[] = ['山雾', '栖木'].map((name, i) => ({
  name,
  sku: '0' + i,
  price: 5000,
  role: i ? '搭配' : '主推',
  unit: null,
  original: String(i + 1).repeat(64),
  image: String(i + 1).repeat(64),
  stamp: '',
  sub: '',
}))

function design() {
  const d = setup(products, true)
  d.phases[1].price = 29900
  d.pages['100'] = {
    ...initialPage(),
    title: '手改主标题',
    locked: ['price'],
    moves: {
      title: { x: 0.02, y: -0.01, s: 1, shadow: 1 },
      p1: { x: 0.015, y: 0, s: 1.07, shadow: 0.85 },
    },
  }
  return d
}

function makeKit(revision: number, light: number): LoftKit {
  const scene = makeScene(BG, null)
  scene.light = light
  return {
    id: 'a'.repeat(32),
    revision,
    updated: '2026-12-29T00:00:00Z',
    name: '窗边石台',
    scene,
  }
}

const kitV1 = makeKit(1, -0.5)
const kitV2 = makeKit(2, 0.6)

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

beforeEach(() => {
  mocks.list.mockResolvedValue([kitV2])
  mocks.version.mockImplementation(async (id: string, revision: number) => {
    if (id !== kitV1.id || ![1, 2].includes(revision)) throw Error('未找到该摄影棚版本')
    return revision === 1 ? kitV1 : kitV2
  })
  mocks.load.mockImplementation(async (_d: unknown, prev: unknown = {}) => ({
    ...(prev as Record<string, unknown>),
    loaded: true,
  }))
})

function renderPicker(overrides: Partial<Parameters<typeof LoftPicker>[0]> = {}) {
  let pending: Promise<void> | undefined
  const run = (fn: () => Promise<void>) => {
    pending = fn()
  }
  const flush = () =>
    act(async () => {
      if (pending) await pending
      await Promise.resolve()
    })
  const confirm = vi.fn()
  const close = vi.fn()
  render(
    <LoftPicker
      d={overrides.d ?? design()}
      k={overrides.k ?? '100'}
      selected={overrides.selected ?? ['100', '102']}
      art={overrides.art ?? ({ prev: true } as unknown as Art)}
      run={overrides.run ?? run}
      close={overrides.close ?? close}
      confirm={overrides.confirm ?? confirm}
    />,
  )
  return { flush, confirm, close }
}

describe('活动创作台选用摄影棚版本', () => {
  it('默认未选版本时禁止确认，版本/范围紧凑同排，摘要与确认同在底部', async () => {
    const { flush } = renderPicker({ selected: ['100', '102'] })
    const dialog = await screen.findByRole('dialog', { name: '选用摄影棚场景' })
    expect(dialog.className).toContain('loft-pick')
    const confirm = screen.getByRole('button', { name: '确认用于当前稿' })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByLabelText('摄影棚版本')).toBeNull()
    const top = dialog.querySelector('.loft-top')!
    expect(within(top as HTMLElement).getByText('当前稿')).toBeTruthy()
    expect(within(top as HTMLElement).getByText('未使用摄影棚场景')).toBeTruthy()
    fireEvent.click(within(top as HTMLElement).getByRole('button', { name: /窗边石台 · V2/ }))
    await flush()
    const versionBox = dialog.querySelector('.loft-top .loft-version') as HTMLElement
    expect(within(versionBox).getByText('选择版本')).toBeTruthy()
    const select = within(versionBox).getByLabelText('摄影棚版本') as HTMLSelectElement
    expect(select.options).toHaveLength(2)
    const row = dialog.querySelector('.loft-row')!
    expect(within(row as HTMLElement).getByRole('button', { name: '只改当前稿' })).toBeTruthy()
    const foot = dialog.querySelector('.dlgFoot')!
    expect(foot.textContent).toContain('预计影响 1 张稿件')
    expect(within(foot as HTMLElement).getByRole('button', { name: '取消' })).toBeTruthy()
    expect(
      (within(foot as HTMLElement).getByRole('button', { name: '确认用于当前稿' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false)
  })

  it('列出具体版本，预览前后与影响，确认后可用于当前稿或所选稿', async () => {
    const d = design()
    const art = { prev: true } as unknown as Art
    const { flush, confirm } = renderPicker({ d, art })
    const button = await screen.findByRole('button', { name: /窗边石台 · V2/ })
    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(screen.getByText('未使用摄影棚场景')).toBeTruthy()
    fireEvent.click(button)
    await flush()
    expect(mocks.version).toHaveBeenCalledWith(kitV1.id, 2)
    expect(mocks.load).toHaveBeenCalled()
    expect(screen.getByText(/已载入 窗边石台 · V2/)).toBeTruthy()
    let posters = screen.getAllByTestId('poster')
    expect(posters[0].getAttribute('data-loft')).toBe('none')
    expect(posters[1].getAttribute('data-loft')).toBe('窗边石台 V2')
    expect(screen.getByText('预计影响 1 张稿件')).toBeTruthy()
    expect(screen.getByText(/保留标价、标题、已手调位置与换品/)).toBeTruthy()

    // Choose the earlier version explicitly.
    const select = screen.getByLabelText('摄影棚版本') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'V2（当前版本）',
      'V1（历史版本）',
    ])
    fireEvent.change(select, { target: { value: '1' } })
    await flush()
    expect(mocks.version).toHaveBeenCalledWith(kitV1.id, 1)
    posters = screen.getAllByTestId('poster')
    expect(posters[1].getAttribute('data-loft')).toBe('窗边石台 V1')
    expect(screen.getByText('预计影响 1 张稿件')).toBeTruthy()

    // Switch scope to the selected pages and confirm.
    fireEvent.click(screen.getByRole('button', { name: '用在我选的 2 张' }))
    expect(screen.getByText('预计影响 2 张稿件')).toBeTruthy()
    const okButton = screen.getByRole('button', { name: '确认用于所选 2 张' })
    expect((okButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(okButton)
    expect(confirm).toHaveBeenCalledTimes(1)
    const next = confirm.mock.calls[0][0] as Design
    const nextArt = confirm.mock.calls[0][1]
    expect(nextArt).toEqual({ prev: true, loaded: true })
    expect(next.pages['100'].loft).toEqual({
      id: kitV1.id,
      revision: 1,
      name: '窗边石台',
      scene: kitV1.scene,
    })
    expect(next.pages['102'].loft?.revision).toBe(1)
    expect(next.pages['103']?.loft).toBeUndefined()
    expect(next.phases[1].price).toBe(29900)
    expect(next.pages['100'].moves).toEqual(d.pages['100'].moves)
    expect(next.pages['100'].locked).toEqual(['price'])
  })

  it('默认只应用到当前稿，即使已有选中的其他稿件', async () => {
    const d = design()
    const { flush, confirm } = renderPicker({ d, selected: ['100', '102'] })
    fireEvent.click(await screen.findByRole('button', { name: /窗边石台 · V2/ }))
    await flush()
    expect(screen.getByText('预计影响 1 张稿件')).toBeTruthy()
    const button = screen.getByRole('button', { name: '确认用于当前稿' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    const next = confirm.mock.calls[0][0] as Design
    expect(next.pages['100'].loft?.revision).toBe(2)
    expect(next.pages['102']).toBeUndefined()
    expect(d.pages['102']).toBeUndefined()
  })

  it('当前稿已是该版本时提示且不能重复应用', async () => {
    const d = applyLoft(design(), ['100'], kitV2)
    const { flush, confirm } = renderPicker({ d, selected: [] })
    expect(screen.getByText('正在使用：窗边石台 · V2')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /窗边石台 · V2/ }))
    await flush()
    expect(screen.getByText('当前选择已经是这个摄影棚版本，无需重复应用')).toBeTruthy()
    const button = screen.getByRole('button', { name: '确认用于当前稿' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('同画面改名升版只更新可见版本记录，无需重新复审', async () => {
    const d = applyLoft(design(), ['100'], kitV1)
    const samePixels: LoftKit = {
      ...kitV1,
      revision: 2,
      name: '窗边石台新版',
      scene: structuredClone(kitV1.scene),
    }
    mocks.list.mockResolvedValue([samePixels])
    mocks.version.mockResolvedValue(samePixels)
    const { flush, confirm } = renderPicker({ d, selected: [] })
    expect(screen.getByText('正在使用：窗边石台 · V1')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /窗边石台新版 · V2/ }))
    await flush()
    expect(
      screen.getByText('画面内容与当前稿相同，只更新摄影棚版本记录，无需重新复审'),
    ).toBeTruthy()
    const button = screen.getByRole('button', { name: '确认用于当前稿' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledTimes(1)
    const next = confirm.mock.calls[0][0] as Design
    expect(next.pages['100'].loft?.revision).toBe(2)
    expect(next.pages['100'].loft?.name).toBe('窗边石台新版')
    expect(next.pages['100'].moves).toEqual(d.pages['100'].moves)
  })

  it('读取失败时保留选择并给出可恢复提示，不会应用错误版本', async () => {
    mocks.version.mockRejectedValueOnce(Error('未找到该摄影棚版本'))
    const { flush, confirm } = renderPicker({ selected: [] })
    fireEvent.click(await screen.findByRole('button', { name: /窗边石台 · V2/ }))
    await flush()
    expect(screen.getByText('未找到该摄影棚版本')).toBeTruthy()
    expect(screen.queryByText(/已载入/)).toBeNull()
    const button = screen.getByRole('button', { name: '确认用于当前稿' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button)
    expect(confirm).not.toHaveBeenCalled()
    // Selecting again retries the same version.
    await waitFor(() => expect(screen.getByRole('button', { name: /窗边石台 · V2/ }))?.toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /窗边石台 · V2/ }))
    await flush()
    expect(screen.getByText(/已载入 窗边石台 · V2/)).toBeTruthy()
  })
})

describe('活动创作台摄影棚库读取恢复', () => {
  it('摄影棚库读取失败时保留当前稿并可重试恢复，不会误确认', async () => {
    mocks.list.mockRejectedValueOnce(Error('读取摄影棚库失败，请稍后重试'))
    const { confirm } = renderPicker({ selected: [] })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('读取摄影棚库失败')
    expect(screen.getByText('未使用摄影棚场景')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('button', { name: /窗边石台 · V2/ })).toBeTruthy()
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('正在读取摄影棚库…')).toBeNull()
    expect(
      (screen.getByRole('button', { name: '确认用于当前稿' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })
})
