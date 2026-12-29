import { FileClock, ArrowUpRight, Trash2, Plus, Library, CopyPlus, Replace } from 'lucide-react'
import { localTime, type DraftHeader } from './desk'
import type { Suite } from './batch'

export type Operation = 'restore' | 'append' | 'replace' | 'discard'
export function BatchDrafts({
  items,
  current,
  count,
  suites,
  select,
  fresh,
}: {
  items: DraftHeader[]
  current?: string
  count: number
  suites: Suite[]
  select: (r: DraftHeader, op: Operation) => void
  fresh: () => void
}) {
  return (
    <section className="bt-library bd-library">
      <div className="bt-line">
        <h2>本机草稿</h2>
        <em>{items.length} 份</em>
        <div className="grow" />
        <button className="btn bevel" onClick={fresh}>
          <Plus size={16} />
          另开新批次
        </button>
      </div>
      <p>导入商品后自动保存。继续编辑会保留当前草稿，提交后可在「任务与结果」中查看。</p>
      {items.length === 0 ? (
        <div className="bt-empty">
          <Library />
          <h3>还没有未提交的批次</h3>
          <button className="btn bevel" onClick={fresh}>
            添加第一批商品
          </button>
        </div>
      ) : (
        <div className="bd-list">
          {items.map((item) => (
            <article key={item.id}>
              <span className="bd-icon">
                <FileClock size={20} />
              </span>
              <div className="bd-info">
                <h3 className="truncate">{item.name || '未命名批次'}</h3>
                <small>
                  {item.count} 件 ·{' '}
                  {item.suite === 'storyboard'
                    ? '自选套图'
                    : item.suite
                      ? suites.find((t) => t.id === item.suite)?.name || '套图'
                      : '生成配方'}{' '}
                  · {localTime(item.updated)} {current === item.id ? ' · 正在编辑' : ''}
                </small>
              </div>
              <div className="bd-actions">
                {!!count && item.id !== current && (
                  <>
                    <button
                      className="btn compact"
                      onClick={() => select(item, 'append')}
                      disabled={item.count + count > 30}
                      title={
                        item.count + count > 30 ? '合并后最多 30 件' : '追加当前商品到这份草稿'
                      }
                    >
                      <CopyPlus size={15} />
                      追加 {count} 件
                    </button>
                    <button className="btn compact" onClick={() => select(item, 'replace')}>
                      <Replace size={15} />
                      替换素材
                    </button>
                  </>
                )}
                <button className="btn bevel" onClick={() => select(item, 'restore')}>
                  继续编辑
                  <ArrowUpRight size={15} />
                </button>
                <button
                  className="btn icon"
                  aria-label={'移除草稿 ' + item.name}
                  onClick={() => select(item, 'discard')}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
