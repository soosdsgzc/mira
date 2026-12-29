// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activeSlots,
  type Design,
  type Product,
  type SlotView,
} from './api'
import { makeScene } from './model'
import { confirmSamples, sampleSummary } from './state'
import { ReviewBoard } from './ReviewBoard'
import { ProductPanel } from './Panels'
import type { LoftController, SlotStatus } from './useLoft'

vi.mock('./bits', async (origin) => {
  const real = await origin<typeof import('./bits')>()
  return { ...real, SourceImage: () => null }
})

const h64 = (seed: string) => seed.padEnd(64, '0').slice(0, 64)
const id = (n: number) => n.toString(16).padStart(32, '0')

function product(n: number, shape: Product['shape']): Product {
  return {
    id: id(n),
    sku: 'SKU-' + n,
    name: '商品 ' + n,
    image: h64('image' + n),
    original: h64('original' + n),
    shape,
    unit: null,
    stamp: '',
    protect: null,
  }
}

function design(products: Product[], samples: string[]): Design {
  return {
    name: '试样文案',
    scene: makeScene(h64('bg'), null),
    products,
    overrides: {},
    samples,
    expanded: false,
    libraryId: null,
    libraryRevision: 0,
  }
}

function controllerFor(d: Design): LoftController {
  const views = activeSlots(d)
  const statusOf = (view: SlotView): SlotStatus => ({
    view,
    fingerprint: 'fp-' + view.slot,
    proof: {
      slot: view.slot,
      fingerprint: 'fp-' + view.slot,
      hash: h64('hash' + view.slot),
      blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
      url: 'data:image/jpeg;base64,AA==',
      box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
      issues: [],
      width: 1080,
      height: view.format === 'pt' ? 1440 : 1080,
    },
    proofStatus: 'ready',
    proofError: '',
    edited: false,
    approved: false,
    staleApproval: false,
    changed: false,
  })
  return {
    design: d,
    views,
    currentSlot: views[0]?.slot || '',
    slotStatusOf: statusOf,
    server: null,
    busy: '',
    setSelectedSlot: vi.fn(),
    setScope: vi.fn(),
    approveSlots: vi.fn(async () => undefined),
    revokeSlot: vi.fn(async () => undefined),
    proofRetry: vi.fn(),
    confirmSample: vi.fn(),
  } as unknown as LoftController
}

afterEach(() => cleanup())

describe('代表试样全部入选与空试样的动态提示', () => {
  it('3 款全部入选且覆盖三类外形：不再显示展开其余 0 款，可确认进入整批', () => {
    const products = [
      product(1, 'tall'),
      product(2, 'jar'),
      product(3, 'box'),
    ]
    const d = design(products, products.map((p) => p.id))
    const c = controllerFor(d)
    const { container } = render(
      <ReviewBoard c={c} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: '三类试拍' })).toBeTruthy()
    const hint = container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('横向对比 3 款')
    expect(hint).toContain('确认试样后进入整批审批与交付')
    expect(hint).not.toContain('展开其余 0')
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('已选代表试样 3 款：高瓶、矮罐、盒装（6 张）')
    expect(banner).toContain('已包含全部 3 款商品')
    expect(banner).not.toContain('其余 0')
    const confirm = screen.getByRole('button', { name: '已看过试拍，确认试样 · 展开全部' })
    expect((confirm as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(confirm)
    expect(c.confirmSample).toHaveBeenCalledTimes(1)
  })

  it('2 款全部入选但类型不全：只按实际款数、类型与全部入选描述，不杜撰未入样默认摆法', () => {
    const products = [product(1, 'tall'), product(2, 'jar')]
    const d = design(products, products.map((p) => p.id))
    expect(sampleSummary(d).uncoveredShapes).toEqual([])
    const c = controllerFor(d)
    const { container } = render(
      <ReviewBoard c={c} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: '2 款试拍' })).toBeTruthy()
    const hint = container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('横向对比 2 款')
    expect(hint).not.toContain('未入样')
    expect(hint).not.toContain('按默认摆法生成')
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('已选代表试样 2 款：高瓶、矮罐（4 张）')
    expect(banner).toContain('已包含全部 2 款商品')
    expect(banner).not.toContain('未入样')
    expect(banner).not.toContain('按默认摆法生成')
    expect(banner).not.toContain('其余 0')
  })

  it('3 款全部入选但全为同一类型：标题不冒充三类试拍，也不提示不存在的默认摆法', () => {
    const products = [product(1, 'tall'), product(2, 'tall'), product(3, 'tall')]
    const d = design(products, products.map((p) => p.id))
    expect(sampleSummary(d).uncoveredShapes).toEqual([])
    const c = controllerFor(d)
    const { container } = render(
      <ReviewBoard c={c} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: '3 款试拍' })).toBeTruthy()
    expect(container.querySelector('.loft-trial-banner')!.textContent).not.toContain('未入样')
    expect(container.textContent).not.toContain('按默认摆法生成')
  })

  it('仅未入选且外形确实未覆盖时提示默认摆法，同类已覆盖不误报', () => {
    const products = [product(1, 'tall'), product(2, 'jar'), product(3, 'box')]
    const partial = design(products, [products[0].id])
    expect(sampleSummary(partial).uncoveredShapes).toEqual(['jar', 'box'])
    const partialBoard = render(
      <ReviewBoard c={controllerFor(partial)} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    const hint = partialBoard.container.querySelector('.loft-review-hint')!.textContent!
    expect(hint).toContain('未入样的矮罐、盒装按默认摆法生成')
    expect(partialBoard.container.querySelector('.loft-trial-banner')!.textContent).toContain(
      '未入样的矮罐、盒装按默认摆法生成',
    )
    partialBoard.unmount()

    const sameShape = [product(4, 'tall'), product(5, 'tall')]
    const covered = design(sameShape, [sameShape[0].id])
    const summary = sampleSummary(covered)
    expect(summary.remaining).toBe(1)
    expect(summary.missingShapes).toEqual(['jar', 'box'])
    expect(summary.uncoveredShapes).toEqual([])
    const coveredBoard = render(
      <ReviewBoard c={controllerFor(covered)} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(coveredBoard.container.textContent).not.toContain('按默认摆法生成')
    expect(coveredBoard.container.querySelector('.loft-review-hint')!.textContent).toContain(
      '展开其余 1 款',
    )
  })

  it('单款全部入选时不出现“其余”或默认摆法误导', () => {
    const products = [product(1, 'tall')]
    const d = design(products, [products[0].id])
    const summary = sampleSummary(d)
    expect(summary.remaining).toBe(0)
    expect(summary.uncoveredShapes).toEqual([])
    const board = render(
      <ReviewBoard c={controllerFor(d)} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: '1 款试拍' })).toBeTruthy()
    const text = board.container.textContent!
    expect(text).not.toContain('其余')
    expect(text).not.toContain('按默认摆法生成')
    expect(text).toContain('已包含全部 1 款商品')
  })

  it('空试样存在时不能确认展开，界面给出先选试样提示且按钮禁用', () => {
    const products = [product(1, 'tall'), product(2, 'jar')]
    const d = design(products, [])
    const summary = sampleSummary(d)
    expect(summary).toMatchObject({ count: 0, remaining: 2, views: 0 })
    expect(summary.shapes).toEqual([])
    expect(confirmSamples(d).expanded).toBe(false)
    const normal = design(products, [products[0].id, products[1].id])
    expect(confirmSamples(normal).expanded).toBe(true)
    const c = controllerFor(d)
    const { container } = render(
      <ReviewBoard c={c} onEdit={vi.fn()} onDeliver={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: '尚未选择试样' })).toBeTruthy()
    expect(container.querySelector('.loft-review-hint')!.textContent).toContain(
      '请先在左栏选择 1~3 款代表试样',
    )
    const banner = container.querySelector('.loft-trial-banner')!.textContent!
    expect(banner).toContain('还没有代表试样')
    expect(banner).toContain('当前 2 款商品尚未进入试拍')
    const confirm = screen.getByRole('button', {
      name: '已看过试拍，确认试样 · 展开全部',
    }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(c.confirmSample).not.toHaveBeenCalled()
    expect(screen.getByText('还没有可试拍的画面')).toBeTruthy()
  })
})



describe('代表试样面板的余量与空试样提示', () => {
  function panelController(d: Design) {
    return {
      ...controllerFor(d),
      conflict: false,
      error: '',
      notify: vi.fn(),
      reportError: vi.fn(),
      dismissError: vi.fn(),
      saveNow: vi.fn(),
      addProducts: vi.fn(),
      removeProduct: vi.fn(),
      updateProductField: vi.fn(),
      updateShape: vi.fn(),
      cutoutProduct: vi.fn(),
      useOriginalImage: vi.fn(),
      replaceImage: vi.fn(),
      toggleSample: vi.fn(),
      selectProduct: vi.fn(),
      setCenterMode: vi.fn(),
      setSelectedSlot: vi.fn(),
    } as unknown as LoftController
  }

  it('全部入选时面板说明不显示“展开其余 0 款”，确认按钮可用', () => {
    const products = [product(1, 'tall'), product(2, 'jar'), product(3, 'box')]
    const d = design(products, products.map((p) => p.id))
    const c = panelController(d)
    const { container } = render(<ProductPanel c={c} />)
    const text = container.querySelector('.loft-panel-products')!.textContent!
    expect(text).toContain('已选 3 款代表试样（6 张）；确认后再展开全部 3 款共 6 张。')
    expect(text).not.toContain('其余 0')
    expect(text).not.toContain('三类外形的 6 张试拍')
    const preview = screen.getByRole('button', { name: '先看 6 张试拍' })
    expect(preview.getAttribute('title')).toContain('3 款代表试样的 6 张试拍')
    const confirm = screen.getByRole('button', { name: /已看过试拍，确认试样/ })
    expect(confirm.getAttribute('title')).toBe('确认试样后进入整批审批与交付')
    expect((confirm as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(confirm)
    expect(c.confirmSample).toHaveBeenCalledTimes(1)
  })

  it('空试样面板不能确认展开，并提示先选代表试样', () => {
    const products = [product(1, 'tall'), product(2, 'jar')]
    const d = design(products, [])
    const c = panelController(d)
    const { container } = render(<ProductPanel c={c} />)
    const text = container.querySelector('.loft-panel-products')!.textContent!
    expect(text).toContain('请先选 1~3 款代表试样')
    expect(text).toContain('全部 2 款共 4 张')
    const preview = screen.getByRole('button', { name: '先看 0 张试拍' }) as HTMLButtonElement
    expect(preview.disabled).toBe(true)
    const confirm = screen.getByRole('button', { name: /已看过试拍，确认试样/ }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(c.confirmSample).not.toHaveBeenCalled()
  })
})


describe('代表试样面板的空商品与未覆盖提示', () => {
  function panelController(d: Design) {
    return {
      ...controllerFor(d),
      conflict: false,
      error: '',
      notify: vi.fn(),
      reportError: vi.fn(),
      dismissError: vi.fn(),
      saveNow: vi.fn(),
      addProducts: vi.fn(),
      removeProduct: vi.fn(),
      updateProductField: vi.fn(),
      updateShape: vi.fn(),
      cutoutProduct: vi.fn(),
      useOriginalImage: vi.fn(),
      replaceImage: vi.fn(),
      toggleSample: vi.fn(),
      selectProduct: vi.fn(),
      setCenterMode: vi.fn(),
      setSelectedSlot: vi.fn(),
    } as unknown as LoftController
  }

  it('空商品时隐藏代表试样区域，让位给商品添加且不出现 0 款空按钮', () => {
    const c = panelController(design([], []))
    render(<ProductPanel c={c} />)
    expect(screen.queryByText('代表试样')).toBeNull()
    expect(screen.queryByRole('button', { name: /先看 0 张试拍/ })).toBeNull()
    expect(screen.queryByText(/展开全部 0 款/)).toBeNull()
    expect(screen.getByRole('button', { name: '添加商品' })).toBeTruthy()
    expect(screen.getByText('商品与分组')).toBeTruthy()
  })

  it('全部入选时不提示未覆盖默认摆法，单款不出现“其余”', () => {
    const products = [product(1, 'tall')]
    const d = design(products, [products[0].id])
    const { container } = render(<ProductPanel c={panelController(d)} />)
    const text = container.textContent!
    expect(text).not.toContain('其余')
    expect(text).not.toContain('按默认摆法生成')
    expect(text).toContain('已选 1 款代表试样（2 张）')
  })

  it('只有未入选且外形未覆盖的商品才提示默认摆法，同类已覆盖不提示', () => {
    const products = [product(1, 'tall'), product(2, 'jar'), product(3, 'box')]
    const partial = render(
      <ProductPanel c={panelController(design(products, [products[0].id]))} />,
    )
    expect(partial.container.textContent).toContain('其余 2 款中，矮罐、盒装外形未覆盖')
    expect(partial.container.textContent).toContain('会按默认摆法生成')
    partial.unmount()

    const sameShape = [product(4, 'tall'), product(5, 'tall')]
    const covered = render(
      <ProductPanel c={panelController(design(sameShape, [sameShape[0].id]))} />,
    )
    expect(covered.container.textContent).toContain('其余 1 款')
    expect(covered.container.textContent).not.toContain('按默认摆法生成')
  })
})


describe('已交付商品移出确认与复审说明文案', () => {
  function removalController(d: Design, delivered: boolean) {
    const base = controllerFor(d)
    const product = d.products[0]
    const last = {
      id: 'a'.repeat(32),
      version: 2,
      time: '2026-12-29T10:00:00Z',
      mode: 'full',
      changed: [],
      removed: [],
      files: delivered
        ? { [product.id + '-sq']: 'h'.repeat(64), [product.id + '-pt']: 'h'.repeat(64) }
        : {},
      signatures: {},
      names: {},
      prices: {},
    }
    return {
      ...base,
      currentView: base.views[0],
      server: {
        id: 'f'.repeat(32),
        revision: 2,
        updated: '2026-12-29T10:00:00Z',
        design: d,
        signatures: {},
        approved: {},
        notes: {},
        last,
        changed: [],
        removed: [],
        expired: false,
        warnings: [],
      },
      conflict: false,
      error: '',
      notify: vi.fn(),
      reportError: vi.fn(),
      dismissError: vi.fn(),
      saveNow: vi.fn(),
      addProducts: vi.fn(),
      removeProduct: vi.fn(),
      updateProductField: vi.fn(),
      updateShape: vi.fn(),
      cutoutProduct: vi.fn(),
      useOriginalImage: vi.fn(),
      replaceImage: vi.fn(),
      toggleSample: vi.fn(),
      selectProduct: vi.fn(),
      setCenterMode: vi.fn(),
      setSelectedSlot: vi.fn(),
    } as unknown as LoftController
  }

  it('已交付商品移出前 Sheet 明示商品名货号、两画幅、原件旧包和下次清单核对移除；取消与 Esc 保留', () => {
    const products = [product(1, 'tall'), product(2, 'jar')]
    const d = design(products, products.map((p) => p.id))
    const c = removalController(d, true)
    render(<ProductPanel c={c} />)
    const remove = screen.getByRole('button', { name: '移出' }) as HTMLButtonElement
    remove.focus()
    fireEvent.click(remove)
    expect(c.removeProduct).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: '移出已交付商品？' })
    const text = dialog.textContent || ''
    expect(text).toContain('商品 1')
    expect(text).toContain('SKU-1')
    expect(text).toContain('方图、竖版两个画幅')
    expect(text).toContain('商品原件')
    expect(text).toContain('旧包')
    expect(text).toContain('下次交付')
    expect(text).toContain('清单')
    expect(text).toContain('核对移除')
    expect(text).toContain('V2')
    fireEvent.click(within(dialog).getByRole('button', { name: /取消，保留商品/ }))
    expect(screen.queryByRole('dialog', { name: '移出已交付商品？' })).toBeNull()
    expect(c.removeProduct).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(remove)

    fireEvent.click(remove)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '移出已交付商品？' })).toBeNull()
    expect(c.removeProduct).not.toHaveBeenCalled()

    fireEvent.click(remove)
    const again = screen.getByRole('dialog', { name: '移出已交付商品？' })
    fireEvent.click(within(again).getByRole('button', { name: /确认移出商品/ }))
    expect(c.removeProduct).toHaveBeenCalledExactlyOnceWith(products[0].id)
    expect(screen.queryByRole('dialog', { name: '移出已交付商品？' })).toBeNull()
  })

  it('未交付商品仍保持一键移出，不弹确认 Sheet', () => {
    const products = [product(1, 'tall'), product(2, 'jar')]
    const d = design(products, products.map((p) => p.id))
    const c = removalController(d, false)
    render(<ProductPanel c={c} />)
    fireEvent.click(screen.getByRole('button', { name: '移出' }))
    expect(c.removeProduct).toHaveBeenCalledExactlyOnceWith(products[0].id)
    expect(screen.queryByRole('dialog', { name: '移出已交付商品？' })).toBeNull()
  })

  it('成片放大说明不带辅助线，不再出现清洁 JPEG/成片摘要技术话术', () => {
    const products = [product(1, 'tall')]
    const d = design(products, [products[0].id])
    render(<ReviewBoard c={controllerFor(d)} onEdit={vi.fn()} onDeliver={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^放大查看 商品 1 方图/ }))
    const dialog = screen.getByRole('dialog', { name: /^商品 1 · 方图/ })
    const text = dialog.textContent || ''
    expect(text).toContain('成片不带辅助线，辅助线只在编辑画布显示')
    expect(text).not.toContain('清洁 JPEG')
    expect(text).not.toContain('成片摘要')
  })
})
