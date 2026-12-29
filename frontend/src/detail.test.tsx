// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  act,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StudioError } from './api'
import { type Studio } from './studio'
import { type Job } from './batch'
import { copyApi, nextId } from './desk'
import { example, composeLocal, readCopy } from './copywriting'
import ListingEditor from './ListingEditor'
import {
  addPhotos,
  applyText,
  blankSheet,
  details,
  dimensions,
  downloadName,
  duplicate,
  edit,
  fromInput,
  fromProduct,
  makeBlock,
  previewInput,
  replacePhoto,
  revise,
  skuOptions,
  step,
  timeline,
  type Sheet,
  type Product,
  type ExportRow,
  type SavedPage,
} from './detail'
import { usePictures } from './DetailCanvas'
import DetailEditor from './DetailEditor'
import { CopiesDialog, fresh, NewDialog, OutputDialog, RecordsDialog } from './DetailOutputs'
import { lastDetail, loaded, PageWriter } from './detailWriter'

const key = '1'.repeat(64)
const id = '2'.repeat(32)
const stamp = '2026-12-26T00:00:00Z'
const approved = { brief: example, listing: readCopy(composeLocal(example)) }
const one = blankSheet()
const record = (page: Sheet, revision = 1): SavedPage => ({
  data: page,
  updated: stamp,
  revision,
  id,
})
const ready = (n = 1080) => ({ width: n, height: 2000, count: 3, files: 4, slices: 3 })
const result = (status: ExportRow['data']['status'] = 'succeeded'): ExportRow => ({
  id,
  updated: stamp,
  revision: 3,
  data: {
    page_id: id,
    name: '蓝杯',
    status,
    options: { revision: 1, mode: 'both', format: 'png', cut: 0 },
    done: 3,
    size: 20,
    error: '',
    estimate: ready(),
  },
})
const picture = (kind: string, index: number, caption = 'none') => ({
  kind,
  name: kind + '.png',
  caption,
  key: String(index).repeat(64),
  width: 1080,
  height: 1440,
})
const product: Product = {
  name: example.name,
  sku: '商品1',
  features: example.features,
  facts: example.facts,
  price: '98',
  listing: approved.listing,
  photos: [
    picture('scene', 1),
    { ...picture('hero', 2, 'name'), width: 800, height: 800 },
    picture('white', 3),
    picture('detail', 4),
  ],
}
const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (error: unknown) => void
  const pending = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { pending, resolve, reject }
}
beforeEach(() => {
  localStorage.clear()
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 0
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('商品到详情页', () => {
  it('套图按镜头配对并保持原图比例，已有标题不会重复叠在图片上', () => {
    const page = fromProduct(product)
    expect(page.sku).toBe(product.sku)
    expect(page.blocks.map((b) => b.photo)).toEqual(
      [2, 3, 4, 1, ''].map((i) => String(i).repeat(64)),
    )
    expect(page.blocks[0]).toMatchObject({
      layout: 'photo',
      title: approved.listing.title,
      height: 100,
    })
    expect(page.blocks[1].body).toBe(approved.listing.points.join('\n'))
    expect(page.blocks[2].height).toBe(133)
    expect(page.blocks[3]).toMatchObject({ layout: 'left', body: approved.listing.description })
    expect(page.blocks[4].body).toBe(example.facts.trim())
    expect(page.photos[0]).toEqual({ key, name: 'scene.png' })
    expect(page.price).toBe('98')
    expect(page.blocks.every((b) => !b.price)).toBe(true)
  })
  it('旧套图缺资料时不从描述猜规格，也不带入示例图', () => {
    const page = fromProduct({ ...product, facts: '', photos: [picture('hero', 2)] })
    expect(page.blocks[4]).toMatchObject({ body: '', hidden: true })
    expect(page.blocks[2].hidden).toBe(true)
    expect(page.photos).toHaveLength(1)
    expect(dimensions(page).count).toBe(3)
    expect(page.blocks[0].layout).toBe('poster')
  })
  it('一件商品有多张成片只出现一次，忽略未完成项目', () => {
    const success = {
      sku_id: 'A',
      product_name: '杯子',
      original_filename: 'a.png',
      status: 'succeeded',
      exports: [{}, {}],
    }
    const job = {
      items: [
        success,
        success,
        { ...success, sku_id: 'C', status: 'failed' },
        { ...success, sku_id: 'B', product_name: null },
      ],
    } as unknown as Job
    expect(skuOptions(job)).toEqual([
      { name: '杯子', sku: 'A', count: 2 },
      { name: 'a.png', sku: 'B', count: 1 },
    ])
  })
  it('文案可以单独排版，缺图特写保持隐藏，添加配图后回到图文', async () => {
    const page = await fromInput(undefined, approved)
    expect(page.photos).toEqual([])
    expect(page.blocks.filter((b) => !b.hidden).every((b) => b.layout === 'type')).toBe(true)
    const changed = replacePhoto(page.blocks[0], key)
    expect(changed).toMatchObject({
      photo: key,
      title: approved.listing.title,
      layout: 'poster',
      zoom: 100,
    })
    expect(changed.height).toBeGreaterThan(100)
    expect(page.blocks[0].photo).toBe('')
  })
  it('选用文案只替换目标字段。规格为空时保留当前规格', () => {
    const b = makeBlock('hero', { title: '远山', body: '保留', photo: key, layout: 'photo' })
    expect(applyText(b, approved)).toEqual({
      ...b,
      title: approved.listing.title,
      layout: 'poster',
    })
    expect(() =>
      applyText({ ...b, kind: 'specs' }, { ...approved, brief: { ...approved.brief, facts: '' } }),
    ).toThrow('没有已核实的规格')
  })
  it('素材按内容去重并限制张数；不合并同名但内容不同的图', () => {
    const refs = Array.from({ length: 30 }, (_, n) => ({
      key: n.toString(16).padStart(64, '0'),
      name: 'a.png',
    }))
    expect(addPhotos(refs, [refs[2]])).toHaveLength(30)
    expect(() => addPhotos(refs, [{ key, name: 'a.png' }])).toThrow(/30/)
  })
  it('改价只使勾选了价格的模块预览失效', () => {
    const a = makeBlock('hero'),
      b = makeBlock('specs', { price: true })
    const before = { ...one, price: '99' },
      after = { ...one, price: '88' }
    expect(previewInput(before, a)).toEqual(previewInput(after, a))
    expect(previewInput(before, b)).not.toEqual(previewInput(after, b))
  })
  it('纯文字模板离开编辑态前没有任何自动模型任务', async () => {
    const generate = vi.spyOn(copyApi, 'generate')
    await fromInput(undefined, approved)
    expect(generate).not.toHaveBeenCalled()
    expect(await fromInput()).toMatchObject({ name: '未命名详情页', price: '', photos: [] })
  })
  it('下载名排除路径，切片永远是 ZIP', () => {
    const row = result()
    row.data.name = '../\\例/子\n蓝杯'
    expect(downloadName(row)).toMatch(/蓝杯-v1\.zip$/)
    expect(downloadName(row)).not.toMatch(/[.]{2}|[\\/\n]/)
    row.data.options = { revision: 2, format: 'jpg', mode: 'long', cut: 0 }
    expect(downloadName(row)).toMatch(/v2\.jpg$/)
  })
})

describe('撤回与草稿写入', () => {
  it('连续输入只保存一条撤销历史，重做后仍有最后一次输入', () => {
    let state = timeline(one)
    state = edit(state, { ...one, name: '甲' }, undefined, 'name', 10)
    state = edit(state, { ...one, name: '甲乙' }, undefined, 'name', 110)
    expect(state.past).toHaveLength(1)
    expect(step(state).now.page).toBe(one)
    expect(step(step(state), true).now.page.name).toBe('甲乙')
    expect(edit(step(state), { ...one, name: '新' }).future).toEqual([])
    for (let i = 0; i < 80; i++) state = edit(state, { ...one, name: String(i) })
    expect(state.past).toHaveLength(50)
  })
  it('复制后独立修改模块，12 段后拒绝新增', () => {
    const copy = duplicate(one, one.blocks[0].id)
    const changed = revise(copy.page, copy.id, { title: '新品' })
    expect(changed.blocks.map((b) => b.title)).toEqual(['', '新品'])
    expect(changed.blocks[0].id).not.toBe(copy.id)
    const full = { ...one, blocks: Array.from({ length: 12 }, () => makeBlock('scene')) }
    expect(() => duplicate(full, full.blocks[0].id)).toThrow(/12/)
  })
  it('在途保存完成后只写最新内容，连续关闭与确认共用原请求', async () => {
    const pending = deferred<SavedPage>()
    const save = vi
      .fn<typeof details.save>()
      .mockReturnValueOnce(pending.pending)
      .mockImplementation(async (_, revision, page) => record(page, revision + 1))
    const writer = new PageWriter({ ...fresh(one), id }, vi.fn(), save)
    writer.schedule(one)
    const first = writer.flush()
    writer.schedule({ ...one, name: '甲' })
    const last = { ...one, name: '甲乙' }
    writer.schedule(last)
    const second = writer.flush(last)
    expect(save).toHaveBeenCalledTimes(1)
    pending.resolve(record(one))
    expect(await Promise.all([first, second])).toEqual([2, 2])
    expect(save.mock.calls).toEqual([
      [id, 0, one],
      [id, 1, last],
    ])
    expect(lastDetail()).toBe(id)
    expect(writer.dirty).toBe(false)
    await writer.flush(last)
    expect(save).toHaveBeenCalledTimes(2)
  })
  it('冲突后不自动覆盖，保留最新编辑直到明确重试', async () => {
    const failure = new StudioError('REVISION_CONFLICT', '另一窗口已修改', 409)
    const save = vi
      .fn<typeof details.save>()
      .mockRejectedValueOnce(failure)
      .mockImplementation(async (_, rev, page) => record(page, rev + 1))
    const notify = vi.fn()
    const writer = new PageWriter(loaded(record(one)), notify, save)
    const current = { ...one, name: '新名字' }
    await expect(writer.flush({ ...one, name: '初稿' })).rejects.toBe(failure)
    writer.schedule(current)
    expect(writer.dirty).toBe(true)
    expect(notify).toHaveBeenLastCalledWith({ mode: 'conflict', problem: failure.message })
    await expect(writer.flush()).rejects.toBe(failure)
    expect(save).toHaveBeenCalledTimes(1)
    expect(await writer.flush(current, true)).toBe(2)
    expect(save).toHaveBeenLastCalledWith(id, 1, current)
  })
  it('未修改的示例不占用草稿；核对导出时才保存第一版', async () => {
    const save = vi.fn<typeof details.save>().mockResolvedValue(record(one))
    const writer = new PageWriter(fresh(one, 'sample'), vi.fn(), save)
    expect(await writer.flush()).toBe(0)
    expect(save).not.toHaveBeenCalled()
    expect(await writer.flush(one)).toBe(1)
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe('详情编辑、核对与导出', () => {
  it('只有核对后确认保存的文案可以带入详情页', async () => {
    const showWork = vi.fn()
    vi.spyOn(copyApi, 'quote').mockResolvedValue({ available: false, model: '', estimate: 0 })
    vi.spyOn(copyApi, 'review').mockResolvedValue({ valid: true })
    vi.spyOn(copyApi, 'save').mockResolvedValue({ id, revision: 1, updated: stamp, data: approved })
    render(
      <ListingEditor
        s={{ showWork } as unknown as Studio}
        win={{ view: 'copy' }}
        close={vi.fn()}
        canvas={vi.fn()}
      />,
    )
    expect(screen.queryByText('做详情页')).toBeNull()
    await click('核对并保存')
    expect(showWork).not.toHaveBeenCalled()
    await click('确认保存')
    await click('做详情页')
    expect(showWork).toHaveBeenCalledExactlyOnceWith({ view: 'detail', approved, seed: undefined })
    fireEvent.change(screen.getByLabelText('商品标题'), { target: { value: '修改' } })
    expect(screen.queryByText('做详情页')).toBeNull()
  })
  it('快速输入时忽略返回较晚的旧图片，编辑稿名不会重复请求预览', async () => {
    vi.useFakeTimers()
    const late = deferred<{ jpeg: string; height: number }>()
    const preview = vi
      .spyOn(details, 'preview')
      .mockReturnValueOnce(late.pending)
      .mockResolvedValue({ jpeg: 'new', height: 750 })
    const uid = one.blocks[0].id
    const { result, rerender } = renderHook(({ page }) => usePictures(page), {
      initialProps: { page: one },
    })
    await act(async () => vi.advanceTimersByTimeAsync(20).then(() => {}))
    expect(preview).toHaveBeenCalledTimes(1)
    const newer = revise(one, uid, { title: '新标题' })
    rerender({ page: newer })
    await act(async () => vi.advanceTimersByTimeAsync(240).then(() => {}))
    expect(result.current.images[uid].source).toContain('new')
    await act(async () => late.resolve({ jpeg: 'old', height: 750 }))
    rerender({ page: { ...newer, name: '改文件名' } })
    await act(async () => vi.advanceTimersByTimeAsync(240).then(() => {}))
    expect(result.current.images[uid].source).toContain('new')
    expect(preview).toHaveBeenCalledTimes(2)
  })
  it('修改后立刻关闭，等最后一次写入再退出，未发起文案生成', async () => {
    const close = vi.fn()
    const generate = vi.spyOn(copyApi, 'generate')
    const hold = deferred<SavedPage>()
    const save = vi.spyOn(details, 'save').mockReturnValue(hold.pending)
    vi.spyOn(details, 'preview').mockResolvedValue({ jpeg: 'x', height: 780 })
    render(
      <DetailEditor
        s={{} as Studio}
        win={{ view: 'detail', approved }}
        canvas={vi.fn()}
        close={close}
      />,
    )
    const title = await screen.findByLabelText('模块标题')
    fireEvent.change(title, { target: { value: '甲' } })
    fireEvent.change(title, { target: { value: '乙' } })
    await click('关闭商品详情页')
    expect(close).not.toHaveBeenCalled()
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    const data = save.mock.calls[0][2]
    expect(data.blocks[0].title).toBe('乙')
    await act(async () => hold.resolve(record(data)))
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
    expect(generate).not.toHaveBeenCalled()
  })
  it('两个商品不会自动混入同一页，选定前不读取成片', async () => {
    const productRequest = vi.spyOn(details, 'product').mockRejectedValue(new Error('已移出本机'))
    const item = { product_name: '蓝色', status: 'succeeded', exports: [{}], sku_id: '001' }
    const job = {
      id,
      items: [item, { ...item, product_name: '红色', sku_id: '002' }],
    } as unknown as Job
    render(
      <DetailEditor
        s={{} as Studio}
        win={{ view: 'detail', job }}
        canvas={vi.fn()}
        close={vi.fn()}
      />,
    )
    expect(productRequest).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('红色'))
    expect(await screen.findByText('已移出本机')).toBeTruthy()
    expect(productRequest).toHaveBeenCalledExactlyOnceWith(id, '002')
  })
  it('仅核对时不会排任务，指定高度非法时禁止确认', async () => {
    const check = vi.spyOn(details, 'check').mockResolvedValue(ready())
    const publish = vi.spyOn(details, 'publish')
    const close = vi.fn()
    render(<OutputDialog page={one} id={id} revision={1} close={close} />)
    await screen.findByText('1080 × 2000 px')
    expect(check).toHaveBeenCalledExactlyOnceWith(id, result().data.options)
    await click('按指定高度')
    fireEvent.change(screen.getByLabelText('切片高度'), { target: { value: '80' } })
    expect(screen.getByRole('button', { name: '确认导出' }).matches(':disabled')).toBe(true)
    await click('取消')
    expect(publish).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('后端发现空段时定位原因，用户可以返回编辑', async () => {
    vi.spyOn(details, 'check').mockRejectedValue(new Error('第 2 段请补充标题或正文'))
    render(<OutputDialog page={one} id={id} revision={1} close={vi.fn()} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('button', { name: '确认导出' }).matches(':disabled')).toBe(true)
  })
  it('导出响应丢失，按首次请求编号查回结果且不重新提交', async () => {
    const publish = vi
      .spyOn(details, 'publish')
      .mockRejectedValue(new StudioError('OFFLINE', '连接已断开'))
    const progress = vi.spyOn(details, 'progress').mockResolvedValue(result())
    vi.spyOn(details, 'check').mockResolvedValue(ready())
    render(<OutputDialog page={one} id={nextId()} revision={1} close={vi.fn()} />)
    await screen.findByText('1080 × 2000 px')
    await click('确认导出')
    await screen.findByRole('button', { name: '下载 ZIP' })
    expect(publish).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledExactlyOnceWith(publish.mock.calls[0][2])
  })
  it('服务返回中断时只显示原因和返回入口，已失败文件不提供下载', async () => {
    const failed = result('interrupted')
    failed.data.error = '已中断，重新核对后导出'
    vi.spyOn(details, 'publish').mockResolvedValue(failed)
    const check = vi.spyOn(details, 'check').mockResolvedValue(ready())
    render(<OutputDialog page={one} id={id} revision={1} close={vi.fn()} />)
    await screen.findByText('1080 × 2000 px')
    await click('确认导出')
    await screen.findByText(failed.data.error)
    expect(screen.queryByText('下载 ZIP')).toBeNull()
    expect(check).toHaveBeenCalledTimes(1)
  })
  it('本机记录读取在途时重复点击只读一次，关闭后迟到结果不再切换编辑器', async () => {
    vi.spyOn(details, 'list').mockResolvedValue([
      {
        id,
        revision: 1,
        updated: stamp,
        name: '待打开草稿',
        count: 2,
        width: 1080,
        height: 1440,
        theme: 'glacier' as const,
      },
    ])
    const hold = deferred<SavedPage>()
    const read = vi.spyOn(details, 'read').mockReturnValue(hold.pending)
    const open = vi.fn()
    const close = vi.fn()
    render(<RecordsDialog initial="drafts" open={open} close={close} />)
    const row = await screen.findByRole('button', { name: /待打开草稿/ })
    fireEvent.click(row)
    fireEvent.click(row)
    expect(read).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '关闭本机记录' }))
    expect(close).toHaveBeenCalledTimes(1)
    await act(async () => {
      hold.resolve(record(one))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(open).not.toHaveBeenCalled()
  })
  it('新建详情页上传在途时关闭后迟到结果不打开新页，重复选择只上传一次', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    const hold = deferred<Response>()
    const fetcher = vi.fn(() => hold.pending)
    vi.stubGlobal('fetch', fetcher)
    const open = vi.fn()
    const close = vi.fn()
    render(<NewDialog open={open} close={close} copy={vi.fn()} />)
    const input = screen.getByLabelText('新建详情页照片')
    const first = new File(['a'], '甲.png', { type: 'image/png' })
    const second = new File(['b'], '乙.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [first] } })
    fireEvent.change(input, { target: { files: [second] } })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '关闭新建详情页' }))
    expect(close).toHaveBeenCalledTimes(1)
    await act(async () => {
      hold.resolve(
        Response.json({
          key: 'a'.repeat(64),
          width: 800,
          height: 600,
          size: 1,
          mime: 'image/png',
        }),
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(open).not.toHaveBeenCalled()
  })
  it('冲突后异步读取最新版在途时关闭面板，不再意外替换当前详情页', async () => {
    vi.spyOn(details, 'preview').mockResolvedValue({ jpeg: 'x', height: 780 })
    vi.spyOn(details, 'save').mockRejectedValue(
      new StudioError('REVISION_CONFLICT', '版本冲突'),
    )
    const hold = deferred<SavedPage>()
    const read = vi.spyOn(details, 'read').mockReturnValue(hold.pending)
    render(
      <DetailEditor
        s={{ showWork: vi.fn() } as unknown as Studio}
        win={{ view: 'detail', approved }}
        canvas={vi.fn()}
        close={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '打开最新版本' }))
    fireEvent.click(await screen.findByRole('button', { name: '放弃并重新读取' }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '关闭本地修改尚未保存' }))
    await act(async () => {
      hold.resolve({
        id,
        revision: 5,
        updated: stamp,
        data: { ...one, name: '取消读取的最新版' },
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByText('取消读取的最新版')).toBeNull()
    expect(screen.getByRole('button', { name: '打开最新版本' })).toBeTruthy()
  })
  it('已确认文案的应用按钮重复点击只提交一次，关闭后不再继续处理', async () => {
    vi.spyOn(copyApi, 'history').mockResolvedValue([
      { id, revision: 1, updated: stamp, data: approved },
    ])
    const hold = deferred<void>()
    const accept = vi.fn(() => hold.pending)
    const close = vi.fn()
    render(<CopiesDialog close={close} accept={accept} />)
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(approved.listing.title) }))
    const apply = screen.getByRole('button', { name: '新建详情页' })
    fireEvent.click(apply)
    fireEvent.click(apply)
    expect(accept).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '关闭已确认的文案' }))
    expect(close).toHaveBeenCalledTimes(1)
    await act(async () => hold.resolve())
    expect(accept).toHaveBeenCalledTimes(1)
  })
  it('预览中导出后点结果里的返回编辑一步回到可编辑，取消导出仍保留预览', async () => {
    vi.spyOn(details, 'preview').mockResolvedValue({ jpeg: 'x', height: 780 })
    vi.spyOn(details, 'save').mockImplementation(async (_uid, revision, page) =>
      record(page, revision + 1),
    )
    vi.spyOn(details, 'check').mockResolvedValue(ready())
    vi.spyOn(details, 'publish').mockResolvedValue(result('succeeded'))
    render(
      <DetailEditor
        s={{} as Studio}
        win={{ view: 'detail', approved }}
        canvas={vi.fn()}
        close={vi.fn()}
      />,
    )
    fireEvent.change(await screen.findByLabelText('模块标题'), {
      target: { value: '甲' },
    })
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    expect(screen.getByRole('button', { name: '返回编辑' })).toBeTruthy()
    // 取消导出仍回到预览
    fireEvent.click(screen.getByRole('button', { name: '导出' }))
    await screen.findByText('1080 × 2000 px')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '核对导出' })).toBeNull())
    expect(screen.getByRole('button', { name: '返回编辑' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '预览' })).toBeNull()
    // 确认导出后，在结果里点“返回编辑”直接退出 preview，保留草稿与焦点模块
    fireEvent.click(screen.getByRole('button', { name: '导出' }))
    await screen.findByText('1080 × 2000 px')
    fireEvent.click(screen.getByRole('button', { name: '确认导出' }))
    const dialog = await screen.findByRole('dialog', { name: '导出详情页' })
    await within(dialog).findByRole('button', { name: /下载 ZIP/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '返回编辑' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '导出详情页' })).toBeNull())
    expect(screen.getByRole('button', { name: '预览' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '返回编辑' })).toBeNull()
    expect((screen.getByLabelText('模块标题') as HTMLInputElement).value).toBe('甲')
  })
})
