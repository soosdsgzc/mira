// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { isTauri, invoke } from '@tauri-apps/api/core'
import { download, getBlob, pathGuard, StudioError } from './api'
import { templateApi, type SelectionDetail, type SelectionCandidate } from './templates'
import { DeliverySetup } from './DeliverySetup'
import { DeliveryProof } from './DeliveryProof'
import DeliveryWorkspace from './DeliveryWorkspace'
import type { DeskProps } from './DeskWindows'
import {
  deliveryApi,
  frameWarning,
  jobSchema,
  placement,
  planKey,
  presets,
  readDraft,
  savePresets,
  settingsSchema,
  sizeProblem,
  sizes,
  skuGroup,
  starter,
  type Delivery,
  type Item,
  type ProductFile,
  type Start,
} from './delivery'

vi.mock('@tauri-apps/api/core', async (origin) => ({
  ...(await origin<typeof import('@tauri-apps/api/core')>()),
  isTauri: vi.fn(() => false),
  invoke: vi.fn(),
}))
vi.mock('./api', async (origin) => ({
  ...(await origin<typeof import('./api')>()),
  getBlob: vi.fn(),
  download: vi.fn(),
}))

const id = (n: number) => n.toString(16).padStart(32, '0')
const checksum = (n: number) => id(n).repeat(2)
const updated = '2026-12-27T03:04:05Z'
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const btn = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 2600 })
const tick = (name: string | RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const set = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })

function source(n: number, values: Partial<SelectionCandidate> = {}): SelectionCandidate {
  return {
    id: id(n),
    index: n,
    product_id: id(20 + n),
    sku_id: 'M-' + n,
    product_name: '夏日香氛' + n,
    price: '¥99',
    shot: '主图',
    channel_key: 'square',
    width: 800,
    height: 800,
    status: 'approved',
    editable: true,
    available: true,
    sha256: checksum(n),
    file_url: '/api/v1/preview/' + id(n),
    thumbnail_url: '/api/v1/thumb/' + id(n),
    ...values,
  } as SelectionCandidate
}
function batch(candidates = [source(1), source(2)]): SelectionDetail {
  return {
    id: id(30),
    name: '上新系列',
    source_kind: 'campaign',
    updated,
    revision: 3,
    total: candidates.length,
    candidates,
    source_id: id(31),
    draft_id: null,
    job_id: null,
    draft_revision: null,
    template_name: '',
    created_at: updated,
    removed_count: 0,
    counts: { approved: candidates.filter((c) => c.status === 'approved' && c.available).length },
  }
}
function file(product: number, count = 2): ProductFile {
  const uid = id(400 + product)
  return {
    id: uid,
    status: 'succeeded',
    size: 3,
    sha256: checksum(401 + product),
    file_url: '/api/v1/studio-batch/delivery-files/' + uid + '/file',
    download_name: '本机交付' + product + '.zip',
    product,
    count,
  }
}
function proof(status: Delivery['status'] = 'ready', products = 2): Delivery {
  const candidates = Array.from({ length: products }, (_, i) => id(i + 1))
  const items: Item[] = candidates.flatMap((candidate_id, i) =>
    starter.targets.map(({ width, height }, target) => ({
      candidate_id,
      number: i * 2 + target + 1,
      source_sha256: checksum(i + 1),
      source_width: 800,
      source_height: 800,
      original_index: i + 1,
      product: i + 1,
      folder: '目录' + (i + 1),
      sku: 'M-' + (i + 1),
      title: '夏日香氛' + (i + 1),
      shot: '主图',
      price: '¥99',
      language: '',
      color: '',
      width,
      height,
      target,
      filename: i + 1 + '-' + target + '.jpg',
      size: 123,
      quality: 92,
      sha256: checksum(200 + i * 2 + target),
      warnings: target ? ['upscale' as const] : [],
      error: '',
    })),
  )
  const files =
    status === 'succeeded'
      ? [file(0, items.length), ...(products > 1 ? candidates.map((_, i) => file(i + 1)) : [])]
      : []
  return {
    id: id(80),
    selection_id: id(30),
    candidate_ids: candidates,
    revision: 3,
    name: '上新系列',
    status,
    created: updated,
    updated,
    total: items.length,
    done: items.length,
    products,
    warnings: products,
    blocked: 0,
    error: '',
    error_code: '',
    settings: starter,
    compliance: {
      passed: true,
      hits: [],
      checked_text_count: products * 3,
      wordlist_version: 'test',
      ocr_claimed: false,
      note: '',
    },
    image_bytes: items.length * 123,
    proof: checksum(300),
    items,
    files,
  }
}
function setup(detail = batch(), opt: Partial<Start> = {}) {
  vi.spyOn(templateApi, 'selection').mockResolvedValue(detail)
  const props = {
    start: { selection: detail.id, ...opt },
    checked: vi.fn(),
    sources: vi.fn(),
    selection: vi.fn(),
    catalog: vi.fn(),
    finals: vi.fn(),
    lock: vi.fn(),
  }
  render(<DeliverySetup {...props} />)
  return props
}
function review(initial = proof()) {
  const props = {
    uid: initial.id,
    initial,
    history: vi.fn(),
    reuse: vi.fn(),
    finish: vi.fn(),
    lock: vi.fn(),
    open: vi.fn(),
    selection: vi.fn(),
    catalog: vi.fn(),
    finals: vi.fn(),
  }
  render(<DeliveryProof {...props} />)
  return props
}
function workspace() {
  const props = {
    s: { showWork: vi.fn() },
    win: { view: 'delivery' },
    close: vi.fn(),
  } as unknown as DeskProps
  return render(<DeliveryWorkspace {...props} />)
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  HTMLElement.prototype.scrollIntoView ??= vi.fn()
  URL.createObjectURL = vi.fn(() => 'blob:delivery')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(isTauri).mockReturnValue(false)
  vi.mocked(getBlob).mockResolvedValue(new Blob(['img'], { type: 'image/png' }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sessionStorage.removeItem(planKey(id(30)))
  localStorage.removeItem('mira.delivery.sizes')
  history.replaceState(null, '', '/')
})

describe('交付规格与本机契约', () => {
  it('默认完整显示，裁切与放大单独提示', () => {
    expect(settingsSchema.parse(starter)).toEqual(starter)
    expect(frameWarning(source(1), sizes[0], starter)).toEqual([])
    expect(frameWarning(source(1), sizes[1], starter)).toEqual(['会放大像素'])
    expect(frameWarning(source(1), sizes[1], { ...starter, fit: 'cover' })).toEqual([
      '边缘会裁切',
      '会放大像素',
    ])
    expect(placement(source(1), sizes[1], starter)).toMatchObject({
      height: '75%',
      width: '100%',
      top: '12.5%',
    })
    expect(placement(source(1), sizes[1], { ...starter, fit: 'cover', x: 1 }).left).toBe(
      (-300 / 900) * 100 + '%',
    )
  })
  it('奇数留白和负偏移与本机图片合成使用相同的舍入规则', () => {
    const size = { width: 105, height: 100, name: '卡片' }
    expect(placement(source(1), size, starter).left).toBe((2 / 105) * 100 + '%')
    expect(placement(source(1), size, { ...starter, fit: 'cover' }).top).toBe('-2%')
  })
  it('拒绝重复宽高、无效标签、越界边长与第七种规格', () => {
    expect(sizeProblem({ ...sizes[0], name: '同尺寸' }, starter.targets)).toMatch(/相同/)
    expect(sizeProblem({ ...sizes[0], width: 63 }, [])).toMatch(/64/)
    expect(sizeProblem({ ...sizes[0], height: 4097 }, [])).toMatch(/4096/)
    expect(sizeProblem({ ...sizes[0], name: '\t' }, [])).toMatch(/规格名称/)
    expect(sizeProblem(sizes[0], sizes)).toMatch(/最多/)
    expect(sizeProblem({ name: '横幅', width: 64, height: 4096 }, [])).toBe('')
  })
  it('JPG 不带透明，预设不能携带路径或失效的规格', () => {
    for (const opt of [
      { transparent: true },
      { quality: 59 },
      { limit_kb: 20001 },
      { x: 1.1 },
      { targets: [sizes[1], sizes[1]] },
      { targets: [] },
    ]) {
      expect(settingsSchema.safeParse({ ...starter, ...opt }).success).toBe(false)
    }
    savePresets([{ name: '我的店', settings: { ...starter, format: 'png', transparent: true } }])
    expect(presets()[0].settings.transparent).toBe(true)
    localStorage.setItem('mira.delivery.sizes', '[')
    expect(presets()).toEqual([])
    expect(() =>
      savePresets(Array.from({ length: 31 }, (_, i) => ({ name: String(i), settings: starter }))),
    ).toThrow(/30/)
  })
  it('草稿只对同一批次和版本生效，损坏数据不会覆盖默认值', () => {
    sessionStorage.setItem(
      planKey(id(30)),
      JSON.stringify({ revision: 3, ids: [id(1)], focus: id(1), settings: starter }),
    )
    expect(readDraft(id(30), 3)?.ids).toEqual([id(1)])
    expect(readDraft(id(30), 4)).toBeUndefined()
    sessionStorage.setItem(planKey(id(30)), 'null')
    expect(readDraft(id(30), 3)).toBeUndefined()
  })
  it('同一 SKU 分到同组，缺少 SKU 用商品标识而非相似名字', () => {
    expect(skuGroup(source(1))).toBe(skuGroup(source(2, { sku_id: '  M-1 ' })))
    expect(skuGroup(source(1, { sku_id: '' }))).not.toBe(
      skuGroup(source(2, { sku_id: ' ', product_name: '夏日香氛1' })),
    )
  })
  it('只为本机交付记录开放数字偏移量', () => {
    const root = '/api/v1/studio-batch/deliveries'
    expect(pathGuard(root + '?offset=40')).toBe(root + '?offset=40')
    for (const path of [
      root + '?offset=-1',
      root + '?offset=40&file=/tmp',
      root + '?offset=22#',
      root + '/x?offset=1',
      'https://test.invalid' + root,
    ]) {
      expect(() => pathGuard(path)).toThrow()
    }
  })
  it('确认前校验每个规格、原稿、风险数、摘要和商品包完整性', () => {
    const d = proof('succeeded')
    expect(jobSchema.parse(d)).toEqual(d)
    expect(jobSchema.safeParse(proof('succeeded', 1)).success).toBe(true)
    const first = d.items[0]
    for (const patch of [
      { proof: '' },
      { done: 5 },
      { total: 1600 },
      { image_bytes: 1 },
      { warnings: 0 },
      { candidate_ids: [id(1), id(1)] },
      { files: d.files.slice(0, 2) },
      { files: [d.files[0], d.files[1], d.files[1]] },
      { files: [{ ...d.files[0], file_url: 'https://test.invalid' }, ...d.files.slice(1)] },
      ...[
        { number: 3 },
        { width: 100 },
        { target: 1 },
        { error: '超限' },
        { candidate_id: id(9) },
      ].map((c) => ({ items: [{ ...first, ...c }, ...d.items.slice(1)] })),
    ]) {
      expect(jobSchema.safeParse({ ...d, ...patch }).success).toBe(false)
    }
  })
  it('浏览器拒绝截断的文件和非 ZIP，不向页面传递外部路径', async () => {
    for (const b of [
      new Blob(['AB'], { type: 'application/zip' }),
      new Blob(['ABC'], { type: 'text/html' }),
    ]) {
      vi.mocked(getBlob).mockResolvedValueOnce(b)
      await expect(deliveryApi.save(file(0))).rejects.toThrow(/未下载完整/)
    }
    await expect(deliveryApi.save({ ...file(0), download_name: '../x.zip' })).rejects.toThrow()
    expect(download).not.toHaveBeenCalled()
    const blob = new Blob(['123'], { type: 'application/zip' })
    vi.mocked(getBlob).mockResolvedValueOnce(blob)
    await expect(deliveryApi.save(file(0))).resolves.toContain('已开始下载')
    expect(download).toHaveBeenCalledWith(blob, file(0).download_name)
  })
  it('桌面版只交给原生桥一个已验证的文件标识', async () => {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockResolvedValue('本机交付1.zip')
    await expect(deliveryApi.save(file(1))).resolves.toContain('已存入下载文件夹')
    expect(invoke).toHaveBeenCalledWith('download_selection_export', {
      exportId: file(1).id,
      delivery: true,
    })
    expect(getBlob).not.toHaveBeenCalled()
  })
})

describe('通过稿到交付设置', () => {
  it('明确通过且文件有效的稿件才可选择，其余回选稿', async () => {
    const { selection } = setup(
      batch([
        source(1, { status: 'unselected' }),
        source(2, { status: 'rejected' }),
        source(3, { available: false }),
      ]),
    )
    fireEvent.click(await btn('去选稿'))
    expect(selection).toHaveBeenCalledWith(id(30))
    expect(screen.queryByText(/检查 .*张/)).toBeNull()
  })
  it('只提交当前勾选的子集和原版本，连点只检查一次', async () => {
    const req = vi.spyOn(deliveryApi, 'create').mockResolvedValue(proof('ready', 1))
    const { checked } = setup(
      batch([source(1), source(2), source(3, { status: 'needs_revision' })]),
    )
    await btn('检查 4 张')
    tick('交付第 2 张')
    const action = await btn('检查 2 张')
    fireEvent.click(action)
    fireEvent.click(action)
    await waitFor(() => expect(checked).toHaveBeenCalledOnce())
    expect(req).toHaveBeenCalledOnce()
    expect(req).toHaveBeenCalledWith(
      expect.stringMatching(/^[a-f0-9]{32}$/),
      id(30),
      3,
      [id(1)],
      starter,
    )
    expect(readDraft(id(30), 3)?.ids).toEqual([id(1)])
  })
  it('修改后无有效勾选的旧记录不自动扩大到新通过稿', async () => {
    setup(batch(), { revision: 2, ids: [id(5)] })
    expect((await btn('检查 0 张')).hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/选稿有更新/)).toBeTruthy()
    tick('交付第 1 张')
    expect((await btn('检查 2 张')).hasAttribute('disabled')).toBe(false)
  })
  it('搜索后全选和取消只影响当前结果', async () => {
    setup(batch(Array.from({ length: 6 }, (_, i) => source(i + 1))))
    await btn('检查 12 张')
    set('查找通过稿', 'M-5')
    tick('全选结果')
    expect(await btn('检查 10 张')).toBeTruthy()
    set('查找通过稿', '')
    expect(screen.getByLabelText<HTMLInputElement>('全部通过稿').indeterminate).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>('交付第 3 张').checked).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>('交付第 5 张').checked).toBe(false)
  })
  it('可移除、添加与编辑尺寸，不能重名冒充不同尺寸', async () => {
    setup()
    fireEvent.click(await btn('移除竖版主图'))
    expect((await btn('移除方形主图')).hasAttribute('disabled')).toBe(true)
    click('添加尺寸')
    const dialog = within(screen.getByRole('dialog', { name: '添加输出尺寸' }))
    set('名称', '新图')
    set(/宽度/, '800')
    set(/高度/, '800')
    fireEvent.click(dialog.getByRole('button', { name: '添加尺寸' }))
    expect(screen.getByText(/已选相同尺寸/)).toBeTruthy()
    set(/宽度/, '700')
    fireEvent.click(dialog.getByRole('button', { name: '添加尺寸' }))
    click('编辑新图')
    set(/高度/, '900')
    click('保存尺寸')
    expect(readDraft(id(30), 3)?.settings.targets[1]).toEqual({
      name: '新图',
      width: 700,
      height: 900,
    })
    expect(await btn('检查 4 张')).toBeTruthy()
  })
  it('裁切、透明和文件质量切换后保持一致，回到 JPG 自动铺底', async () => {
    setup()
    fireEvent.click(await btn('裁剪铺满'))
    click('PNG')
    tick('保留透明')
    expect(readDraft(id(30), 3)?.settings).toMatchObject({
      fit: 'cover',
      transparent: true,
      format: 'png',
    })
    click('WebP')
    set(/质量/, '83')
    click('JPG')
    expect(screen.queryByText('保留透明')).toBeNull()
    expect(readDraft(id(30), 3)?.settings).toMatchObject({
      format: 'jpg',
      quality: 83,
      transparent: false,
    })
    set(/单张上限/, '20001')
    expect((await btn('检查 4 张')).hasAttribute('disabled')).toBe(true)
    set(/单张上限/, '64')
    expect((await btn('检查 4 张')).hasAttribute('disabled')).toBe(false)
  })
  it('保存与复用规格不记录选稿和 SKU，移除前需确认', async () => {
    setup()
    fireEvent.click(await btn('PNG'))
    click('存为常用')
    set('名称', '上新')
    click('保存规格')
    expect(presets()).toEqual([{ name: '上新', settings: { ...starter, format: 'png' } }])
    click('JPG')
    set('使用常用规格', '上新')
    expect(readDraft(id(30), 3)?.settings.format).toBe('png')
    click('移除常用规格')
    expect(presets()).toHaveLength(1)
    click('确认移除')
    expect(presets()).toHaveLength(0)
    expect(readDraft(id(30), 3)?.settings.format).toBe('png')
  })
  it('检查响应丢失就使用同一请求号找回，避免重复提交', async () => {
    const sent = vi
      .spyOn(deliveryApi, 'create')
      .mockRejectedValue(new StudioError('OFFLINE', '断开'))
    const { checked } = setup()
    fireEvent.click(await btn('检查 4 张'))
    await waitFor(() => expect(checked).toHaveBeenCalledOnce())
    expect(checked).toHaveBeenCalledWith(
      sent.mock.calls[0][0],
      expect.objectContaining({ ids: [id(1), id(2)], revision: 3 }),
    )
  })
  it('检查时发生批次冲突，锁住旧设置并引导回选稿', async () => {
    vi.spyOn(deliveryApi, 'create').mockRejectedValue(
      new StudioError('APPROVAL_CHANGED', '通过稿已变化'),
    )
    const { selection } = setup()
    fireEvent.click(await btn('检查 4 张'))
    fireEvent.click(await btn('返回选稿同步'))
    expect(selection).toHaveBeenCalledWith(id(30), id(1))
    expect((await btn('检查 4 张')).hasAttribute('disabled')).toBe(true)
  })
})

describe('核对与本机下载', () => {
  it('筛选只改变查看范围，全部风险和清单分别勾选后才允许打包', async () => {
    const d = proof()
    const send = vi.spyOn(deliveryApi, 'confirm').mockResolvedValue(proof('succeeded'))
    review(d)
    click('提醒 2')
    expect(screen.getByText(/打包范围仍为全部 4 张/)).toBeTruthy()
    const btnConfirm = await btn('确认打包 4 张')
    fireEvent.click(btnConfirm)
    tick(/确认打包本次清单/)
    expect(btnConfirm.hasAttribute('disabled')).toBe(true)
    expect(send).not.toHaveBeenCalled()
    tick(/已核对 2 张/)
    fireEvent.click(btnConfirm)
    fireEvent.click(btnConfirm)
    expect(await btn('下载总包')).toBeTruthy()
    expect(send).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(d, true)
  })
  it('搜索或筛选无匹配时不预览其他文件，并可清除条件恢复核对', async () => {
    const d = proof('ready', 4)
    review(d)
    click('提醒 4')
    set('查找交付文件', '不存在')
    await screen.findByText(/当前搜索或筛选没有匹配项/)
    expect(screen.queryByRole('region', { name: '成片预览' })).toBeNull()
    expect(screen.queryByLabelText('核对交付')).toBeNull()
    expect(screen.getByLabelText('没有匹配文件')).toBeTruthy()
    expect(screen.getAllByText('未找到匹配文件').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索和筛选' }))
    await waitFor(() =>
      expect(screen.queryByText(/当前搜索或筛选没有匹配项/)).toBeNull(),
    )
    expect((screen.getByLabelText('查找交付文件') as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('region', { name: '成片预览' })).toBeTruthy()
    expect(screen.getByLabelText('核对交付')).toBeTruthy()
    expect(screen.getByRole('button', { name: '全部' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('没有提醒的清单仍需人工确认，没有多余的风险勾选', async () => {
    const d = proof()
    d.items.forEach((i) => (i.warnings = []))
    d.warnings = 0
    const send = vi.spyOn(deliveryApi, 'confirm').mockResolvedValue(proof('succeeded'))
    review(d)
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    tick(/确认打包本次清单/)
    click('确认打包 4 张')
    await btn('下载总包')
    expect(send).toHaveBeenCalledWith(d, false)
  })
  it('单张超限不能下载或打包，返回修改带上当前规格与选稿范围', async () => {
    const d = proof('blocked')
    d.items[2].error = '超过 1 KB'
    d.blocked = 1
    const { open } = review(d)
    expect(screen.getByText('超过 1 KB')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    click('调整规格')
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ focus: id(2), ids: d.candidate_ids, settings: d.settings }),
    )
  })
  it('可编辑文案命中限制词时精确回到对应原稿', () => {
    const d = proof('blocked')
    d.blocked = 2
    d.compliance = {
      ...d.compliance!,
      passed: false,
      hits: [{ candidate_id: id(2), term: '第一' }],
    }
    const { selection } = review(d)
    expect(screen.getByText(/文案需修改 · 第一/)).toBeTruthy()
    click('返回选稿')
    expect(selection).toHaveBeenCalledWith(id(30), id(2))
  })
  it('确认时选稿已变，阻止旧清单再次提交', async () => {
    vi.spyOn(deliveryApi, 'confirm').mockRejectedValue(
      new StudioError('REVISION_CONFLICT', '请同步'),
    )
    const { selection } = review()
    tick(/已核对/)
    tick(/确认打包本次清单/)
    click('确认打包 4 张')
    fireEvent.click(await btn('回到选稿同步'))
    expect(selection).toHaveBeenCalledWith(id(30))
    expect((await btn('确认打包 4 张')).hasAttribute('disabled')).toBe(true)
  })
  it('打包响应断线后查询同一记录恢复，不自动再次提交', async () => {
    const confirm = vi
      .spyOn(deliveryApi, 'confirm')
      .mockRejectedValue(new StudioError('OFFLINE', '断开'))
    const find = vi.spyOn(deliveryApi, 'get').mockResolvedValue(proof('succeeded'))
    review()
    tick(/已核对/)
    tick(/确认打包本次清单/)
    click('确认打包 4 张')
    expect(await btn('下载总包')).toBeTruthy()
    expect(find).toHaveBeenCalledWith(id(80))
    expect(confirm).toHaveBeenCalledOnce()
  })
  it('停止后忽略迟来的检查响应，参数仍可复用', async () => {
    let finish!: (d: Delivery) => void
    const pending = new Promise<Delivery>((resolve) => (finish = resolve))
    vi.spyOn(deliveryApi, 'get').mockReturnValue(pending)
    const cancel = vi.spyOn(deliveryApi, 'cancel').mockResolvedValue(proof('cancelled'))
    const { open } = review(proof('checking'))
    click('停止检查')
    await screen.findByText('已停止')
    await act(async () => {
      finish(proof())
      await pending
    })
    expect(cancel).toHaveBeenCalledWith(id(80))
    expect(screen.queryByText(/确认打包/)).toBeNull()
    click('重新调整')
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ selection: id(30), ids: [id(1), id(2)] }),
    )
  })
  it('超过 60 张时翻页和查找保持清单总数，图片可单独定位', () => {
    review(proof('ready', 32))
    click('下一页')
    expect(screen.getByTitle('32-1.jpg')).toBeTruthy()
    set('查找交付文件', 'M-31')
    expect(screen.getByTitle('31-1.jpg')).toBeTruthy()
    expect(screen.queryByTitle('32-1.jpg')).toBeNull()
    expect(screen.getByText(/打包范围仍为全部 64 张/)).toBeTruthy()
  })
  it('总包和独立商品包分别下载，失败后能重试', async () => {
    const save = vi
      .spyOn(deliveryApi, 'save')
      .mockRejectedValueOnce(new StudioError('DELIVERY_DAMAGED', '文件不完整'))
      .mockResolvedValue('已保存')
    const { reuse } = review(proof('succeeded'))
    click('下载商品包 2')
    await screen.findByText('文件不完整')
    expect(save).toHaveBeenCalledWith(file(2))
    click('下载总包')
    await screen.findByText('已保存')
    expect(save).toHaveBeenLastCalledWith(file(0, 4))
    click('给其他批次用这组规格')
    expect(reuse).toHaveBeenCalledWith(starter)
  })
  it('单商品只提供一份带清单的压缩包', async () => {
    const save = vi.spyOn(deliveryApi, 'save').mockResolvedValue('保存成功')
    review(proof('succeeded', 1))
    expect(screen.queryByText('下载总包')).toBeNull()
    click('下载商品包')
    await screen.findByText('保存成功')
    expect(save).toHaveBeenCalledWith(file(0))
  })
})
describe('重开和历史记录', () => {
  it('刷新后恢复已完成的交付，不重建原稿，退出后清理专属地址参数', async () => {
    history.replaceState(null, '', '/?home=delivery&delivery=' + id(80) + '&style_key=test')
    const get = vi.spyOn(deliveryApi, 'get').mockResolvedValue(proof('succeeded'))
    const create = vi.spyOn(deliveryApi, 'create')
    const { unmount } = workspace()
    await btn('下载总包')
    expect(get).toHaveBeenCalledWith(id(80))
    expect(create).not.toHaveBeenCalled()
    unmount()
    expect(location.search).not.toContain('delivery')
    expect(location.search).toContain('style_key=test')
  })
  it('找不到记录时能手动刷新并恢复，绝不新建任务', async () => {
    history.replaceState(null, '', '/?home=delivery&delivery=' + id(80))
    const get = vi
      .spyOn(deliveryApi, 'get')
      .mockRejectedValueOnce(new StudioError('DELIVERY_NOT_FOUND', '没找到'))
      .mockResolvedValue(proof())
    workspace()
    fireEvent.click(await btn('重新读取'))
    await btn('确认打包 4 张')
    expect(get).toHaveBeenCalledTimes(2)
  })
  it('批次入口支持复用历史设置，不把旧批次勾选带给新批次', async () => {
    const old = proof('succeeded')
    old.settings = { ...starter, format: 'webp' }
    const b = batch([source(4)])
    vi.spyOn(templateApi, 'selections').mockResolvedValue([{ ...b, source_kind: 'campaign' }])
    vi.spyOn(templateApi, 'selection').mockResolvedValue(b)
    vi.spyOn(deliveryApi, 'list').mockResolvedValue({ items: [old], more: false })
    const { unmount } = workspace()
    fireEvent.click(await btn('交付记录'))
    click('复用规格')
    click('选规格')
    await btn('检查 2 张')
    // The revision-bound draft is persisted in an effect after the editor renders.
    await waitFor(() => {
      const saved = readDraft(id(30), 3)
      expect(saved?.ids).toEqual([id(4)])
      expect(saved?.settings.format).toBe('webp')
      expect(saved?.focus).toBe(id(4))
      expect(location.search).toContain('deliverySource=' + id(30))
    })
    const url = location.href
    unmount()
    history.replaceState(null, '', url)
    workspace()
    await btn('检查 2 张')
    expect((await btn('WebP')).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '交付第 4 张' }).checked).toBe(
      true,
    )
  })
  it('交付记录不会因分页重叠重复显示同一任务', async () => {
    const old = proof('succeeded')
    vi.spyOn(templateApi, 'selections').mockResolvedValue([])
    const list = vi
      .spyOn(deliveryApi, 'list')
      .mockResolvedValueOnce({ items: [old], more: true })
      .mockResolvedValueOnce({ items: [old, { ...old, id: id(95) }], more: false })
    workspace()
    fireEvent.click(await btn('交付记录'))
    fireEvent.click(await btn('加载更多'))
    await waitFor(() => expect(screen.getAllByRole('button', { name: '查看下载' })).toHaveLength(2))
    expect(list).toHaveBeenLastCalledWith(1)
  })
})

describe('较大批次与快捷操作', () => {
  it('商品包可分页、按色款查找和定位当前预览，不影响总包', async () => {
    const d = proof('succeeded', 32)
    d.items[63].color = '雾霾蓝'
    const save = vi.spyOn(deliveryApi, 'save').mockResolvedValue('已下载')
    review(d)
    expect(screen.queryByLabelText('下载商品包 32')).toBeNull()
    click('下一组')
    await btn('下载商品包 32')
    set('搜索商品包', '雾霾蓝')
    expect(screen.queryByLabelText('下载商品包 31')).toBeNull()
    click('下载商品包 32')
    await screen.findByText('已下载')
    expect(save).toHaveBeenCalledWith(file(32))
    set('搜索商品包', '不存在的商品')
    expect(screen.getByText('没有匹配的商品包')).toBeTruthy()
    click('定位当前商品')
    await btn('下载商品包 1')
    click('下载总包')
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(file(0, 64)))
  })
  it('历史记录能按尺寸和格式搜索，最近交付入口能直接重开', async () => {
    const last = proof('succeeded')
    vi.spyOn(templateApi, 'selections').mockResolvedValue([])
    vi.spyOn(deliveryApi, 'list').mockResolvedValue({ items: [last], more: false })
    const open = vi.spyOn(deliveryApi, 'get').mockResolvedValue(last)
    workspace()
    fireEvent.click(await btn('交付记录'))
    await btn('打开交付包')
    set('搜索批次', '900x1200')
    await btn('查看下载')
    set('搜索批次', 'WebP')
    expect(screen.queryByText('查看下载')).toBeNull()
    click('打开交付包')
    expect(await btn('下载总包')).toBeTruthy()
    expect(open).toHaveBeenCalledWith(last.id)
  })
  it('历史中尚未完成的打包更新后可以打开，不重发打包请求', async () => {
    vi.spyOn(templateApi, 'selections').mockResolvedValue([])
    const confirm = vi.spyOn(deliveryApi, 'confirm')
    vi.spyOn(deliveryApi, 'list')
      .mockResolvedValueOnce({ items: [proof('packing')], more: false })
      .mockResolvedValue({ items: [proof('succeeded')], more: false })
    workspace()
    await screen.findByText('暂时还没有选稿批次')
    vi.useFakeTimers()
    click('交付记录')
    expect(screen.getByText('正在打包')).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(2100))
    expect(screen.getByText('查看下载')).toBeTruthy()
    expect(confirm).not.toHaveBeenCalled()
  })
  it('键盘切换图片不会截获编辑框的方向键', async () => {
    vi.spyOn(templateApi, 'selection').mockResolvedValue(batch())
    history.replaceState(null, '', '/?home=delivery&deliverySource=' + id(30))
    workspace()
    await btn('检查 4 张')
    const dialog = screen.getByRole('dialog', { name: '上架交付' })
    expect(screen.getByRole('heading', { name: '夏日香氛1' })).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { name: '夏日香氛2' })).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText(/单张上限/), { key: 'ArrowLeft' })
    expect(screen.getByRole('heading', { name: '夏日香氛2' })).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByLabelText('放大查看').hasAttribute('disabled')).toBe(false),
    )
    click('放大查看')
    const zoom = screen.getByRole('dialog', { name: '放大查看成片' })
    expect(zoom.parentElement).toBe(document.body)
    fireEvent.keyDown(zoom, { key: 'ArrowLeft' })
    expect(within(zoom).getByRole('heading', { name: '夏日香氛1' })).toBeTruthy()
  })
  it('裁切后可从预览直接恢复完整画面，常用规格不会跟着被改写', async () => {
    savePresets([{ name: '满版', settings: { ...starter, fit: 'cover' } }])
    setup()
    await btn('检查 4 张')
    set('使用常用规格', '满版')
    click('竖版主图')
    click('恢复完整画面')
    expect(readDraft(id(30), 3)?.settings.fit).toBe('contain')
    expect(presets()[0].settings.fit).toBe('cover')
    expect(screen.getByLabelText<HTMLSelectElement>('使用常用规格').value).toBe('')
  })
})

function priced(status: Delivery['status'] = 'ready'): Delivery {
  const d = proof(status)
  d.price_reviews = 1
  for (const i of d.items) {
    i.price_check =
      i.product === 1
        ? { current: '¥99', target: '¥99', difference: '', reason: '', state: 'matched' }
        : { current: '¥99', target: '¥88', difference: '−¥11', reason: '', state: 'change' }
  }
  return d
}
describe('商品核价与交付', () => {
  it('按原稿计数，拒绝不完整或混用多个目标价的清单', () => {
    const d = priced()
    expect(jobSchema.parse(d)).toEqual(d)
    expect(jobSchema.safeParse({ ...d, price_reviews: 2 }).success).toBe(false)
    d.items[2].price_check!.target = '¥89'
    expect(jobSchema.safeParse(d).success).toBe(false)
    d.items[2].price_check = null
    expect(jobSchema.safeParse(d).success).toBe(false)
    d.items[3].price_check = null
    expect(jobSchema.safeParse(d).success).toBe(false)
  })
  it('先展示差价，再单独确认原稿价格、裁切和打包三项，历史保留当时的目标价', async () => {
    const d = priced()
    const send = vi.spyOn(deliveryApi, 'confirm').mockResolvedValue(priced('succeeded'))
    review(d)
    expect(screen.getByText('1 张原稿需核价')).toBeTruthy()
    expect(screen.getByText('目标价 ¥88')).toBeTruthy()
    click('核价 1')
    expect(screen.getByText('2 张')).toBeTruthy()
    expect(screen.getAllByLabelText('需核价')).toHaveLength(2)
    const action = await btn('确认打包 4 张')
    tick(/确认打包本次清单/)
    tick(/已核对 2 张图片/)
    expect(action.hasAttribute('disabled')).toBe(true)
    fireEvent.click(action)
    expect(send).not.toHaveBeenCalled()
    tick(/已核对 1 张原稿的价格/)
    fireEvent.click(action)
    await btn('下载总包')
    expect(send).toHaveBeenCalledWith(d, true, true)
    expect(screen.getByText('打包时目标价 ¥88')).toBeTruthy()
    expect(screen.getByText('已人工确认')).toBeTruthy()
  })
  it('重开时直接告知旧核对单的目标价有变化，未点打包也能保留范围重查', async () => {
    const d = { ...priced(), prices_changed: true }
    expect(jobSchema.parse(d)).toEqual(d)
    expect(jobSchema.safeParse({ ...priced('succeeded'), prices_changed: true }).success).toBe(
      false,
    )
    const send = vi.spyOn(deliveryApi, 'confirm')
    const ctx = review(d)
    expect(await screen.findByText('价格需要重查')).toBeTruthy()
    expect(screen.queryByText('目标价 ¥88')).toBeNull()
    expect(screen.queryByText(/已核对 1 张原稿的价格/)).toBeNull()
    expect((await btn('确认打包 4 张')).hasAttribute('disabled')).toBe(true)
    click('重新检查价格')
    expect(ctx.open).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: d.selection_id,
        ids: d.candidate_ids,
        settings: d.settings,
      }),
    )
    expect(send).not.toHaveBeenCalled()
  })
  it('价格表被其他窗口修改后保留上次规格，返回重新检查', async () => {
    const d = priced()
    const send = vi
      .spyOn(deliveryApi, 'confirm')
      .mockRejectedValue(new StudioError('PRICES_CHANGED', '目标价已变化', 409))
    const ctx = review(d)
    tick(/已核对 1 张原稿/)
    tick(/已核对 2 张图片/)
    tick(/确认打包本次清单/)
    click('确认打包 4 张')
    await btn('重新检查价格')
    expect(send).toHaveBeenCalledOnce()
    expect((await btn('确认打包 4 张')).hasAttribute('disabled')).toBe(true)
    click('重新检查价格')
    expect(ctx.open).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: d.selection_id,
        ids: d.candidate_ids,
        settings: d.settings,
      }),
    )
  })
  it('平面稿提示人工检查，去商品核价时带上货号', async () => {
    const d = priced()
    for (const item of d.items)
      if (item.product === 2)
        item.price_check = {
          current: '¥99',
          target: '¥88',
          difference: '',
          reason: '没有可编辑价格层',
          state: 'manual',
        }
    const pricing = vi.fn()
    render(
      <DeliveryProof
        uid={d.id}
        initial={d}
        pricing={pricing}
        history={vi.fn()}
        reuse={vi.fn()}
        finish={vi.fn()}
        lock={vi.fn()}
        open={vi.fn()}
        selection={vi.fn()}
        catalog={vi.fn()}
      />,
    )
    expect(await screen.findByText('没有可编辑价格层。打包会保留本稿。')).toBeTruthy()
    click('去商品核价')
    expect(pricing).toHaveBeenCalledWith('M-2')
  })
})

describe('商品定稿 · 整套交付和失效提示', () => {
  function finalProof() {
    const d = proof()
    d.from_catalog = true
    d.from_finals = true
    d.products = 1
    for (const item of d.items) {
      item.final_position = item.product
      item.sku = 'M-1'
      item.product = 1
      item.folder = '目录1'
    }
    return d
  }
  it('每件货号从主图开始，同一张多规格保持同一角色，清单不可子集交付', () => {
    const f = finalProof()
    expect(jobSchema.parse(f)).toEqual(f)
    expect(jobSchema.safeParse({ ...f, from_catalog: false }).success).toBe(false)
    expect(jobSchema.safeParse({ ...f, candidate_ids: f.candidate_ids.slice().reverse() }).success).toBe(false)
    for (const final_position of [1, 3, null]) {
      const items = f.items.map((i, k) => k === 3 ? { ...i, final_position } : i)
      expect(jobSchema.safeParse({ ...f, items }).success).toBe(false)
    }
    expect(jobSchema.safeParse({ ...proof(), finals_changed: true }).success).toBe(false)
    expect(jobSchema.safeParse({ ...proof('succeeded'), finals_changed: true }).success).toBe(false)
  })
  it('忽略旧的部分勾选，只按已定稿顺序提交，普通交付的默认尺寸名不变', async () => {
    const d = batch([source(1), source(2, { sku_id: 'M-1' })])
    d.source_kind = 'catalog'
    d.final_positions = [1, 2]
    const send = vi.spyOn(deliveryApi,'create').mockResolvedValue(finalProof())
    setup(d, { ids: [id(2)] })
    await btn('检查 4 张')
    expect(screen.getByText('按定稿顺序交付')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: /交付第/ })).toBeNull()
    expect(screen.queryByText('取消整组')).toBeNull()
    expect(screen.getAllByText('副图 01').length).toBeGreaterThan(0)
    click('检查 4 张')
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(send.mock.calls[0][3]).toEqual([id(1), id(2)])
    expect(send.mock.calls[0][4].targets.map(t=>t.name)).toEqual(['方形图','竖版图'])
    expect(starter.targets.map(t=>t.name)).toEqual(['方形主图','竖版主图'])
  })
  it('从旧交付记录重开，优先回定稿复核，不能把过期清单当作普通商品核价', async () => {
    const d = { ...finalProof(), finals_changed: true, prices_changed: true }
    const send = vi.spyOn(deliveryApi,'confirm')
    const ctx = review(d)
    await btn('回商品定稿复核')
    expect(screen.queryByRole('button',{name:'重新检查价格'})).toBeNull()
    expect(screen.queryByRole('button',{name:'确认打包 4 张'})).toBeNull()
    click('返回商品定稿')
    expect(ctx.finals).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
  })
  it('确认时才发现改序也能停止打包，返回对应定稿',async()=>{
    const send = vi.spyOn(deliveryApi,'confirm').mockRejectedValue(new StudioError('FINAL_STALE','原稿有变化',409))
    const ctx = review(finalProof())
    tick(/已核对 2 张图片/)
    tick(/确认打包本次清单/)
    click('确认打包 4 张')
    await btn('回商品定稿复核')
    expect(send).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button',{name:'确认打包 4 张'})).toBeNull()
    click('回商品定稿复核')
    expect(ctx.finals).toHaveBeenCalledOnce()
  })
  it('定稿不存在时返回复核入口，不打开普通选稿',async()=>{
    const ctx=setup()
    vi.mocked(templateApi.selection).mockRejectedValue(new StudioError('FINAL_STALE','原稿已变化',409))
    cleanup()
    render(<DeliverySetup {...ctx}/>)
    await btn('回商品定稿复核')
    click('回商品定稿复核')
    expect(ctx.finals).toHaveBeenCalledOnce()
    expect(ctx.selection).not.toHaveBeenCalled()
  })
})
