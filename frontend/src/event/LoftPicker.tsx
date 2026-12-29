import { useEffect, useMemo, useState } from 'react'
import { Check, Layers } from 'lucide-react'
import { Modal } from './Parts'
import { Poster } from './Parts'
import type { Run } from './Parts'
import {
  loft,
  load,
  label,
  slots,
  type Art,
  type Design,
  type LoftKit,
} from './api'
import { affected } from './command'
import { applyLoft } from './loft'
import pickerCss from './loft-picker.css?inline'

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((v) => b.includes(v))
}

export function LoftPicker({
  d,
  k,
  selected,
  art,
  run,
  close,
  confirm,
}: {
  d: Design
  k: string
  selected: string[]
  art: Art
  run: Run
  close: () => void
  confirm: (next: Design, nextArt: Art) => void
}) {
  const all = slots(d)
  const validSelected = selected.filter((id) => all.includes(id))
  const [kits, setKits] = useState<LoftKit[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, retry] = useState(0)
  const [kitId, setKitId] = useState('')
  const [version, setVersion] = useState(1)
  const [picked, setPicked] = useState<LoftKit>()
  const [pickedArt, setPickedArt] = useState<Art>({})
  const [targets, setTargets] = useState<string[]>([k])
  const [focus, setFocus] = useState(k)
  const [fail, setFail] = useState('')
  const current = d.pages[k]?.loft

  useEffect(() => {
    let live = true
    setLoadError('')
    loft
      .list()
      .then((list) => {
        if (live) {
          setKits(list)
          setLoadError('')
        }
      })
      .catch((e) => {
        if (live) {
          setKits([])
          setLoadError(e instanceof Error ? e.message : '读取摄影棚库失败，请稍后重试')
        }
      })
    return () => {
      live = false
    }
  }, [attempt])

  function chooseVersion(kit: LoftKit, rev: number) {
    setKitId(kit.id)
    setVersion(rev)
    setPicked(undefined)
    setFail('')
    run(async () => {
      try {
        const found = await loft.version(kit.id, rev)
        const base = applyLoft(d, targets, found)
        const assets = await load(base, art)
        setPicked(found)
        setPickedArt(assets)
      } catch (e) {
        setFail(e instanceof Error ? e.message : '读取该摄影棚版本失败，请重试或换一个版本')
      }
    }, '读取摄影棚版本并预览')
  }

  const chosenKit = kits?.find((v) => v.id === kitId)
  const next = useMemo(() => {
    if (!picked) return undefined
    try {
      return applyLoft(d, targets, picked)
    } catch {
      return undefined
    }
  }, [d, picked, targets])
  const changed = next ? affected(d, next) : []
  const scopePage = all.includes(focus) && targets.includes(focus) ? focus : targets[0] || k
  const material = !!(
    picked &&
    next &&
    targets.some((id) => {
      const page = d.pages[id]?.loft
      return (
        !page ||
        page.id !== picked.id ||
        page.revision !== picked.revision ||
        page.name !== picked.name ||
        JSON.stringify(page.scene) !== JSON.stringify(picked.scene)
      )
    })
  )
  const ready = !!(picked && next && material)
  const summary = !picked || !next
    ? ''
    : changed.length
      ? '预计影响 ' + changed.length + ' 张稿件'
      : material
        ? '画面内容与当前稿相同，只更新摄影棚版本记录，无需重新复审'
        : '当前选择已经是这个摄影棚版本，无需重复应用'

  function toggleTarget(id: string) {
    setTargets((old) => {
      if (old.includes(id)) {
        if (old.length === 1) return old
        return old.filter((v) => v !== id)
      }
      return [...old, id]
    })
    setFocus(id)
  }

  return (
    <>
      <style>{pickerCss}</style>
      <Modal
        heading="选用摄影棚场景"
        hint="选择具体版本，对照前后与影响后确认用到当前稿或所选稿件。"
        close={close}
        kind="approval loft-pick"
        footer={
          <div className="loft-foot">
            <div className="loft-summary">
              {picked && next ? (
                <>
                  <strong>{summary}</strong>
                  <small>
                    {changed.length > 0 && (
                      <>
                        {changed.slice(0, 5).map((id) => label(d, id)).join('、')}
                        {changed.length > 5 ? ' 等' : ''}；确认后这些稿件需要重新复审。
                      </>
                    )}
                    保留标价、标题、已手调位置与换品，不影响未选稿件与已交付文件。
                  </small>
                </>
              ) : (
                <small>先选择摄影棚和具体版本，核对前后对照后再确认</small>
              )}
            </div>
            <div className="loft-actions">
              <button type="button" className="button" onClick={close}>
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!ready}
                onClick={() => next && pickedArt && confirm(next, pickedArt)}
              >
                {targets.length === 1 && targets[0] === k
                  ? '确认用于当前稿'
                  : '确认用于所选 ' + targets.length + ' 张'}
              </button>
            </div>
          </div>
        }
      >
        <div className="loft-top">
          <div className="loft-current">
            <span className="loft-label">当前稿</span>
            <small>
              {current
                ? '正在使用：' + current.name + ' · V' + current.revision
                : '未使用摄影棚场景'}
            </small>
          </div>
          {kits && kits.length > 0 && (
            <div className="loft-kits" role="group" aria-label="摄影棚场景">
              {kits.map((kit) => (
                <button
                  key={kit.id}
                  type="button"
                  className="loft-kit"
                  aria-pressed={kitId === kit.id}
                  onClick={() => chooseVersion(kit, kit.revision)}
                >
                  <Layers />
                  {kit.name} · V{kit.revision}
                </button>
              ))}
            </div>
          )}
          {chosenKit && (
            <label className="loft-version">
              <span>选择版本</span>
              <select
                className="field"
                aria-label="摄影棚版本"
                value={version}
                onChange={(e) => chooseVersion(chosenKit, +e.target.value)}
              >
                {Array.from({ length: chosenKit.revision }, (_, idx) => chosenKit.revision - idx).map(
                  (n) => (
                    <option value={n} key={n}>
                      V{n}
                      {n === chosenKit.revision ? '（当前版本）' : '（历史版本）'}
                    </option>
                  ),
                )}
              </select>
            </label>
          )}
        </div>
        {loadError && (
          <div className="msg" role="alert">
            <span>{loadError}</span>
            <button
              type="button"
              className="button"
              onClick={() => {
                setKits(null)
                setLoadError('')
                retry((v) => v + 1)
              }}
            >
              重试
            </button>
          </div>
        )}
        {kits === null && !loadError && <p className="loft-hint">正在读取摄影棚库…</p>}
        {kits !== null && !kits.length && !loadError && (
          <p className="loft-hint">
            摄影棚库还没有保存的场景，请先在「系列出图 → 摄影棚」保存一套布景，再回来选用。
          </p>
        )}
        {picked && (
          <p role="status" className="loft-loaded">
            已载入 {picked.name} · V{picked.revision}，先核对下方使用前后的样子再确认。
          </p>
        )}
        {fail && <p className="msg">{fail}</p>}
        {(kits?.length || picked) && (
          <div className="loft-row">
            <div className="loft-scope">
              <span className="loft-label">应用范围</span>
              <div className="loft-seg" role="group" aria-label="应用范围">
                <button
                  type="button"
                  className="loft-segbtn"
                  aria-pressed={targets.length === 1 && targets[0] === k}
                  onClick={() => {
                    setTargets([k])
                    setFocus(k)
                  }}
                >
                  只改当前稿
                </button>
                {validSelected.length > 0 && (
                  <button
                    type="button"
                    className="loft-segbtn"
                    aria-pressed={sameSet(targets, validSelected)}
                    onClick={() => {
                      setTargets(validSelected)
                      setFocus(validSelected.includes(k) ? k : validSelected[0])
                    }}
                  >
                    用在我选的 {validSelected.length} 张
                  </button>
                )}
              </div>
            </div>
            <details className="loft-pages">
              <summary>具体稿件（已选 {targets.length} 张）</summary>
              <div className="loft-page-list">
                {all.map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={label(d, id)}
                    aria-pressed={targets.includes(id)}
                    onClick={() => toggleTarget(id)}
                  >
                    {targets.includes(id) && <Check />}
                    {label(d, id)}
                  </button>
                ))}
              </div>
            </details>
            <small className="loft-note">默认只改当前稿，不改未选稿</small>
          </div>
        )}
        {picked && next && (
          <section className="loft-compare" aria-label="使用前后对照">
            <div className="loft-compare-head">
              <h3>
                {picked.name} · V{picked.revision}
              </h3>
              {targets.length > 1 && (
                <label className="loft-focus">
                  <span>对照画幅</span>
                  <select
                    className="field"
                    aria-label="预览画幅"
                    value={scopePage}
                    onChange={(e) => setFocus(e.target.value)}
                  >
                    {targets.map((id) => (
                      <option key={id} value={id}>
                        {label(d, id)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="pair loft-pair">
              <div className="loft-tile">
                <div className="tileImg">
                  <Poster d={d} k={scopePage} art={art} size={850} />
                </div>
                <div className="tileLabel">使用前</div>
              </div>
              <div className="loft-tile">
                <div className="tileImg">
                  <Poster d={next} k={scopePage} art={pickedArt} size={850} />
                </div>
                <div className="tileLabel">使用后 · V{picked.revision}</div>
              </div>
            </div>
          </section>
        )}
      </Modal>
    </>
  )
}
