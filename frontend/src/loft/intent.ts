import type { Format, Shape } from './model'
import type { IntentSuggestion } from './api'

export type AlignValue = 'left' | 'right' | 'center'
export type LightValue = 'left' | 'right' | 'center'

export type IntentDirective =
  | { kind: 'light'; value: LightValue }
  | { kind: 'align'; value: AlignValue; formats: Format[] | null; shapes: Shape[] | null }
  | { kind: 'head'; formats: Format[] | null }

export type RecognizedField = {
  field: 'light' | 'align' | 'head' | 'format' | 'shape'
  label: string
  value: string
}

export type IntentPlan = {
  directives: IntentDirective[]
  formatFocus: Format | null
  shapeFocus: Shape | null
  notes: string[]
  manualNotes: string[]
  recognized: RecognizedField[]
}

export type LocalParse = {
  suggestion: IntentSuggestion
  plan: IntentPlan
  recognized: RecognizedField[]
  notes: string[]
  manualNotes: string[]
}

const KEEP = /(?:保留|别改|保持|不动|别动|不用改|不要改|不改|别换|不换|照旧)/
const WITHOUT = /(?:不要|别用|不用|去掉|取消|不做|无需|满版|别留|不留)/
const FORMATS_ALL: Format[] = ['sq', 'pt']
export const SHAPES_ALL: Shape[] = ['tall', 'jar', 'box']

const FORMAT_TEXT: Record<Format, string> = { sq: '方图 1:1', pt: '竖版 3:4' }
const SHAPE_TEXT: Record<Shape, string> = { tall: '高瓶', jar: '矮罐', box: '盒装' }
const LIGHT_TEXT: Record<LightValue, string> = { left: '左侧来光', right: '右侧来光', center: '正面光' }
const ALIGN_TEXT: Record<AlignValue, string> = { left: '靠左对齐', right: '靠右对齐', center: '水平居中' }

export function formatsIn(text: string): Format[] {
  const out: Format[] = []
  if (/(方图|方形|正方形|方版|1\s*[:：]\s*1|一比一)/.test(text)) out.push('sq')
  if (/(竖版|竖图|竖向|竖幅|竖屏|3\s*[:：]\s*4|三比四)/.test(text)) out.push('pt')
  return out
}

export function shapesIn(text: string): Shape[] {
  const out: Shape[] = []
  if (/高瓶|高身|瓶装|瓶子|长瓶|细长瓶|玻璃瓶|高款/.test(text)) out.push('tall')
  if (/矮罐|罐装|圆罐|矮罐装|罐子|广口罐|宽口罐|罐/.test(text)) out.push('jar')
  if (/礼盒|盒装|方盒|盒子|包装盒|纸盒|盒/.test(text)) out.push('box')
  return out
}

function lightOf(clause: string): LightValue | undefined {
  const match =
    /(?:光|灯光|光源|打光|采光|照)[^。；;]{0,12}?(左上|右上|左侧|右侧|左边|右边|中间|正中|正面|居中|偏左|偏右|上方|左方|右方)|(?:从|自)(左|右)(?:边|侧|上方|上|方)*来光|(左|右)(?:边|侧|上方|上|方)*来光|正面光|正面打光/.exec(
      clause,
    )
  if (!match) return undefined
  const value = match[0]
  if (/左/.test(value) && !/右/.test(value)) return 'left'
  if (/右/.test(value) && !/左/.test(value)) return 'right'
  if (/中间|正中|正面|居中/.test(value)) return 'center'
  if (/左/.test(value)) return 'left'
  if (/右/.test(value)) return 'right'
  return undefined
}

function alignOf(clause: string): AlignValue | undefined {
  if (/靠左|左对齐|放左|偏左|左边放|左侧放|放在左边|摆在左边|摆左|往左放|移左|居左/.test(clause)) return 'left'
  if (/靠右|右对齐|放右|偏右|右边放|右侧放|放在右边|摆在右边|摆右|往右放|移右|居右/.test(clause)) return 'right'
  if (/水平居中|居中|正中|中置|放中间|摆中间|放在中间|摆在中间|中间摆|中间放/.test(clause)) return 'center'
  return undefined
}

function headOf(clause: string): boolean {
  return /(?:上方|顶部|上面|顶端|上侧|头顶)[^，。；]{0,8}(?:留白|留空|留标题|留字|留出|预留|空出)|(?:留白|留空|留标题|留出|预留)[^，。；]{0,4}(?:上方|顶部|上面)|上方留标题|竖版上方留标题/.test(
    clause,
  )
}

function dedupe<T>(values: T[]): T[] {
  return Array.from(new Set(values))
}

function manualNotesOf(text: string): string[] {
  const notes: string[] = []
  if (/松枝|前景|挡住|遮挡|压住|花叶|丝带|台沿|笔刷|画笔|擦除|描边/.test(text))
    notes.push('前景素材的位置、遮挡或画笔需要在画布上手动拖动或描画，指令不会自动改前景')
  if (/标签|商标|保护区|圈选|logo|Logo|LOGO/.test(text))
    notes.push('标签保护区需要在画布「保护框」里手动圈选或调整，指令不会自动改保护区')
  if (/主图|白底主图|已经通过|已通过/.test(text))
    notes.push('已经通过的原始主图与原图归档不会被改动')
  if (/摆放线|落点|台面|桌面|阴影|投影|光强|软硬|长短|大小|缩放/.test(text))
    notes.push('台面、落点、阴影与大小等细节请在画布右侧面板手动微调')
  return notes
}

export function parseLocalIntent(input: string): LocalParse {
  const text = input.normalize('NFKC').replace(/\s+/g, ' ').trim()
  const notes: string[] = []
  const manualNotes = manualNotesOf(text)
  const directives: IntentDirective[] = []
  const allFormats: Format[] = []
  const allShapes: Shape[] = []
  const lightValues: LightValue[] = []
  const alignValues: AlignValue[] = []
  let head = false
  if (!text) {
    return {
      suggestion: emptySuggestion(),
      plan: {
        directives: [],
        formatFocus: null,
        shapeFocus: null,
        notes: ['还没有输入指令'],
        manualNotes: [],
        recognized: [],
      },
      recognized: [],
      notes: ['还没有输入指令'],
      manualNotes: [],
    }
  }
  const chunks = text.split(/[，。；,;\n]/).map((chunk) => chunk.trim()).filter(Boolean)
  for (const clause of chunks) {
    if (KEEP.test(clause)) {
      notes.push('“' + clause.slice(0, 18) + '” 是保留项，未自动改动')
      continue
    }
    const negated = WITHOUT.test(clause)
    if (
      /留白|留空|标题/.test(clause) &&
      /满版|不要留白|去掉留白|不留白|取消留白|不留标题/.test(clause)
    ) {
      notes.push('上方留白暂不自动取消，可在右侧面板手动收起留白')
      continue
    }
    if (negated) {
      notes.push('已忽略否定要求「' + clause.slice(0, 16) + '」')
      continue
    }
    const clauseFormats = formatsIn(clause)
    const clauseShapes = shapesIn(clause)
    allFormats.push(...clauseFormats)
    allShapes.push(...clauseShapes)
    const light = lightOf(clause)
    if (light) lightValues.push(light)
    const align = alignOf(clause)
    if (align) {
      alignValues.push(align)
      directives.push({
        kind: 'align',
        value: align,
        formats: clauseFormats.length ? clauseFormats : null,
        shapes: clauseShapes.length ? clauseShapes : null,
      })
    }
    if (headOf(clause)) {
      head = true
      directives.push({
        kind: 'head',
        formats: clauseFormats.length ? clauseFormats : null,
      })
    }
  }
  const uniqueLights = dedupe(lightValues)
  if (uniqueLights.length === 1) {
    directives.unshift({ kind: 'light', value: uniqueLights[0] })
  } else if (uniqueLights.length > 1) {
    notes.push('光向提到多个不同方向，已保持原样；请只保留一个方向')
  }
  const uniqueFormats = dedupe(allFormats)
  const uniqueShapes = dedupe(allShapes)
  const validFormats = FORMATS_ALL.filter((format) => uniqueFormats.includes(format))
  const validShapes = SHAPES_ALL.filter((shape) => uniqueShapes.includes(shape))
  const formatFocus = validFormats.length === 1 ? validFormats[0] : null
  const shapeFocus = validShapes.length === 1 ? validShapes[0] : null
  const uniqueAlign = dedupe(alignValues)
  const suggestion: IntentSuggestion = {
    light: uniqueLights.length === 1 ? uniqueLights[0] : null,
    align: uniqueAlign.length === 1 ? uniqueAlign[0] : null,
    head,
    format: formatFocus,
    shape: shapeFocus,
  }
  const recognized: RecognizedField[] = []
  for (const directive of directives) {
    if (directive.kind === 'light') {
      recognized.push({ field: 'light', label: '光向', value: LIGHT_TEXT[directive.value] })
    } else if (directive.kind === 'align') {
      const scopeText =
        (directive.formats ? directive.formats.map((f) => FORMAT_TEXT[f]).join('、') : '') +
        (directive.formats && directive.shapes ? ' · ' : '') +
        (directive.shapes ? directive.shapes.map((s) => SHAPE_TEXT[s]).join('、') : '')
      recognized.push({
        field: 'align',
        label: '水平摆放' + (scopeText ? '（' + scopeText + '）' : ''),
        value: ALIGN_TEXT[directive.value],
      })
    } else if (directive.kind === 'head') {
      const scopeText = directive.formats
        ? directive.formats.map((f) => FORMAT_TEXT[f]).join('、')
        : ''
      recognized.push({
        field: 'head',
        label: '上方留白' + (scopeText ? '（' + scopeText + '）' : ''),
        value: '留出标题空间',
      })
    }
  }
  if (formatFocus) {
    recognized.push({ field: 'format', label: '画幅', value: FORMAT_TEXT[formatFocus] })
  }
  if (shapeFocus) {
    recognized.push({ field: 'shape', label: '外形', value: SHAPE_TEXT[shapeFocus] })
  }
  if (!directives.length && !manualNotes.length && !notes.length) {
    notes.push('没有识别到明确要求，将保持当前布景和摆放')
  }
  return {
    suggestion,
    plan: {
      directives,
      formatFocus,
      shapeFocus,
      notes,
      manualNotes,
      recognized,
    },
    recognized,
    notes,
    manualNotes,
  }
}

export function emptySuggestion(): IntentSuggestion {
  return { light: null, align: null, head: false, format: null, shape: null }
}

export function suggestionLines(suggestion: IntentSuggestion): string[] {
  const lines: string[] = []
  if (suggestion.light) lines.push('光向：' + LIGHT_TEXT[suggestion.light])
  if (suggestion.align) lines.push('水平摆放：' + ALIGN_TEXT[suggestion.align])
  if (suggestion.head) lines.push('上方留白：留出标题空间')
  if (suggestion.format) lines.push('画幅：' + FORMAT_TEXT[suggestion.format])
  if (suggestion.shape) lines.push('优先展示：' + SHAPE_TEXT[suggestion.shape])
  return lines
}

export function describeDirectives(plan: IntentPlan): string[] {
  return plan.recognized.map((item) => item.label + '：' + item.value)
}

export function mergeSuggestion(
  base: IntentSuggestion,
  remote: IntentSuggestion | null | undefined,
  _local?: LocalParse,
): IntentSuggestion {
  void _local
  if (!remote) return base
  return {
    light: remote.light ?? base.light,
    align: remote.align ?? base.align,
    head: remote.head || base.head,
    format: remote.format ?? base.format,
    shape: remote.shape ?? base.shape,
  }
}

/** 用户手动修改五个字段后，按普通范围重建建议（不再保留分句限定）。 */
export function planFromSuggestion(
  suggestion: IntentSuggestion,
  manualNotes: string[] = [],
  notes: string[] = [],
): IntentPlan {
  const directives: IntentDirective[] = []
  const recognized: RecognizedField[] = []
  if (suggestion.light) {
    directives.push({ kind: 'light', value: suggestion.light })
    recognized.push({ field: 'light', label: '光向', value: LIGHT_TEXT[suggestion.light] })
  }
  if (suggestion.align) {
    directives.push({ kind: 'align', value: suggestion.align, formats: null, shapes: null })
    recognized.push({ field: 'align', label: '水平摆放', value: ALIGN_TEXT[suggestion.align] })
  }
  if (suggestion.head) {
    directives.push({ kind: 'head', formats: null })
    recognized.push({ field: 'head', label: '上方留白', value: '留出标题空间' })
  }
  if (suggestion.format) {
    recognized.push({ field: 'format', label: '画幅', value: FORMAT_TEXT[suggestion.format] })
  }
  if (suggestion.shape) {
    recognized.push({ field: 'shape', label: '外形', value: SHAPE_TEXT[suggestion.shape] })
  }
  return {
    directives,
    formatFocus: suggestion.format,
    shapeFocus: suggestion.shape,
    notes: [...notes],
    manualNotes: [...manualNotes],
    recognized,
  }
}

/** 在线解析只补充本机没有识别到的字段，本机明确的分画幅/外形约束保持不变。 */
export function buildOnlinePlan(parse: LocalParse, online: IntentSuggestion | null): IntentPlan {
  const plan: IntentPlan = {
    directives: parse.plan.directives.map((directive) => ({ ...directive })),
    formatFocus: parse.plan.formatFocus,
    shapeFocus: parse.plan.shapeFocus,
    notes: [...parse.plan.notes],
    manualNotes: [...parse.plan.manualNotes],
    recognized: parse.plan.recognized.map((item) => ({ ...item })),
  }
  if (!online) return plan
  const local = parse.suggestion
  if (online.light && local.light === null && !plan.directives.some((d) => d.kind === 'light')) {
    plan.directives.push({ kind: 'light', value: online.light })
    plan.recognized.push({ field: 'light', label: '光向', value: LIGHT_TEXT[online.light] })
  }
  if (online.align && local.align === null && !plan.directives.some((d) => d.kind === 'align')) {
    plan.directives.push({ kind: 'align', value: online.align, formats: null, shapes: null })
    plan.recognized.push({ field: 'align', label: '水平摆放', value: ALIGN_TEXT[online.align] })
  }
  if (online.head && !plan.directives.some((d) => d.kind === 'head')) {
    plan.directives.push({ kind: 'head', formats: null })
    plan.recognized.push({ field: 'head', label: '上方留白', value: '留出标题空间' })
  }
  if (online.format && !plan.formatFocus) plan.formatFocus = online.format
  if (online.shape && !plan.shapeFocus) plan.shapeFocus = online.shape
  return plan
}

/** 本机只记录未确定请求的编号与报价摘要，不写入密钥、指令文本或报价内容。 */
const PENDING_KEY = 'mira.loft.intent.v1.'
const PENDING_ID = /^[a-f0-9]{32}$/
const PENDING_DIGEST = /^[a-f0-9]{64}$/
type IntentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type PendingIntent = { id: string; digest: string }

function intentStorage(storage?: IntentStorage): IntentStorage | null {
  if (storage) return storage
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readPendingIntent(uid: string, storage?: IntentStorage): PendingIntent | null {
  const target = intentStorage(storage)
  if (!target) return null
  try {
    const raw = target.getItem(PENDING_KEY + uid)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingIntent>
    if (
      typeof parsed.id !== 'string' ||
      !PENDING_ID.test(parsed.id) ||
      typeof parsed.digest !== 'string' ||
      !PENDING_DIGEST.test(parsed.digest)
    )
      return null
    return { id: parsed.id, digest: parsed.digest }
  } catch {
    return null
  }
}

export function writePendingIntent(
  uid: string,
  value: PendingIntent,
  storage?: IntentStorage,
) {
  if (!PENDING_ID.test(value.id) || !PENDING_DIGEST.test(value.digest)) return
  const target = intentStorage(storage)
  if (!target) return
  try {
    target.setItem(PENDING_KEY + uid, JSON.stringify({ id: value.id, digest: value.digest }))
  } catch {
    /* storage unavailable */
  }
}

export function clearPendingIntent(uid: string, storage?: IntentStorage) {
  const target = intentStorage(storage)
  if (!target) return
  try {
    target.removeItem(PENDING_KEY + uid)
  } catch {
    /* ignore */
  }
}
