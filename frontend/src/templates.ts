import { z } from 'zod'
import { ordered } from './finalOrder'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { call, download, getBlob, list, StudioError } from './api'
import type { Board, Edition } from './recipe'
import { defaultBoard } from './recipe'

const str = z.string(),
  num = z.number(),
  flag = z.boolean()
export const RATIOS = ['1:1', '3:4', '9:16', '16:9'] as const
export const ratioSchema = z.enum(RATIOS)
export type RatioKey = (typeof RATIOS)[number]
export const ratioLabels: Record<RatioKey, string> = {
  '1:1': '1:1 主图',
  '3:4': '3:4 小红书',
  '9:16': '9:16 竖屏',
  '16:9': '16:9 横幅',
}
export const ratioSizes: Record<RatioKey, [number, number]> = {
  '1:1': [800, 800],
  '3:4': [1080, 1440],
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
}
export const roleSchema = z.enum(['title', 'selling', 'price', 'brand', 'custom'])
export type Role = z.infer<typeof roleSchema>
export const roleLabels: Record<Role, string> = {
  title: '标题',
  selling: '卖点',
  price: '价格',
  brand: '品牌',
  custom: '自定义',
}
const hex = str.regex(/^#[0-9a-fA-F]{6}$/)
const fontSchema = z.enum(['宋体', '苹方', 'Bodoni 72', 'Helvetica Neue'])
export const fillSchema = z.enum(['extend', 'solid', 'cover'])
export const veilSchema = z.enum(['none', 'cream', 'blue', 'ice'])
export const templateItemSchema = z.object({
  id: str.min(1).max(64),
  role: roleSchema,
  name: str.min(1).max(60),
  sample_text: str.max(300),
  x: num.min(-2).max(2),
  y: num.min(-2).max(2),
  w: num.positive().max(3),
  h: num.positive().max(3),
  size: num.positive().max(2),
  angle: num.min(-360).max(360),
  color: hex,
  font: fontSchema,
  align: z.enum(['left', 'center', 'right']),
  tracking: num.min(-0.1).max(1),
  leading: num.min(0.8).max(2),
  bold: flag,
  shadow: flag,
  outline: flag,
  hidden: flag,
})
export type TemplateItem = z.infer<typeof templateItemSchema>
export const templateBoardSchema = z.object({
  x: num.min(0).max(1),
  y: num.min(0).max(1),
  zoom: num.min(0.15).max(4),
  fill: fillSchema,
  paper: hex,
  veil: veilSchema,
  transparent: flag,
  items: z.array(templateItemSchema).max(40),
})
export type TemplateBoard = z.infer<typeof templateBoardSchema>
export const templateBrandSchema = z.object({
  brand_name: str.nullable(),
  slogan: str.nullable(),
  primary_color: hex,
  text_color: hex,
  price_prefix: str,
  font_family: z.enum(['pingfang', 'songti']),
})
export type TemplateBrand = z.infer<typeof templateBrandSchema>
export const templateSnapshotSchema = z.object({
  version: z.literal(1),
  channels: z.array(ratioSchema).min(1).max(4),
  boards: z.record(str, templateBoardSchema),
  brand: templateBrandSchema.nullable().optional(),
})
export type TemplateSnapshot = z.infer<typeof templateSnapshotSchema>
const itemParams = z.object({
  role: roleSchema,
  name: str,
  color: str,
  x: num,
  y: num,
  w: num,
  h: num,
  size: num,
  font: str,
  align: str,
})
const boardParams = z.object({
  channel: ratioSchema,
  x: num,
  y: num,
  zoom: num,
  fill: fillSchema,
  paper: str,
  veil: veilSchema,
  transparent: flag,
  item_count: num,
  items: z.array(itemParams),
})
export const templateSummarySchema = z.object({
  id: str,
  name: str,
  builtin: flag,
  archived: flag,
  editable: flag,
  revision: num,
  created_at: str.nullable(),
  updated_at: str.nullable(),
  cover_url: str,
  cover_channel: ratioSchema,
  cover_width: num,
  cover_height: num,
  sizes: z.array(ratioSchema),
  brand_included: flag,
  params: z.array(boardParams),
})
export type TemplateSummary = z.infer<typeof templateSummarySchema>
export const templateDetailSchema = templateSummarySchema.extend({
  snapshot: templateSnapshotSchema,
})
export type TemplateDetail = z.infer<typeof templateDetailSchema>
export const templatePreviewSchema = z.object({
  image: str,
  width: num,
  height: num,
  preview_width: num,
  preview_height: num,
  cover_channel: ratioSchema,
})
export type TemplatePreview = z.infer<typeof templatePreviewSchema>
export const draftProductOriginSchema = z.object({
  project_id: str.nullable().optional(),
  project_name: str.nullable().optional(),
  source_type: z.enum(['upload', 'library_asset', 'library_version']),
  source_id: str.nullable().optional(),
  original_name: str.nullable().optional(),
})
export type DraftProductOrigin = z.infer<typeof draftProductOriginSchema>
export const draftProductSchema = z.object({
  id: str,
  sku_id: str,
  product_name: str,
  selling_point: str,
  price: str,
  media_key: str,
  media_name: str,
  media_width: num.nullable().optional(),
  media_height: num.nullable().optional(),
  origin: draftProductOriginSchema.nullable().optional(),
  template_id: str,
  boards: z.record(str, templateBoardSchema),
  brand_backup: z.record(str, templateBoardSchema).nullable().optional(),
})
export type DraftProduct = z.infer<typeof draftProductSchema>
const draftTemplateRefSchema = z.object({
  template_id: str,
  name: str,
  snapshot: templateSnapshotSchema,
})
export const templateDraftSchema = z.object({
  name: str,
  channels: z.array(ratioSchema),
  products: z.array(draftProductSchema),
  templates: z.record(str, draftTemplateRefSchema),
})
export type TemplateDraft = z.infer<typeof templateDraftSchema>
const entry = z.object({ id: str, revision: num, updated: str })
export const recordOf = <T extends z.ZodType>(data: T) =>
  entry.extend({ data })
export type TemplateDraftRecord = z.infer<ReturnType<typeof recordOf<typeof templateDraftSchema>>>
export const draftSummarySchema = entry.extend({
  name: str,
  template_id: str,
  template_name: str,
  channels: z.array(ratioSchema),
  product_count: num,
  output_count: num,
  preview_key: str,
})
export type DraftSummary = z.infer<typeof draftSummarySchema>
export const draftPreviewSchema = z.object({
  image: str,
  width: num,
  height: num,
  preview_width: num,
  preview_height: num,
  revision: num,
  channel: ratioSchema,
  product_id: str,
  text_items: num,
  render_hash: str,
})
export type DraftPreview = z.infer<typeof draftPreviewSchema>
export const libraryItemSchema = z.object({
  project_id: str,
  project_name: str,
  source_type: z.enum(['asset', 'version']),
  source_id: str,
  kind: str,
  name: str,
  title: str,
  subtitle: str,
  version_code: str,
  width: num,
  height: num,
  created_at: str,
  preview_url: str,
  thumbnail_url: str,
})
export type LibraryItem = z.infer<typeof libraryItemSchema>
export const exampleAssetSchema = z.object({
  key: str,
  name: str,
  width: num,
  height: num,
  size: num,
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  sku_id: str,
  product_name: str,
  selling_point: str,
  price: str,
  origin_label: str,
})
export const libraryImportSchema = z.object({
  key: str,
  name: str,
  width: num,
  height: num,
  size: num,
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  project_id: str,
  project_name: str,
  source_type: z.enum(['asset', 'version']),
  source_id: str,
})
export type LibraryImport = z.infer<typeof libraryImportSchema>
export const statusSchema = z.enum(['unselected', 'approved', 'needs_revision', 'rejected'])
export type Status = z.infer<typeof statusSchema>
export const statusSchemaAll = z.enum([
  'all',
  'unselected',
  'approved',
  'needs_revision',
  'rejected',
])
export type FilterStatus = z.infer<typeof statusSchemaAll>
export const statusLabels: Record<Status, string> = {
  unselected: '未选稿',
  approved: '通过',
  needs_revision: '待修改',
  rejected: '淘汰',
}
export const statusOrder: Status[] = ['unselected', 'approved', 'needs_revision', 'rejected']
export const selectionCandidateSchema = z.object({
  id: str,
  index: num,
  product_id: str,
  sku_id: str,
  product_name: str,
  selling_point: str,
  price: str,
  shot: str,
  channel_key: str,
  width: num,
  height: num,
  file_url: str,
  thumbnail_url: str,
  sha256: str,
  render_hash: str,
  status: statusSchema,
  note: str,
  update_note: str,
  available: flag,
  editable: flag,
  locked_reason: str.default(''),
  media_name: str,
  board: templateBoardSchema,
  snapshot: templateSnapshotSchema,
})
export type SelectionCandidate = z.infer<typeof selectionCandidateSchema>
export const selectionDetailSchema = z.object({
  id: str,
  revision: num,
  updated: str,
  name: str,
  source_kind: z.enum(['template_draft', 'batch_job', 'campaign', 'catalog']),
  source_id: str,
  draft_id: str.nullable(),
  job_id: str.nullable(),
  draft_revision: num.nullable(),
  template_name: str,
  created_at: str,
  total: num,
  removed_count: num.default(0),
  counts: z.record(str, num),
  candidates: z.array(selectionCandidateSchema),
  final_positions: z.array(z.number().int().positive()).nullish(),
}).refine(s => !s.final_positions || (s.source_kind==='catalog' &&
    s.candidates.every((c,i) => c.available && c.status === 'approved' && c.index===i+1) &&
    ordered(s.candidates.map(c => c.sku_id), s.final_positions)))
export type SelectionDetail = z.infer<typeof selectionDetailSchema>
export const selectionSummarySchema = entry.extend({
  name: str,
  source_kind: z.enum(['template_draft', 'batch_job', 'campaign']),
  source_id: str,
  draft_id: str.nullable(),
  job_id: str.nullable(),
  total: num,
  removed_count: num.default(0),
  counts: z.record(str, num),
})
export type SelectionSummary = z.infer<typeof selectionSummarySchema>
export const complianceSchema = z.object({
  passed: flag,
  hits: z.array(z.record(str, z.unknown())),
  checked_text_count: num,
  wordlist_version: str,
  ocr_claimed: flag,
  note: str,
})
export type ComplianceResult = z.infer<typeof complianceSchema>
export const selectionEditPreviewSchema = z.object({
  image: str,
  width: num,
  height: num,
  preview_width: num,
  preview_height: num,
  channel: str,
  candidate_id: str,
  text_items: num,
  render_hash: str,
})
export const exportCheckSchema = z.object({
  selection_id: str,
  revision: num,
  filter: statusSchemaAll,
  crosses_filter: flag,
  approved_count: num,
  file_count: num,
  items: z.array(
    z.object({
      candidate_id: str,
      index: num,
      sku_id: str,
      product_name: str,
      shot: str,
      channel_key: str,
      width: num,
      height: num,
      filename: str,
      sha256: str,
    }),
  ),
  compliance: complianceSchema,
})
export type ExportCheck = z.infer<typeof exportCheckSchema>
export const selectionExportSchema = z.object({
  id: str,
  selection_id: str,
  name: str,
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'interrupted']),
  revision: num,
  filter: str,
  crosses_filter: flag,
  file_count: num,
  done: num,
  size: num,
  sha256: str,
  error: str,
  created_at: str,
  updated_at: str,
  file_url: str.nullable(),
  download_name: str,
  compliance: complianceSchema,
  items: z.array(
    z.object({
      candidate_id: str,
      sku_id: str,
      product_name: str,
      shot: str,
      channel_key: str,
      filename: str,
      width: num,
      height: num,
      size: num,
      sha256: str,
    }),
  ),
})
export type SelectionExport = z.infer<typeof selectionExportSchema>
export type DecisionInput = { candidate_id: string; status: Status; note: string }

const root = '/studio-batch'
export const templateApi = {
  templates: () => list(templateSummarySchema, root + '/templates'),
  template: (id: string) => call(templateDetailSchema, root + '/templates/' + id),
  previewTemplate: (body: unknown) =>
    call(templatePreviewSchema, root + '/templates/preview', 'POST', body),
  createTemplate: (body: unknown) =>
    call(templateDetailSchema, root + '/templates', 'POST', body),
  updateTemplate: (id: string, body: unknown) =>
    call(templateDetailSchema, root + '/templates/' + id, 'PUT', body),
  copyTemplate: (id: string, name?: string) =>
    call(templateDetailSchema, root + '/templates/' + id + '/copy', 'POST', { name }),
  exampleAssets: () =>
    call(z.object({ items: z.array(exampleAssetSchema) }), root + '/templates/example-assets', 'POST', {}),
  library: () =>
    call(
      z.object({ items: z.array(libraryItemSchema), total: num }),
      root + '/templates/library',
    ),
  importLibrary: (body: { project_id: string; source_type: 'asset' | 'version'; source_id: string }) =>
    call(libraryImportSchema, root + '/templates/library/import', 'POST', body),
  drafts: () => list(draftSummarySchema, root + '/template-drafts'),
  draft: (id: string) => call(recordOf(templateDraftSchema), root + '/template-drafts/' + id),
  createDraft: (body: unknown) =>
    call(recordOf(templateDraftSchema), root + '/template-drafts', 'POST', body),
  saveDraft: (id: string, revision: number, draft: TemplateDraft) =>
    call(recordOf(templateDraftSchema), root + '/template-drafts/' + id, 'PUT', {
      revision,
      draft,
    }),
  previewDraft: (id: string, body: unknown) =>
    call(draftPreviewSchema, root + '/template-drafts/' + id + '/preview', 'POST', body),
  selections: () => list(selectionSummarySchema, root + '/selections'),
  selection: (id: string) => call(selectionDetailSchema, root + '/selections/' + id),
  selectionFromDraft: (draftId: string) =>
    call(selectionDetailSchema, root + '/selections/from-draft', 'POST', { draft_id: draftId }),
  selectionFromJob: (jobId: string) =>
    call(selectionDetailSchema, root + '/selections/from-job', 'POST', { job_id: jobId }),
  syncSelection: (id: string) =>
    call(selectionDetailSchema, root + '/selections/' + id + '/sync', 'POST'),
  saveDecisions: (id: string, revision: number, decisions: DecisionInput[]) =>
    call(selectionDetailSchema, root + '/selections/' + id + '/decisions', 'PUT', {
      revision,
      decisions,
    }),
  editSelection: (id: string, body: unknown) =>
    call(selectionDetailSchema, root + '/selections/' + id + '/edit', 'POST', body),
  editPreview: (id: string, body: unknown) =>
    call(selectionEditPreviewSchema, root + '/selections/' + id + '/edit-preview', 'POST', body),
  exportCheck: (id: string, body: unknown) =>
    call(exportCheckSchema, root + '/selections/' + id + '/export-check', 'POST', body),
  exportSelection: (id: string, body: unknown) =>
    call(selectionExportSchema, root + '/selections/' + id + '/exports', 'POST', body),
  exports: () => list(selectionExportSchema, root + '/selection-exports'),
  exportRecord: (id: string) => call(selectionExportSchema, root + '/selection-exports/' + id),
  exportBlob: (id: string) =>
    getBlob('/api/v1' + root + '/selection-exports/' + id + '/file'),
  sourceBlob: (key: string) => getBlob('/api/v1' + root + '/sources/' + key),
}

// Download a succeeded selection export record. Desktop streams straight to the download
// folder through the Rust command (no giant JS copy); Web keeps the existing authenticated
// same-origin blob download because the Vite bridge requires X-Studio: 1 and secrets never go in URLs.
export async function saveSelectionExport(id: string, name: string): Promise<string> {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error('导出编号无效')
  if (isTauri()) {
    const saved = await invoke<string>('download_selection_export', { exportId: id }).catch((e) => {
      throw Error(String(e))
    })
    return '已存到下载文件夹 · ' + saved
  }
  const blob = await getBlob('/api/v1/studio-batch/selection-exports/' + id + '/file')
  if (!blob.size) throw Error('导出包为空')
  return download(blob, name)
}

// ---------- roles, snapshots and UI helpers ----------
export function roleForName(name: string): Role {
  const lowered = (name || '').trim().toLowerCase()
  if (/卖点|副标题|说明|selling|subtitle|info/.test(lowered)) return 'selling'
  if (/价格|售价|price/.test(lowered) && !lowered.includes('新品价')) return 'price'
  if (/品牌|brand/.test(lowered)) return 'brand'
  if (/标题|主标题|headline|title/.test(lowered)) return 'title'
  return 'custom'
}

export type LayerRoleChoice = Role | 'ignore'
export type CanvasLayerChoice = {
  key: string
  source: 'item' | 'caption'
  name: string
  text: string
  role: Role
  ignored: boolean
  reason: string
}
export type SnapshotOptions = {
  choices?: Record<string, LayerRoleChoice>
  captionColor?: string
  // Number of visible project text lines drawn before b.caption by Artwork/render.ts.
  projectTextLines?: number
}

function defaultItemChoice(it: { name?: string; text?: string; hidden?: boolean }, key: string): CanvasLayerChoice {
  const name = it.name || '文字'
  const role = roleForName(name)
  if (it.hidden) {
    return { key, source: 'item', name, text: it.text || '', role, ignored: true, reason: '画板中已隐藏，默认忽略' }
  }
  if (role !== 'custom') {
    return { key, source: 'item', name, text: it.text || '', role, ignored: false, reason: '套用时替换为新商品对应字段' }
  }
  const decorative = /分隔线|新品价|rule|line|装饰|角标|border/i.test(name)
  return {
    key,
    source: 'item',
    name,
    text: it.text || '',
    role: 'custom',
    ignored: true,
    reason: decorative
      ? '装饰或价格标签，默认忽略，避免误当旧价格'
      : '额外文字层，默认忽略旧文案；可勾选并选择角色复用位置',
  }
}

export function canvasLayerChoices(
  edition: Edition,
  ratio: RatioKey,
): CanvasLayerChoice[] {
  const board = edition.boards[ratio] ?? defaultBoard
  const choices = board.items.map((it, i) => defaultItemChoice(it, safeItemId(it.id, i)))
  if ((board.caption || '').trim() !== '') {
    choices.push({
      key: '__caption__',
      source: 'caption',
      name: '独立画板文案',
      text: board.caption,
      role: 'selling',
      ignored: false,
      reason: '独立画板文案：按所选角色替换为新商品字段，保留原位置、字色与字号',
    })
  }
  return choices
}

function captionColorOf(board: Board, explicit?: string): string {
  if (explicit && /^#[0-9a-fA-F]{6}$/.test(explicit)) return explicit
  if (!board.autoInk) return /^#[0-9a-fA-F]{6}$/.test(board.ink) ? board.ink : '#1d3043'
  if (board.veil === 'blue') return '#ffffff'
  const paper = /^#([0-9a-fA-F]{6})$/.exec(board.paper)
  if (paper) {
    const r = parseInt(paper[1].slice(0, 2), 16)
    const g = parseInt(paper[1].slice(2, 4), 16)
    const b = parseInt(paper[1].slice(4, 6), 16)
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return light > 132 ? '#1d3043' : '#ffffff'
  }
  return '#1d3043'
}

const safeItemId = (id: string, index: number) => {
  const cleaned = (id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
  return cleaned || `text-${index}-${Math.random().toString(36).slice(2, 8)}`
}
const fonts = new Set(['宋体', '苹方', 'Bodoni 72', 'Helvetica Neue'])
export function snapshotFromEdition(
  edition: Edition,
  channels: RatioKey[],
  currentRatio: RatioKey,
  options?: SnapshotOptions,
): TemplateSnapshot {
  const fallback = edition.boards[currentRatio] ?? defaultBoard
  const boards: Record<string, TemplateBoard> = {}
  for (const channel of channels) {
    const b: Board = edition.boards[channel] ?? fallback
    const W = ratioSizes[channel][0]
    const H = ratioSizes[channel][1]
    const items: TemplateItem[] = []
    b.items.forEach((it, i) => {
      const key = safeItemId(it.id, i)
      const choice = defaultItemChoice(it, key)
      const selected: LayerRoleChoice = options?.choices?.[key] ?? (choice.ignored ? 'ignore' : choice.role)
      if (selected === 'ignore') return
      items.push({
        id: key,
        role: selected,
        name: (it.name || '文字').slice(0, 60),
        sample_text: (it.text || '').slice(0, 300),
        x: Math.min(2, Math.max(-2, it.x)),
        y: Math.min(2, Math.max(-2, it.y)),
        w: Math.min(3, Math.max(0.01, it.w)),
        h: Math.min(3, Math.max(0.01, it.h)),
        size: Math.min(2, Math.max(0.005, it.size)),
        angle: it.angle || 0,
        color: /^#[0-9a-fA-F]{6}$/.test(it.color) ? it.color : '#191713',
        font: fonts.has(it.font) ? it.font : '苹方',
        align: it.align,
        tracking: it.tracking || 0,
        leading: it.leading || 1.1,
        bold: !!it.bold,
        shadow: !!it.shadow,
        outline: !!it.outline,
        hidden: !!it.hidden,
      })
    })
    // Preserve the canvas board's independent caption geometry, colour and font size as an editable layer.
    const caption = (b.caption || '').trim()
    const captionChoice: LayerRoleChoice = options?.choices?.__caption__ ?? 'selling'
    if (caption && captionChoice !== 'ignore') {
      // Artwork/render.ts draws visible project text lines first, then b.caption, with a
      // bottom clamp: top = min(H - totalLines * lineH, H * b.ty). Old project copy is not
      // carried into new products, but the caption's original row offset is preserved.
      const captionRaw = b.caption || ''
      const captionLines = captionRaw ? captionRaw.split('\n').length : 0
      const precedingLines = Math.max(0, Math.floor(options?.projectTextLines ?? 0))
      const fontPx = Math.min(W, H) * (Math.max(1, b.size || 6) / 100)
      const lineH = fontPx * 1.28
      const totalLines = precedingLines + captionLines
      const top = Math.max(0, Math.min(H - totalLines * lineH, H * b.ty))
      const captionTop = top + precedingLines * lineH
      const capHeight = fontPx + Math.max(0, captionLines - 1) * lineH
      const tx = Math.min(Math.max(0, b.tx), 0.9)
      const wNorm = Math.min(1 - tx, Math.max(0.08, 0.97 - tx))
      const yNorm = Math.max(0, Math.min(1, captionTop / H))
      const hNorm = Math.max(0.01, Math.min(1 - yNorm, (capHeight + 4) / H))
      items.push({
        id: 'board-caption',
        role: captionChoice,
        name: '独立画板文案',
        sample_text: b.caption.slice(0, 300),
        x: tx,
        y: yNorm,
        w: wNorm,
        h: hNorm,
        size: Math.max(0.005, Math.min(2, (b.size || 6) / 100)),
        angle: 0,
        color: captionColorOf(b, options?.captionColor),
        font: '苹方',
        align: 'left',
        tracking: 0,
        leading: 1.28,
        bold: true,
        shadow: true,
        outline: false,
        hidden: false,
      })
    }
    boards[channel] = {
      x: b.x,
      y: b.y,
      zoom: b.zoom,
      fill: b.fill,
      paper: b.paper,
      veil: b.veil,
      transparent: false,
      items,
    }
  }
  return { version: 1, channels, boards, brand: null }
}

export function snapshotFromBoard(
  board: TemplateBoard,
  channels: RatioKey[],
  brand: TemplateBrand | null = null,
): TemplateSnapshot {
  const boards: Record<string, TemplateBoard> = {}
  for (const ch of channels) boards[ch] = cloneBoard(board)
  return { version: 1, channels, boards, brand }
}

export function cloneBoard(board: TemplateBoard): TemplateBoard {
  return JSON.parse(JSON.stringify(board)) as TemplateBoard
}
export function cloneDraft(draft: TemplateDraft): TemplateDraft {
  return JSON.parse(JSON.stringify(draft)) as TemplateDraft
}
export function newTemplateItem(role: Role, channel: RatioKey): TemplateItem {
  const defaults: Record<Role, Partial<TemplateItem>> = {
    title: { x: 0.08, y: 0.09, w: 0.84, h: 0.15, size: 0.08, color: '#1b2f45', font: '宋体', name: '标题' },
    selling: { x: 0.08, y: 0.26, w: 0.8, h: 0.08, size: 0.038, color: '#486074', font: '苹方', name: '卖点' },
    price: { x: 0.08, y: 0.8, w: 0.5, h: 0.12, size: 0.072, color: '#1b2f45', font: 'Bodoni 72', name: '价格' },
    brand: { x: 0.08, y: 0.035, w: 0.4, h: 0.06, size: 0.032, color: '#486074', font: 'Helvetica Neue', name: '品牌' },
    custom: { x: 0.68, y: 0.055, w: 0.25, h: 0.09, size: 0.03, color: '#ffffff', font: '苹方', name: '角标' },
  }
  const d = defaults[role]
  const aspect = ratioSizes[channel][0] / ratioSizes[channel][1]
  return {
    id: 't-' + Math.random().toString(36).slice(2, 10),
    role,
    name: d.name || '文字',
    sample_text: '',
    x: d.x ?? 0.1,
    y: d.y ?? 0.1,
    w: d.w ?? 0.6,
    h: d.h ?? 0.1,
    size: d.size ?? 0.05,
    angle: 0,
    color: d.color || '#191713',
    font: d.font || '苹方',
    align: role === 'custom' ? 'right' : 'left',
    tracking: 0,
    leading: 1.1,
    bold: false,
    shadow: false,
    outline: false,
    hidden: false,
    ...(aspect ? {} : {}),
  }
}


export function initialBoardFromTemplate(
  snapshot: TemplateSnapshot,
  channel: RatioKey,
): TemplateBoard {
  const source = snapshot.boards[channel] ?? snapshot.boards[snapshot.channels[0]]
  const board = cloneBoard(source)
  board.items = board.items.map((item) => {
    if (item.role === 'title' || item.role === 'selling' || item.role === 'price')
      return { ...item, sample_text: '' }
    if (item.role === 'brand')
      return { ...item, sample_text: snapshot.brand?.brand_name || '' }
    return { ...item, sample_text: '' }
  })
  return board
}

export function displayItemText(item: TemplateItem, fields: { product_name: string; selling_point: string; price: string }) {
  if (item.role === 'title') return fields.product_name
  if (item.role === 'selling') return fields.selling_point
  if (item.role === 'price') return fields.price
  return item.sample_text
}

export function countStatuses(candidates: { status: Status; available?: boolean }[]) {
  const counts: Record<Status, number> = { unselected: 0, approved: 0, needs_revision: 0, rejected: 0 }
  for (const c of candidates) counts[c.status]++
  return counts
}
export function filterCandidates(candidates: SelectionCandidate[], filter: FilterStatus) {
  return filter === 'all' ? candidates : candidates.filter((c) => c.status === filter)
}
export function approvedCandidates(candidates: SelectionCandidate[]) {
  return candidates.filter((c) => c.status === 'approved' && c.available)
}
export function crossesFilter(filter: FilterStatus, approvedCount: number) {
  return approvedCount > 0 && filter !== 'all' && filter !== 'approved'
}
export function selectionStatusIcon(status: Status) {
  return status === 'approved'
    ? 'check'
    : status === 'needs_revision'
      ? 'pencil'
      : status === 'rejected'
        ? 'x'
        : 'circle'
}
export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}
export function templateErrorHint(error: unknown) {
  if (error instanceof StudioError) {
    if (error.code === 'TEXT_OVERFLOW')
      return error.message + '。请缩短文案、增大文本框或减小字号后再试。'
    if (error.code === 'REVISION_CONFLICT')
      return error.message + '。本窗口修改已保留，请先点击页面上的「载入最新选稿」或「载入最新草稿」查看最新版本后再操作。'
    if (error.code === 'DRAFT_CHANGED')
      return error.message + '。请点击「回到最新草稿」查看最新草稿并重新进入选稿后再操作。'
    if (error.code === 'COMPLIANCE_BLOCKED') return error.message
    if (error.code === 'OFFLINE') return error.message + '。可重试，相同请求编号不会重复打包。'
  }
  return error instanceof Error ? error.message : '操作失败，请重试'
}

// ---------- writers ----------
type Phase = 'empty' | 'saving' | 'saved' | 'failed' | 'conflict'
const backupKey = (prefix: string, id: string) => `mira.${prefix}.${id}`

export class TemplateDraftWriter {
  private timer?: number
  private writing?: Promise<void>
  private pending?: TemplateDraft
  private inflight?: TemplateDraft
  private blocked = false
  private conflict = false
  revision = 0
  id = ''
  constructor(private notify: (phase: Phase, error?: string) => void) {}
  get dirty() {
    return !!this.pending || !!this.inflight || !!this.writing
  }
  get statusBlocked() {
    return this.blocked || this.conflict
  }
  get isConflict() {
    return this.conflict
  }
  adopt(id: string, revision: number, _draft: TemplateDraft) {
    void _draft
    clearTimeout(this.timer)
    this.id = id
    this.revision = revision
    this.pending = undefined
    this.inflight = undefined
    this.blocked = false
    this.conflict = false
    this.clearBackup(id)
    this.notify('saved')
  }
  dispose() {
    clearTimeout(this.timer)
  }
  clearBackup(id: string) {
    try {
      localStorage.removeItem(backupKey('templateDraft', id))
    } catch {
      /* ignore */
    }
  }
  restoreBackup(id: string): { base: number; draft: TemplateDraft } | undefined {
    try {
      const raw = localStorage.getItem(backupKey('templateDraft', id))
      if (!raw) return
      const parsed = JSON.parse(raw) as { base?: number; draft?: TemplateDraft }
      if (typeof parsed.base !== 'number' || !parsed.draft) return
      return { base: parsed.base, draft: templateDraftSchema.parse(parsed.draft) }
    } catch {
      return
    }
  }
  queue(draft: TemplateDraft) {
    this.pending = draft
    this.writeBackup()
    if (this.blocked || this.conflict) return
    this.notify('saving')
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.flush().catch(() => {}), 380)
  }
  private latestDraft(): TemplateDraft | undefined {
    return this.pending ?? this.inflight
  }
  private writeBackup() {
    const draft = this.latestDraft()
    if (!draft || !this.id) {
      if (this.id) this.clearBackup(this.id)
      return
    }
    try {
      localStorage.setItem(
        backupKey('templateDraft', this.id),
        JSON.stringify({ base: this.revision, draft }),
      )
    } catch {
      /* ignore quota errors, keep in-memory pending */
    }
  }
  async flush(): Promise<{ id: string; revision: number; draft?: TemplateDraft }> {
    clearTimeout(this.timer)
    if (this.conflict)
      throw new StudioError('REVISION_CONFLICT', '草稿在另一窗口已更新，已保留本窗口修改，请先处理冲突')
    if (!this.pending && !this.inflight) return { id: this.id, revision: this.revision }
    this.blocked = false
    if (this.writing) await this.writing
    while (this.pending) {
      if (this.writing) {
        await this.writing
        continue
      }
      const draft = this.pending
      const base = this.revision
      this.pending = undefined
      this.inflight = draft
      this.writeBackup()
      this.notify('saving')
      this.writing = (async () => {
        try {
          const saved = await templateApi.saveDraft(this.id, base, draft)
          this.revision = saved.revision
          if (this.inflight === draft) this.inflight = undefined
          if (this.pending) {
            // Newer edits are still pending: re-base their local backup on the accepted revision.
            this.writeBackup()
          } else {
            this.clearBackup(this.id)
            this.notify('saved')
          }
        } catch (error) {
          this.conflict = error instanceof StudioError && error.code === 'REVISION_CONFLICT'
          this.blocked = !this.conflict
          if (this.inflight === draft) this.inflight = undefined
          if (!this.pending) this.pending = draft
          this.writeBackup()
          this.notify(
            this.conflict ? 'conflict' : 'failed',
            error instanceof Error ? error.message : '草稿保存失败，请重试',
          )
          throw error
        } finally {
          this.writing = undefined
        }
      })()
      try {
        await this.writing
      } catch (error) {
        throw error
      }
      if (this.blocked || this.conflict) break
    }
    return { id: this.id, revision: this.revision, draft: this.pending }
  }
  adoptLatest(saved: { id: string; revision: number; data: TemplateDraft }) {
    clearTimeout(this.timer)
    this.revision = saved.revision
    this.pending = undefined
    this.inflight = undefined
    this.blocked = false
    this.conflict = false
    this.clearBackup(saved.id)
    this.notify('saved')
  }
}

export class SelectionWriter {
  private timer?: number
  private writing?: Promise<void>
  private pending = new Map<string, DecisionInput>()
  private inflight?: { batch: DecisionInput[]; base: number }
  private blocked = false
  private conflict = false
  revision = 0
  id = ''
  constructor(
    private notify: (phase: Phase, error?: string) => void,
    private onSaved?: (record: SelectionDetail) => void,
  ) {}
  adopt(id: string, revision: number) {
    clearTimeout(this.timer)
    this.id = id
    this.revision = revision
    this.pending.clear()
    this.inflight = undefined
    this.blocked = false
    this.conflict = false
    this.notify('saved')
  }
  dispose() {
    clearTimeout(this.timer)
  }
  get dirty() {
    return this.pending.size > 0 || !!this.inflight || !!this.writing
  }
  get isConflict() {
    return this.conflict
  }
  queue(decisions: DecisionInput[]) {
    for (const decision of decisions) this.pending.set(decision.candidate_id, decision)
    this.writeBackup()
    if (this.blocked || this.conflict) return
    this.notify('saving')
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.flush().catch(() => {}), 180)
  }
  private mergedPending(): DecisionInput[] {
    const merged = new Map<string, DecisionInput>()
    if (this.inflight) for (const d of this.inflight.batch) merged.set(d.candidate_id, d)
    for (const d of this.pending.values()) merged.set(d.candidate_id, d)
    return Array.from(merged.values())
  }
  private writeBackup() {
    const merged = this.mergedPending()
    if (!merged.length || !this.id) {
      if (this.id) {
        try {
          localStorage.removeItem(backupKey('selectionPending', this.id))
        } catch {
          /* ignore */
        }
      }
      return
    }
    try {
      localStorage.setItem(
        backupKey('selectionPending', this.id),
        JSON.stringify({ base: this.revision, pending: merged }),
      )
    } catch {
      /* ignore */
    }
  }
  private restoreBatch(batch: DecisionInput[]) {
    for (const d of batch) if (!this.pending.has(d.candidate_id)) this.pending.set(d.candidate_id, d)
  }
  async flush(): Promise<SelectionDetail | undefined> {
    clearTimeout(this.timer)
    if (this.conflict)
      throw new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新，本窗口修改未覆盖服务器')
    if (this.writing) await this.writing
    let result: SelectionDetail | undefined
    while (this.pending.size) {
      if (this.writing) {
        await this.writing
        continue
      }
      const batch = Array.from(this.pending.values())
      const base = this.revision
      this.pending.clear()
      this.inflight = { batch, base }
      this.writeBackup()
      this.notify('saving')
      this.writing = (async () => {
        try {
          result = await templateApi.saveDecisions(this.id, base, batch)
          this.revision = result.revision
          if (this.inflight?.batch === batch) this.inflight = undefined
          if (!this.pending.size) {
            try {
              localStorage.removeItem(backupKey('selectionPending', this.id))
            } catch {
              /* ignore */
            }
            this.notify('saved')
            this.onSaved?.(result)
          } else {
            // Pending edits are now relative to the accepted revision, including any in-flight batch.
            this.writeBackup()
          }
        } catch (error) {
          this.conflict = error instanceof StudioError && error.code === 'REVISION_CONFLICT'
          this.blocked = !this.conflict
          if (this.inflight?.batch === batch) this.inflight = undefined
          this.restoreBatch(batch)
          this.writeBackup()
          this.notify(
            this.conflict ? 'conflict' : 'failed',
            error instanceof Error ? error.message : '选稿结论保存失败，请重试',
          )
          throw error
        } finally {
          this.writing = undefined
        }
      })()
      try {
        await this.writing
      } catch (error) {
        throw error
      }
      if (this.blocked || this.conflict) break
    }
    return result
  }
  retry() {
    if (this.conflict) return Promise.reject(new StudioError('REVISION_CONFLICT', '请先载入最新选稿结论'))
    this.blocked = false
    return this.flush()
  }
  restorePending(revision: number): DecisionInput[] {
    try {
      const raw = localStorage.getItem(backupKey('selectionPending', this.id))
      if (!raw) return []
      const parsed = JSON.parse(raw) as { base?: number; pending?: unknown }
      if (parsed.base !== revision) {
        // Another window already committed a newer revision; never let an old local copy overwrite it.
        localStorage.removeItem(backupKey('selectionPending', this.id))
        return []
      }
      if (!Array.isArray(parsed.pending)) return []
      const allowed = new Set(['unselected', 'approved', 'needs_revision', 'rejected'])
      return parsed.pending.filter((d): d is DecisionInput => {
        if (!d || typeof d !== 'object') return false
        const row = d as Partial<DecisionInput>
        return (
          typeof row.candidate_id === 'string' &&
          typeof row.status === 'string' &&
          allowed.has(row.status) &&
          typeof row.note === 'string'
        )
      })
    } catch {
      return []
    }
  }
  resetRevision(revision: number) {
    clearTimeout(this.timer)
    this.revision = revision
    this.pending.clear()
    this.inflight = undefined
    this.blocked = false
    this.conflict = false
    try {
      localStorage.removeItem(backupKey('selectionPending', this.id))
    } catch {
      /* ignore */
    }
    this.notify('saved')
  }
}
