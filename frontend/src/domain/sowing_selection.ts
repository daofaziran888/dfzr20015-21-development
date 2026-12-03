/**
 * 播种茬口选用与长势评分关联领域逻辑。
 *
 * 业务主线（对应田间手机办理场景）：
 * 1. 同一地块（以「地块编号」为唯一身份，名称可能重复）存在多个实际播种茬口
 *    （首播 2026-06-01、补种 2026-06-05……），批次由「地块编号 + 实际播种日期」唯一确定。
 * 2. 长势评估人在手机上按地块与批次筛选播种记录，显式选用某一个播种日期，
 *    形成不可串批的「播种选用记录」。播种量为空只展示「待查」，测量数据永远不能
 *    反过来自动选定批次。
 * 3. 生长监测（样点评分）必须关联一条播种选用记录；同一条评分只引用一个可追溯的
 *    播种日期。同一次手机办理里的东点（6/1）、西点（6/5）各自独立评分，
 *    绝不把两批株高揉成一个分数。
 * 4. 样点可暂缓并交办给另一位评估人，回看时能查到评分依据或它被交给哪次办理。
 */
import { evaluateGrowthVigor, GROWTH_STAGES } from '@/services/business-rules'
import type { GrowthStage } from '@/services/business-rules'
import type { EntryRow } from '@/data/types'

// ---------------------------------------------------------------------------
// 通用常量与行工具
// ---------------------------------------------------------------------------

export const MODULE = 'sowing_selection'
export const ENTITY = '播种选用记录'
export const NAME = '播种选用'
export const OPERATION_TERM = '选用批次'
export const FIELDS = [
  '选用编号',
  '地块编号',
  '地块名称',
  '批次类型',
  '播种日期',
  '播种记录编号',
  '播种量',
  '样点编号',
  '办理编号',
  '评估人',
  '选用时间',
  '状态',
  '依据资料',
  '备注说明',
]
export const REQUIRED_FIELDS = ['选用编号', '地块编号', '播种日期']
export const STATUS_ORDER = ['草稿', '已选用', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  选用批次: '已选用',
  提交确认: '待确认',
  撤回记录: '已撤回',
}

/** 播种量为空时的统一展示文案。 */
export const AMOUNT_PENDING = '待查'

export const BATCH_KIND_FIRST = '首播'
export const BATCH_KIND_RESEED = '补种'
export const BATCH_KIND_OTHER = '其他茬口'

export const POINT_STATUS = {
  DRAFT: '待评估',
  IN_PROGRESS: '评估中',
  READY: '待确认',
  CONFIRMED: '已确认',
  DEFERRED: '暂缓',
} as const

export const SESSION_STATUS = {
  ACTIVE: '进行中',
  CONFIRMED: '已一次确认',
  HANDED: '已交接',
} as const

export const SCORE_STANDARD_VERSION = 'growth-vigor-v1'

export type BatchKind = typeof BATCH_KIND_FIRST | typeof BATCH_KIND_RESEED | typeof BATCH_KIND_OTHER
export type PointStatusValue = (typeof POINT_STATUS)[keyof typeof POINT_STATUS]
export type SessionStatusValue = (typeof SESSION_STATUS)[keyof typeof SESSION_STATUS]

export type RowLike = Record<string, unknown>

/** 读取一行里的字符串字段（去空白）。 */
export function cell(row: RowLike | EntryRow | null | undefined, key: string): string {
  if (!row) return ''
  const value = (row as RowLike)[key]
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/** 解析 JSON 数组、分号/逗号分隔列表或普通文本为字符串数组。 */
export function parseStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean)
  }
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text) return []
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item ?? '').trim()).filter(Boolean)
      }
    } catch {
      // 落到分隔符解析
    }
  }
  return text
    .split(/[;；,，\n\r|]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function parseJsonField<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined || value === '') return fallback
  if (typeof value === 'object') return value as T
  try {
    return JSON.parse(String(value)) as T
  } catch {
    return fallback
  }
}

// ---------------------------------------------------------------------------
// 地块与播种批次（茬口）
// ---------------------------------------------------------------------------

export interface PlotRecord {
  地块编号: string
  地块名称: string
  [key: string]: unknown
}

export interface SowingRecordLike {
  id?: number | string
  登记编号?: string
  地块编号?: string
  地块名称?: string
  种子品种?: string
  播种方式?: string
  播种密度?: string
  播种量?: string
  播种日期?: string
  茬口类型?: string
  批次类型?: string
  status?: string
  依据资料?: unknown
  备注说明?: string
  [key: string]: unknown
}

/** 批次唯一键：地块编号 + 实际播种日期（茬口）。 */
export function batchKeyOf(plotId: string, sowingDate: string): string {
  return `${plotId.trim()}@${sowingDate.trim()}`
}

/** 播种量展示：空值统一显示「待查」，绝不猜测。 */
export function displaySowingAmount(amount: unknown): string {
  const text = amount === null || amount === undefined ? '' : String(amount).trim()
  return text === '' ? AMOUNT_PENDING : text
}

export function isSowingAmountUnknown(amount: unknown): boolean {
  return displaySowingAmount(amount) === AMOUNT_PENDING
}

/**
 * 从缺少显式地块编号的旧播种记录里兜底识别地块编号。
 * 只认 PLOT-XX 编码或「A01地块」这类明确写法；识别不到就返回空串，
 * 绝不按作物/日期模糊猜测，避免同名田块串批。
 */
export function inferPlotIdFromSowing(row: RowLike): string {
  const explicit = cell(row, '地块编号')
  if (explicit) return explicit
  const haystack = Object.values(row)
    .map((v) => (v === null || v === undefined ? '' : String(v)))
    .join(' ')
  const coded = haystack.match(/PLOT-[A-Za-z]?\s?\d{2,4}/i)
  if (coded) return coded[0].replace(/\s+/g, '').toUpperCase()
  const short = haystack.match(/([A-Z]\d{2})\s*地块/)
  if (short) return `PLOT-${short[1]}`
  return ''
}

export interface SowingBatch {
  batchKey: string
  plotId: string
  plotName: string
  sowingRecordId: number | string
  sowingRecordNo: string
  sowingDate: string
  batchKind: BatchKind
  /** 同一地块内按播种日期排序的茬口序号（从 1 开始）。 */
  batchOrder: number
  seedVariety: string
  sowingMethod: string
  density: string
  /** 原始播种量（可能为空串）。 */
  sowingAmount: string
  /** 展示用播种量（空 → 待查）。 */
  amountDisplay: string
  amountUnknown: boolean
  status: string
  evidence: string[]
  remark: string
  /** 同一批次键下的全部播种记录编号（同日重复登记时保留可追溯）。 */
  sourceRecordNos: string[]
  raw: RowLike
}

function toPlotMap(plots: ReadonlyArray<RowLike>): Map<string, string> {
  const map = new Map<string, string>()
  for (const plot of plots) {
    const id = cell(plot, '地块编号')
    if (id) map.set(id, cell(plot, '地块名称') || id)
  }
  return map
}

/**
 * 由地块档案与播种记录构建「实际播种茬口批次」。
 * 身份永远是地块编号；同名地块（地块名称相同、编号不同）生成互不相同的批次。
 */
export function buildBatches(
  plots: ReadonlyArray<RowLike>,
  sowings: ReadonlyArray<RowLike>,
): SowingBatch[] {
  const plotNames = toPlotMap(plots)
  const groups = new Map<string, { rows: RowLike[]; plotId: string; date: string }>()

  for (const raw of sowings) {
    const date = cell(raw, '播种日期')
    if (!date) continue // 播种日期缺失不能成为可选用批次
    const plotId = inferPlotIdFromSowing(raw)
    const key = batchKeyOf(plotId, date)
    const group = groups.get(key) ?? { rows: [], plotId, date }
    group.rows.push(raw)
    groups.set(key, group)
  }

  const byPlot = new Map<string, Array<{ key: string; date: string }>>()
  for (const [key, group] of groups) {
    const list = byPlot.get(group.plotId) ?? []
    list.push({ key, date: group.date })
    byPlot.set(group.plotId, list)
  }
  for (const list of byPlot.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date))
  }

  const batches: SowingBatch[] = []
  for (const [key, group] of groups) {
    const ordered = byPlot.get(group.plotId) ?? []
    const batchOrder = ordered.findIndex((item) => item.key === key) + 1
    const preferred =
      group.rows.find((row) => cell(row, 'status') === '已确认') ?? group.rows[0]
    const explicitKind =
      cell(preferred, '茬口类型') || cell(preferred, '批次类型')
    let batchKind: BatchKind
    if (explicitKind.includes('补种')) {
      batchKind = BATCH_KIND_RESEED
    } else if (explicitKind.includes('首播') || explicitKind.includes('头茬') || explicitKind.includes('第一次')) {
      batchKind = BATCH_KIND_FIRST
    } else if (batchOrder <= 1) {
      batchKind = BATCH_KIND_FIRST
    } else {
      // 同一地块晚于首播日期的茬口，按补种处理（实际以登记的茬口类型为准）。
      batchKind = BATCH_KIND_RESEED
    }
    const amount = cell(preferred, '播种量')
    const recordNos = group.rows
      .map((row) => cell(row, '登记编号'))
      .filter(Boolean)
    batches.push({
      batchKey: key,
      plotId: group.plotId,
      plotName:
        plotNames.get(group.plotId) ||
        cell(preferred, '地块名称') ||
        (group.plotId ? '' : '未关联地块'),
      sowingRecordId: (preferred.id as number | string | undefined) ?? '',
      sowingRecordNo: cell(preferred, '登记编号'),
      sowingDate: group.date,
      batchKind,
      batchOrder: Math.max(1, batchOrder),
      seedVariety: cell(preferred, '种子品种'),
      sowingMethod: cell(preferred, '播种方式'),
      density: cell(preferred, '播种密度'),
      sowingAmount: amount,
      amountDisplay: displaySowingAmount(amount),
      amountUnknown: isSowingAmountUnknown(amount),
      status: cell(preferred, 'status') || '已确认',
      evidence: parseStringList(preferred['依据资料']),
      remark: cell(preferred, '备注说明'),
      sourceRecordNos: recordNos,
      raw: preferred,
    })
  }

  return batches.sort((a, b) => {
    const plotCompare = a.plotId.localeCompare(b.plotId)
    return plotCompare !== 0 ? plotCompare : a.sowingDate.localeCompare(b.sowingDate)
  })
}

export interface BatchFilterCriteria {
  /** 地块编号：精确匹配，是区分同名田块的唯一权威条件。 */
  plotId?: string
  /** 地块名称：模糊匹配；同名地块会全部返回，供评估人按编号辨认。 */
  plotName?: string
  /** 精确播种日期（YYYY-MM-DD）。 */
  sowingDate?: string
  dateFrom?: string
  dateTo?: string
  /** 批次类型：首播 / 补种。 */
  batchKind?: string
  /** 跨字段关键字。 */
  keyword?: string
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.trim().toLowerCase())
}

/** 按地块与实际批次筛选播种茬口。 */
export function filterBatches(batches: ReadonlyArray<SowingBatch>, criteria: BatchFilterCriteria = {}): SowingBatch[] {
  const plotId = criteria.plotId?.trim() ?? ''
  const plotName = criteria.plotName?.trim() ?? ''
  const sowingDate = criteria.sowingDate?.trim() ?? ''
  const dateFrom = criteria.dateFrom?.trim() ?? ''
  const dateTo = criteria.dateTo?.trim() ?? ''
  const batchKind = criteria.batchKind?.trim() ?? ''
  const keyword = criteria.keyword?.trim() ?? ''

  return batches.filter((batch) => {
    // 地块编号必须精确相等；空编号批次绝不因名称相似而被带入。
    if (plotId && batch.plotId !== plotId) return false
    if (plotName && !includesText(batch.plotName, plotName)) return false
    if (sowingDate && batch.sowingDate !== sowingDate) return false
    if (dateFrom && batch.sowingDate < dateFrom) return false
    if (dateTo && batch.sowingDate > dateTo) return false
    if (batchKind && batch.batchKind !== batchKind && !batch.batchKind.includes(batchKind)) {
      return false
    }
    if (keyword) {
      const haystack = [
        batch.plotId,
        batch.plotName,
        batch.sowingDate,
        batch.batchKind,
        batch.sowingRecordNo,
        batch.seedVariety,
        batch.sowingMethod,
      ].join(' ')
      if (!includesText(haystack, keyword)) return false
    }
    return true
  })
}

/**
 * 灵活入口：既接受已构建的批次，也接受原始地块/播种行或播种行数组。
 * 便于页面、服务与测试以不同形态调用同一筛选规则。
 */
export function filterSowingBatches(
  source: ReadonlyArray<SowingBatch> | { plots?: ReadonlyArray<RowLike>; sowings?: ReadonlyArray<RowLike> } | ReadonlyArray<RowLike>,
  criteria: BatchFilterCriteria = {},
  plots?: ReadonlyArray<RowLike>,
): SowingBatch[] {
  let batches: SowingBatch[]
  if (Array.isArray(source)) {
    const list = source as ReadonlyArray<RowLike | SowingBatch>
    const looksLikeBatches = list.length > 0 && 'batchKey' in (list[0] as RowLike)
    if (looksLikeBatches) {
      batches = list as SowingBatch[]
    } else {
      batches = buildBatches(plots ?? [], list as ReadonlyArray<RowLike>)
    }
  } else {
    const container = source as { plots?: ReadonlyArray<RowLike>; sowings?: ReadonlyArray<RowLike> }
    batches = buildBatches(container.plots ?? [], container.sowings ?? [])
  }
  return filterBatches(batches, criteria)
}

/** 显式按地块 + 日期定位唯一批次；找不到返回 undefined（绝不猜测最近日期）。 */
export function findBatch(
  batches: ReadonlyArray<SowingBatch>,
  plotId: string,
  sowingDate: string,
): SowingBatch | undefined {
  const key = batchKeyOf(plotId, sowingDate)
  return batches.find((batch) => batch.batchKey === key)
}

/**
 * 安全护栏：测量数据（株高/叶片等）不得用于自动选定播种批次。
 * 无论候选有几个、播种量是否为空，都返回 null，批次只能由评估人显式选用。
 */
export function autoSelectBatchForMeasurement(
  _measurement: { heightCm?: number | null; leafCount?: number | null; [key: string]: unknown },
  _candidates: ReadonlyArray<SowingBatch>,
): { batch: null; selected: false; reason: string } {
  return {
    batch: null,
    selected: false,
    reason: '播种批次必须由评估人按地块编号与实际播种日期显式筛选选用；实测株高不能自动选定批次',
  }
}

/** 选用前的批次风险提示（不阻止人工确认，但要把待查/同名风险讲清楚）。 */
export function batchSelectionWarnings(batch: SowingBatch, allBatches: ReadonlyArray<SowingBatch> = []): string[] {
  const warnings: string[] = []
  if (batch.amountUnknown) {
    warnings.push(`该批次播种量为空，显示「${AMOUNT_PENDING}」，请核对田间播种记录后再确认`)
  }
  const sameName = allBatches.filter(
    (item) => item.plotName && item.plotName === batch.plotName && item.plotId !== batch.plotId,
  )
  if (sameName.length > 0) {
    warnings.push(
      `存在同名田块「${batch.plotName}」（编号 ${sameName.map((item) => item.plotId).join('、')}），本次按编号 ${batch.plotId} 区分，请勿串批`,
    )
  }
  return warnings
}

// ---------------------------------------------------------------------------
// 播种选用记录
// ---------------------------------------------------------------------------

export interface SowingSelection {
  /** 选用记录编号 SEL-xxxx */
  selectionNo: string
  batchKey: string
  plotId: string
  plotName: string
  /** 选用时快照的唯一播种日期（后续补种/改档都不影响本记录）。 */
  sowingDate: string
  batchKind: BatchKind
  sowingRecordNo: string
  /** 原始播种量（空串表示待查）。 */
  sowingAmount: string
  amountDisplay: string
  amountUnknown: boolean
  pointNo: string
  sessionNo: string
  selectedBy: string
  deviceId: string
  selectedAt: string
  status: string
  note: string
  evidence: string[]
}

export interface SelectionInput {
  selectionNo?: string
  /** 优先用 batchKey 定位；否则用 plotId + sowingDate。 */
  batchKey?: string
  plotId?: string
  sowingDate?: string
  pointNo: string
  sessionNo: string
  selectedBy: string
  deviceId?: string
  selectedAt?: string
  status?: string
  note?: string
}

export type SelectionResult =
  | { ok: true; selection: SowingSelection }
  | { ok: false; errors: string[] }

/**
 * 形成播种选用记录：批次信息全部来自筛选出的批次快照，
 * 调用方传入的日期/地块只用于定位，不允许覆盖批次身份。
 */
export function createSelectionRecord(
  input: SelectionInput,
  batches: ReadonlyArray<SowingBatch>,
): SelectionResult {
  const errors: string[] = []
  const pointNo = input.pointNo?.trim() ?? ''
  const selectedBy = input.selectedBy?.trim() ?? ''
  if (!pointNo) errors.push('缺少样点编号')
  if (!selectedBy) errors.push('缺少选用评估人')

  let batch: SowingBatch | undefined
  const batchKey = input.batchKey?.trim() ?? ''
  if (batchKey) {
    batch = batches.find((item) => item.batchKey === batchKey)
    if (!batch) errors.push(`找不到批次键为 ${batchKey} 的播种茬口，请重新筛选`)
  } else {
    const plotId = input.plotId?.trim() ?? ''
    const sowingDate = input.sowingDate?.trim() ?? ''
    if (!plotId) errors.push('缺少地块编号，不能选用批次')
    if (!sowingDate) errors.push('缺少播种日期，不能选用批次')
    if (plotId && sowingDate) {
      batch = findBatch(batches, plotId, sowingDate)
      if (!batch) errors.push(`地块 ${plotId} 下找不到播种日期 ${sowingDate} 的茬口批次`)
    }
  }

  if (errors.length || !batch) return { ok: false, errors }

  const selection: SowingSelection = {
    selectionNo: input.selectionNo?.trim() || '',
    batchKey: batch.batchKey,
    plotId: batch.plotId,
    plotName: batch.plotName,
    sowingDate: batch.sowingDate,
    batchKind: batch.batchKind,
    sowingRecordNo: batch.sowingRecordNo,
    sowingAmount: batch.sowingAmount,
    amountDisplay: batch.amountDisplay,
    amountUnknown: batch.amountUnknown,
    pointNo,
    sessionNo: input.sessionNo?.trim() ?? '',
    selectedBy,
    deviceId: input.deviceId?.trim() ?? '',
    selectedAt: input.selectedAt?.trim() ?? '',
    status: input.status?.trim() || '已选用',
    note: input.note?.trim() ?? '',
    evidence: [...batch.evidence],
  }
  return { ok: true, selection }
}

/** 一条选用记录必须且只能引用一个播种日期。 */
export function assertSingleSowingDate(refs: ReadonlyArray<{ sowingDate?: string }>): string[] {
  const dates = [...new Set(refs.map((ref) => cell(ref as RowLike, 'sowingDate')).filter(Boolean))]
  if (dates.length <= 1) return []
  return [`同一条评分只能引用一个可追溯的播种日期，检测到多个批次日期：${dates.join('、')}`]
}

/**
 * 选用记录的可追溯解析：即便同一地块后来新增了补种批次，
 * 旧选用记录仍按其快照 batchKey 精确找回 6 月 1 日首播批次。
 */
export function resolveBatchForSelection(
  selection: Pick<SowingSelection, 'batchKey' | 'plotId' | 'sowingDate'>,
  batches: ReadonlyArray<SowingBatch>,
): SowingBatch | undefined {
  return (
    batches.find((batch) => batch.batchKey === selection.batchKey) ??
    findBatch(batches, selection.plotId, selection.sowingDate)
  )
}

/** 某地块全部历史选用日期（含后续补种），用于回看保持可查。 */
export function selectionsForPlot(
  selections: ReadonlyArray<SowingSelection>,
  plotId: string,
): SowingSelection[] {
  return selections
    .filter((item) => item.plotId === plotId)
    .sort((a, b) => a.selectedAt.localeCompare(b.selectedAt) || a.selectionNo.localeCompare(b.selectionNo))
}

// ---------------------------------------------------------------------------
// 样点测量与长势评分（一个样点 = 一条评分 = 一个播种日期）
// ---------------------------------------------------------------------------

export interface PointEvent {
  at: string
  type: string
  by: string
  text: string
  sessionNo?: string
}

export interface ScoreBasis {
  rule: typeof SCORE_STANDARD_VERSION
  standardVersion: string
  stage: GrowthStage
  heightCm: number
  leafCount: number
  fruitStatus: string
  plotId: string
  plotName: string
  sowingDate: string
  batchKey: string
  batchKind: BatchKind
  selectionNo: string
  sowingRecordNo: string
  score: '优' | '良' | '一般' | '差'
  message: string
  calculatedAt: string
}

export interface PointScoreInput {
  pointNo: string
  selection: SowingSelection
  heightCm: number
  leafCount: number
  stage: string
  fruitStatus?: string
  calculatedAt?: string
}

export type PointScoreResult = { ok: true; basis: ScoreBasis } | { ok: false; errors: string[] }

export function validateMeasurements(input: {
  heightCm?: number | string | null
  leafCount?: number | string | null
  stage?: string
  fruitStatus?: string
}): string[] {
  const errors: string[] = []
  const height = typeof input.heightCm === 'number' ? input.heightCm : parseFloat(String(input.heightCm ?? ''))
  if (Number.isNaN(height) || height < 0) errors.push('株高厘米（需为非负数字）')
  const leaves = typeof input.leafCount === 'number' ? input.leafCount : parseInt(String(input.leafCount ?? ''), 10)
  if (Number.isNaN(leaves) || leaves < 0 || !Number.isInteger(
    typeof input.leafCount === 'number' ? input.leafCount : Number(String(input.leafCount ?? '')),
  )) {
    errors.push('叶片数量（需为非负整数）')
  }
  if (!input.stage || !GROWTH_STAGES.includes(input.stage as GrowthStage)) {
    errors.push(`作物阶段（需为：${GROWTH_STAGES.join('、')}）`)
  }
  return errors
}

/** 按样点自己绑定的批次日期与所选生育阶段标准计算评分依据。 */
export function buildScoreBasis(input: PointScoreInput): ScoreBasis {
  const assessed = evaluateGrowthVigor(input.heightCm, input.leafCount, input.stage as GrowthStage)
  return {
    rule: SCORE_STANDARD_VERSION,
    standardVersion: SCORE_STANDARD_VERSION,
    stage: input.stage as GrowthStage,
    heightCm: input.heightCm,
    leafCount: input.leafCount,
    fruitStatus: input.fruitStatus?.trim() || '正常',
    plotId: input.selection.plotId,
    plotName: input.selection.plotName,
    sowingDate: input.selection.sowingDate,
    batchKey: input.selection.batchKey,
    batchKind: input.selection.batchKind,
    selectionNo: input.selection.selectionNo,
    sowingRecordNo: input.selection.sowingRecordNo,
    score: assessed.score,
    message: assessed.message,
    calculatedAt: input.calculatedAt ?? new Date().toISOString(),
  }
}

/** 评分入口：先校验「已关联唯一选用批次」，再按该批次标准评分。 */
export function scorePoint(input: PointScoreInput): PointScoreResult {
  const errors: string[] = []
  if (!input.selection?.selectionNo) errors.push('生长监测必须先关联播种选用记录，再给长势评分')
  const dateErrors = assertSingleSowingDate([input.selection])
  errors.push(...dateErrors)
  errors.push(...validateMeasurements(input))
  if (errors.length) return { ok: false, errors }
  return { ok: true, basis: buildScoreBasis(input) }
}

/**
 * 跨批次株高合并护栏：同一次手机办理里不同播种日期的样点，
 * 只能各自评分，严禁把株高平均/揉成一个分数。
 */
export function mergeHeightsAcrossBatches(
  measurements: ReadonlyArray<{ sowingDate: string; heightCm: number }>,
): never {
  const dates = [...new Set(measurements.map((item) => item.sowingDate))]
  throw new Error(
    `同一次办理中存在不同播种日期（${dates.join('、')}）的样点，株高必须按批次分别评分，不能合并为一个分数`,
  )
}

export interface SessionScoreItem {
  pointNo: string
  plotId: string
  plotName: string
  locationLabel: string
  selectionNo: string
  sowingDate: string
  batchKind: BatchKind
  stage: GrowthStage
  heightCm: number
  leafCount: number
  score: ScoreBasis['score']
  message: string
  basis: ScoreBasis
  growthRowId?: number | null
  growthNo?: string
}

export interface SessionScoreReport {
  sessionNo: string
  confirmedAt: string
  /** 每个样点一条独立评分，互不合并。 */
  items: SessionScoreItem[]
  /** 本次办理涉及的全部播种日期（允许多个，但每条评分只占一个）。 */
  batchDates: string[]
  /** 显式声明：不存在跨批次合并株高。 */
  mergedHeight: null
  rule: string
}

/** 汇总一次手机办理的多个样点评分报告（每点一个日期、一个分数）。 */
export function buildSessionReport(
  sessionNo: string,
  items: ReadonlyArray<{ point: AssessmentPoint; basis: ScoreBasis; growthRowId?: number | null; growthNo?: string }>,
  confirmedAt: string,
): SessionScoreReport {
  const reportItems: SessionScoreItem[] = items.map(({ point, basis, growthRowId, growthNo }) => ({
    pointNo: point.pointNo,
    plotId: point.plotId,
    plotName: point.plotName,
    locationLabel: point.locationLabel,
    selectionNo: basis.selectionNo,
    sowingDate: basis.sowingDate,
    batchKind: basis.batchKind,
    stage: basis.stage,
    heightCm: basis.heightCm,
    leafCount: basis.leafCount,
    score: basis.score,
    message: basis.message,
    basis,
    growthRowId: growthRowId ?? point.growthRowId ?? null,
    growthNo: growthNo ?? point.growthNo,
  }))
  return {
    sessionNo,
    confirmedAt,
    items: reportItems,
    batchDates: [...new Set(reportItems.map((item) => item.sowingDate))].sort(),
    mergedHeight: null,
    rule: '每个样点引用唯一播种选用记录与播种日期，按各自茬口标准独立评分',
  }
}

// ---------------------------------------------------------------------------
// 调查样点、手机办理、暂缓交办与回看追溯
// ---------------------------------------------------------------------------

export interface AssessmentPoint {
  pointNo: string
  plotId: string
  plotName: string
  /** 田间方位/样点名，如「东点」「西点」「北沿点」。 */
  locationLabel: string
  status: PointStatusValue
  /** 当前评估人。 */
  assessor: string
  sessionNo: string
  /** 关联的播种选用记录编号（评分前置条件）。 */
  selectionNo: string
  batchKey: string
  sowingDate: string
  batchKind: string
  heightCm: number | null
  leafCount: number | null
  stage: string
  fruitStatus: string
  measuredAt: string
  score: string
  scoreMessage: string
  /** ScoreBasis 的 JSON 字符串。 */
  basisJson: string
  evidence: string[]
  /** 暂缓后承接继续评估人。 */
  assignee: string
  /** 交办所对应的手机办理编号。 */
  handoffSessionNo: string
  deferReason: string
  growthRowId: number | null
  growthNo: string
  history: PointEvent[]
}

export interface AssessmentSession {
  sessionNo: string
  deviceId: string
  operator: string
  startedAt: string
  status: SessionStatusValue
  pointNos: string[]
  note: string
  kind: '评估办理' | '暂缓交办'
  confirmedAt?: string
}

export function createSession(input: {
  sessionNo: string
  deviceId: string
  operator: string
  startedAt: string
  pointNos?: string[]
  note?: string
  kind?: AssessmentSession['kind']
}): AssessmentSession {
  return {
    sessionNo: input.sessionNo,
    deviceId: input.deviceId,
    operator: input.operator,
    startedAt: input.startedAt,
    status: SESSION_STATUS.ACTIVE,
    pointNos: [...(input.pointNos ?? [])],
    note: input.note ?? '',
    kind: input.kind ?? '评估办理',
  }
}

function appendEvent(point: AssessmentPoint, event: PointEvent): AssessmentPoint {
  return { ...point, history: [...point.history, event] }
}

/** 绑定选用批次到样点（由服务在持久化前调用）。 */
export function bindSelectionToPoint(
  point: AssessmentPoint,
  selection: SowingSelection,
  operator: string,
  at: string,
): AssessmentPoint {
  const next: AssessmentPoint = {
    ...point,
    plotId: selection.plotId,
    plotName: selection.plotName,
    selectionNo: selection.selectionNo,
    batchKey: selection.batchKey,
    sowingDate: selection.sowingDate,
    batchKind: selection.batchKind,
    status: point.status === POINT_STATUS.CONFIRMED ? point.status : POINT_STATUS.IN_PROGRESS,
    assessor: operator || point.assessor,
  }
  return appendEvent(next, {
    at,
    type: '选用播种批次',
    by: operator,
    text: `筛选选用 ${selection.plotId}「${selection.plotName}」${selection.batchKind} ${selection.sowingDate}（${selection.sowingRecordNo || selection.batchKey}），选用记录 ${selection.selectionNo}`,
    sessionNo: selection.sessionNo || point.sessionNo,
  })
}

/** 写入评分依据到样点。 */
export function applyScoreToPoint(
  point: AssessmentPoint,
  basis: ScoreBasis,
  operator: string,
  at: string,
): AssessmentPoint {
  const next: AssessmentPoint = {
    ...point,
    heightCm: basis.heightCm,
    leafCount: basis.leafCount,
    stage: basis.stage,
    fruitStatus: basis.fruitStatus,
    score: basis.score,
    scoreMessage: basis.message,
    basisJson: JSON.stringify(basis),
    status: POINT_STATUS.READY,
    assessor: operator || point.assessor,
  }
  return appendEvent(next, {
    at,
    type: '保存长势评分',
    by: operator,
    text: `按 ${basis.sowingDate} ${basis.batchKind} 标准（${basis.stage}，株高 ${basis.heightCm}cm、${basis.leafCount} 叶）评分为「${basis.score}」`,
    sessionNo: point.sessionNo,
  })
}

/** 补传/上传播种依据资料。 */
export function appendPointEvidence(
  point: AssessmentPoint,
  materials: string[],
  operator: string,
  at: string,
  detail: string,
): AssessmentPoint {
  const merged = [...point.evidence]
  for (const material of materials) {
    if (material && !merged.includes(material)) merged.push(material)
  }
  const next = { ...point, evidence: merged }
  return appendEvent(next, {
    at,
    type: '补传播种资料',
    by: operator,
    text: detail || `补传资料：${materials.join('、')}`,
    sessionNo: point.sessionNo,
  })
}

export interface DeferInput {
  reason: string
  assignee: string
  operator: string
  at: string
  handoffSessionNo: string
}

/** 暂缓样点并交办给指定评估人；返回更新后的样点（承接人可在回看时查到）。 */
export function deferPointState(point: AssessmentPoint, input: DeferInput): AssessmentPoint {
  const next: AssessmentPoint = {
    ...point,
    status: POINT_STATUS.DEFERRED,
    assignee: input.assignee.trim(),
    handoffSessionNo: input.handoffSessionNo,
    deferReason: input.reason.trim(),
  }
  return appendEvent(
    appendEvent(next, {
      at: input.at,
      type: '暂缓评估',
      by: input.operator,
      text: `样点暂缓：${input.reason || '未填写原因'}`,
      sessionNo: point.sessionNo,
    }),
    {
      at: input.at,
      type: '交办继续评估',
      by: input.operator,
      text: `交办给 ${input.assignee} 继续评估，对应办理 ${input.handoffSessionNo}`,
      sessionNo: input.handoffSessionNo,
    },
  )
}

/** 承接人接手暂缓样点。 */
export function takeOverPointState(
  point: AssessmentPoint,
  operator: string,
  at: string,
): AssessmentPoint {
  const next: AssessmentPoint = {
    ...point,
    status: POINT_STATUS.IN_PROGRESS,
    assessor: operator,
  }
  return appendEvent(next, {
    at,
    type: '承接继续评估',
    by: operator,
    text: `承接暂缓样点（原交办办理 ${point.handoffSessionNo || '—'}），继续完成评分`,
    sessionNo: point.handoffSessionNo || point.sessionNo,
  })
}

/** 确认样点后回写生长监测记录编号。 */
export function markPointConfirmed(
  point: AssessmentPoint,
  growthRowId: number,
  growthNo: string,
  operator: string,
  at: string,
): AssessmentPoint {
  const next: AssessmentPoint = {
    ...point,
    status: POINT_STATUS.CONFIRMED,
    growthRowId,
    growthNo,
  }
  return appendEvent(next, {
    at,
    type: '确认评分',
    by: operator,
    text: `评分已确认并写入生长监测 ${growthNo || `#${growthRowId}`}，引用播种日期 ${point.sowingDate}`,
    sessionNo: point.sessionNo,
  })
}

export interface PointTrace {
  point: AssessmentPoint
  selection: SowingSelection | null
  batch: SowingBatch | null
  basis: ScoreBasis | null
  handoffSession: AssessmentSession | null
  growthRow: EntryRow | null
}

/** 回看一个样点的完整依据链：评分依据 + 选用批次 + 交办办理 + 生长记录。 */
export function buildPointTrace(
  point: AssessmentPoint,
  selections: ReadonlyArray<SowingSelection>,
  batches: ReadonlyArray<SowingBatch>,
  sessions: ReadonlyArray<AssessmentSession>,
  growthRows: ReadonlyArray<EntryRow> = [],
): PointTrace {
  const selection = selections.find((item) => item.selectionNo === point.selectionNo) ?? null
  const batch = (selection
    ? resolveBatchForSelection(selection, batches)
    : findBatch(batches, point.plotId, point.sowingDate)) ?? null
  const basis = point.basisJson ? parseJsonField<ScoreBasis | null>(point.basisJson, null) : null
  const handoffSession =
    sessions.find((session) => session.sessionNo === point.handoffSessionNo) ??
    sessions.find((session) => session.pointNos.includes(point.pointNo) && session.status === SESSION_STATUS.HANDED) ??
    null
  const growthRow =
    growthRows.find((row) => Number(row.id) === point.growthRowId) ??
    growthRows.find((row) => cell(row, '样点编号') === point.pointNo) ??
    null
  return { point, selection, batch, basis, handoffSession, growthRow }
}

/** 回看列表行：把样点状态翻译为评估人可直接理解的追溯摘要。 */
export interface TraceSummary {
  pointNo: string
  locationLabel: string
  plotId: string
  plotName: string
  status: string
  sowingDate: string
  batchKind: string
  selectionNo: string
  score: string
  assessor: string
  assignee: string
  handoffSessionNo: string
  growthNo: string
  trace: PointTrace
}

export function buildTraceSummaries(
  points: ReadonlyArray<AssessmentPoint>,
  selections: ReadonlyArray<SowingSelection>,
  batches: ReadonlyArray<SowingBatch>,
  sessions: ReadonlyArray<AssessmentSession>,
  growthRows: ReadonlyArray<EntryRow> = [],
): TraceSummary[] {
  return points.map((point) => {
    const trace = buildPointTrace(point, selections, batches, sessions, growthRows)
    return {
      pointNo: point.pointNo,
      locationLabel: point.locationLabel,
      plotId: point.plotId,
      plotName: point.plotName,
      status: point.status,
      sowingDate: point.sowingDate,
      batchKind: point.batchKind,
      selectionNo: point.selectionNo,
      score: point.score,
      assessor: point.assessor,
      assignee: point.assignee,
      handoffSessionNo: point.handoffSessionNo,
      growthNo: point.growthNo,
      trace,
    }
  })
}

// ---------------------------------------------------------------------------
// 通用模块元数据适配（供 local-service / 通用工作台使用）
// ---------------------------------------------------------------------------

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length])),
  }
}
