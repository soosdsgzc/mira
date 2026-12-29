import { Check, ChevronDown, Layers, SlidersHorizontal } from 'lucide-react'
import { defaults, type Recipe, type SceneTemplate, type Suite } from './batch'
import { scenes as localScenes } from './scenes'

const fallback = localScenes.map((s, index) => ({
  id: 'local-' + index,
  name: s.name,
  category: s.category,
  description: s.prompt,
  scene_description: s.prompt,
  accent: '#e3eaf4',
  spot: s.spot,
}))

export function SceneCards({
  scenes,
  recipe,
  patch,
}: {
  scenes: SceneTemplate[]
  recipe: Recipe
  patch: (values: Partial<Recipe>) => void
}) {
  const choices = scenes.length ? scenes : fallback
  const rename =
    !recipe.name.trim() ||
    recipe.name === defaults.name ||
    choices.some((s) => s.name === recipe.name)
  return (
    <div className="bt-scene-picks">
      {choices.map((scene) => (
        <button
          type="button"
          key={scene.id}
          aria-label={scene.name}
          title={scene.category + ' · ' + scene.description}
          aria-pressed={recipe.scene_description === scene.scene_description}
          onClick={() =>
            patch({
              scene_description: scene.scene_description,
              ...(rename && { name: scene.name }),
            })
          }
        >
          <i
            data-scene={scene.id}
            style={{
              backgroundColor: scene.accent,
              backgroundPosition: fallback.find((f) => f.id === scene.id)?.spot,
            }}
          />
          {scene.name}
        </button>
      ))}
    </div>
  )
}
export function TemplateSwitch({
  suites,
  suite,
  onChange,
  unavailable,
}: {
  suites: Suite[]
  suite?: Suite
  onChange: (suite?: Suite) => void
  unavailable: string
}) {
  return (
    <div className="bt-template-switch">
      <div className="bt-tabs" role="group" aria-label="生成方式">
        <button aria-pressed={!suite} onClick={() => onChange()}>
          <SlidersHorizontal size={15} />
          配方模式
        </button>
        <button
          aria-pressed={!!suite}
          disabled={!suites.length}
          onClick={() => {
            if (!suite) onChange(suites[0])
          }}
        >
          <Layers size={15} />
          套图模板
        </button>
      </div>
      {unavailable && <small role="status">{unavailable}。可点击右上角刷新批量数据。</small>}
    </div>
  )
}

export function SuitePicker({
  suites,
  suite,
  onChange,
  count,
  brief,
  chooseBrief,
  suiteRatio,
  chooseRatio,
}: {
  brief?: string
  chooseBrief?: (value: string) => void
  suiteRatio?: string
  chooseRatio?: (value: string) => void
  suites: Suite[]
  suite: Suite
  onChange: (suite: Suite) => void
  count: number
}) {
  const selected = suiteRatio && suite.channels.includes(suiteRatio) ? [suiteRatio] : suite.channels
  const maxNote = 494 - Math.max(...suite.shots.map((shot) => shot.scene_description.length))
  return (
    <div className="bt-suite-picker">
      <div className="bt-line">
        <h3>选择套图</h3>
        <div className="grow" />
        <small>无需保存配方</small>
      </div>
      {suites.map((item) => (
        <button
          key={item.id}
          className="bt-suite-card"
          data-template={item.id}
          aria-label={item.name}
          aria-pressed={item.id === suite.id}
          onClick={() => onChange(item)}
        >
          <span className="bt-suite-art" aria-hidden="true" />
          <span>
            <strong>
              {item.name}
              {item.id === suite.id && <Check size={16} aria-hidden />}
            </strong>
            <small>{item.description}</small>
            <span className="bt-shot-list">
              {item.shots.map((v) => (
                <span key={v.key}>{v.name}</span>
              ))}
            </span>
          </span>
        </button>
      ))}
      <div className="bt-suite-spec">
        <div className="bt-line">
          <strong>每件 {suite.shots.length * selected.length} 张</strong>
          <div className="grow" />
          <em>{suite.upscale_target} · PNG</em>
        </div>
        <p>
          {count || 1} 件商品 × {suite.shots.length} 个镜头 × {selected.length} 种画幅
        </p>
        <div className="bd-ratios" role="group" aria-label="套图输出画幅">
          {['', ...suite.channels].map((key) => (
            <button
              key={key}
              aria-pressed={key === (suiteRatio || '')}
              onClick={() => chooseRatio?.(key)}
            >
              {key || '全部'}
            </button>
          ))}
        </div>
        {chooseBrief && (
          <label className="bd-note">
            补充场景要求
            <em>
              {brief?.length ?? 0} / {maxNote}
            </em>
            <textarea
              aria-label="补充场景要求"
              maxLength={500}
              rows={3}
              placeholder="选填，会加入每个镜头"
              value={brief ?? ''}
              onChange={(e) => chooseBrief(e.target.value)}
            />
            {!!brief && brief.length > maxNote && (
              <small role="alert">请精简至 {maxNote} 字以内</small>
            )}
          </label>
        )}
      </div>
      <details className="bt-shot-details">
        <summary>
          查看镜头说明
          <ChevronDown size={15} />
        </summary>
        {suite.shots.map((shot) => (
          <div key={shot.key}>
            <strong>{shot.name}</strong>
            <p>{shot.scene_description}</p>
          </div>
        ))}
      </details>
    </div>
  )
}
