/**
 * 播种选用工作流本地服务。
 *
 * 负责把 localStorage 里的通用 EntryRow 映射为领域模型，
 * 并把「筛选批次 → 选用记录 → 样点评分 → 一次办理确认 → 暂缓交办 → 回看追溯」
 * 的动作统一落盘。评分确认时通过 local-service 写入生长监测（growth）记录，
 * 使「生长监测必须关联播种选用记录」在数据层成立。
 */
import { createEntry, runAction } from '@/api/local-service'
import { listRows, saveRows, resetRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  applyScoreToPoint,
  appendPointEvidence,
  bindSelectionToPoint,
  buildPointTrace,
  buildSessionReport,
  buildTraceSummaries,
  cell,
  createSelectionRecord,
  createSession,
  deferPointState,
  filterBatches,
  markPointConfirmed,
  parseJsonField,
  parseStringList,
  scorePoint,
  takeOverPointState,
  batchKeyOf,
  buildBatches,
} from '@/domain/sowing_selection'
import type {
  AssessmentPoint,
  AssessmentSession,
  BatchFilterCriteria,
  PointTrace,
  ScoreBasis,
  SessionScoreReport,
  SowingBatch,
  SowingSelection,
  TraceSummary,
} from '@/domain/sowing_selection'

export const SELECTION_KEY = 'sowing_selection'
export const POINT_KEY = 'survey_point'
export const SESSION_KEY = 'assessment_session'
const DEVICE_KEY = 'field-patrol:selection-device'
const OPERATOR_KEY = 'field-patrol:selection-operator'
const CURRENT_SESSION_KEY = 'field-patrol:current-assessment-session'

export interface ServiceResult<T> {
  ok: boolean
  message: string
  errors?: string[]
  data?: T
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

export function nowStamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function todayStamp(date = new Date()): string {
  return nowStamp(date).slice(0, 10)
}

export function getDeviceId(): string {
  const store = storage()
  const existing = store?.getItem(DEVICE_KEY)
  if (existing) return existing
  const id = `PHONE-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
  try {
    store?.setItem(DEVICE_KEY, id)
  } catch {
    // 隐私模式等场景下仅本次会话有效
  }
  return id
}

export function getOperator(): string {
  return storage()?.getItem(OPERATOR_KEY)?.trim() || '张三'
}

export function setOperator(name: string): void {
  try {
    storage()?.setItem(OPERATOR_KEY, name.trim())
  } catch {
    // 忽略持久化失败
  }
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function pad4(value: number): string {
  return String(value).padStart(4, '0')
}

// ---------------------------------------------------------------------------
// 行 ↔ 领域模型映射
// ---------------------------------------------------------------------------

export function rowToSelection(row: EntryRow): SowingSelection {
  const plotId = cell(row, '地块编号')
  const sowingDate = cell(row, '播种日期')
  const amount = cell(row, '播种量')
  return {
    selectionNo: cell(row, '选用编号'),
    batchKey: cell(row, '批次键') || batchKeyOf(plotId, sowingDate),
    plotId,
    plotName: cell(row, '地块名称'),
    sowingDate,
    batchKind: (cell(row, '批次类型') || '首播') as SowingSelection['batchKind'],
    sowingRecordNo: cell(row, '播种记录编号'),
    sowingAmount: amount,
    amountDisplay: amount || '待查',
    amountUnknown: amount === '',
    pointNo: cell(row, '样点编号'),
    sessionNo: cell(row, '办理编号'),
    selectedBy: cell(row, '评估人'),
    deviceId: cell(row, '手机标识'),
    selectedAt: cell(row, '选用时间'),
    status: rowStatus(row, '已选用'),
    note: cell(row, '备注说明'),
    evidence: parseStringList(row['依据资料']),
  }
}

function selectionToRow(selection: SowingSelection, id: number): EntryRow {
  return {
    id,
    status: selection.status,
    pending: selection.status !== '已确认',
    abnormal: false,
    选用编号: selection.selectionNo,
    地块编号: selection.plotId,
    地块名称: selection.plotName,
    批次类型: selection.batchKind,
    播种日期: selection.sowingDate,
    播种记录编号: selection.sowingRecordNo,
    播种量: selection.sowingAmount,
    样点编号: selection.pointNo,
    办理编号: selection.sessionNo,
    评估人: selection.selectedBy,
    选用时间: selection.selectedAt,
    依据资料: JSON.stringify(selection.evidence),
    备注说明: selection.note,
  }
}

function numberOrNull(value: unknown): number | null {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

/** EntryRow 的状态统一存在英文 status 字段；兼容可能的中文「状态」列。 */
function rowStatus(row: EntryRow, fallback: string): string {
  const direct = typeof row.status === 'string' ? row.status.trim() : ''
  return direct || cell(row, '状态') || fallback
}

export function rowToPoint(row: EntryRow): AssessmentPoint {
  return {
    pointNo: cell(row, '样点编号'),
    plotId: cell(row, '地块编号'),
    plotName: cell(row, '地块名称'),
    locationLabel: cell(row, '方位') || cell(row, '样点编号'),
    status: rowStatus(row, '待评估') as AssessmentPoint['status'],
    assessor: cell(row, '评估人'),
    sessionNo: cell(row, '办理编号'),
    selectionNo: cell(row, '选用记录编号'),
    batchKey: cell(row, '批次键'),
    sowingDate: cell(row, '播种日期'),
    batchKind: cell(row, '批次类型'),
    heightCm: numberOrNull(row['株高厘米']),
    leafCount: numberOrNull(row['叶片数量']),
    stage: cell(row, '作物阶段'),
    fruitStatus: cell(row, '果穗状态'),
    measuredAt: cell(row, '测量日期'),
    score: cell(row, '长势评分'),
    scoreMessage: '',
    basisJson: typeof row['评分依据'] === 'string' ? row['评分依据'] : JSON.stringify(row['评分依据'] ?? ''),
    evidence: parseStringList(row['依据资料']),
    assignee: cell(row, '承接评估人'),
    handoffSessionNo: cell(row, '交办办理编号'),
    deferReason: cell(row, '暂缓原因'),
    growthRowId: numberOrNull(row['生长记录id']),
    growthNo: cell(row, '生长记录编号'),
    history: parseJsonField<AssessmentPoint['history']>(row['流转记录'], []),
  }
}

function pointToRow(point: AssessmentPoint, id: number): EntryRow {
  return {
    id,
    status: point.status,
    pending: point.status !== '已确认',
    abnormal: false,
    样点编号: point.pointNo,
    地块编号: point.plotId,
    地块名称: point.plotName,
    方位: point.locationLabel,
    批次键: point.batchKey,
    批次类型: point.batchKind,
    播种日期: point.sowingDate,
    选用记录编号: point.selectionNo,
    办理编号: point.sessionNo,
    株高厘米: point.heightCm ?? '',
    叶片数量: point.leafCount ?? '',
    果穗状态: point.fruitStatus,
    作物阶段: point.stage,
    测量日期: point.measuredAt,
    长势评分: point.score,
    评分依据: point.basisJson,
    依据资料: JSON.stringify(point.evidence),
    评估人: point.assessor,
    承接评估人: point.assignee,
    交办办理编号: point.handoffSessionNo,
    暂缓原因: point.deferReason,
    生长记录编号: point.growthNo,
    生长记录id: point.growthRowId ?? '',
    流转记录: JSON.stringify(point.history),
    备注说明: point.history.length ? point.history[point.history.length - 1]?.text ?? '' : '',
  }
}

export function rowToSession(row: EntryRow): AssessmentSession {
  return {
    sessionNo: cell(row, '办理编号'),
    deviceId: cell(row, '手机标识'),
    operator: cell(row, '办理人'),
    startedAt: cell(row, '开始时间'),
    status: rowStatus(row, '进行中') as AssessmentSession['status'],
    pointNos: parseStringList(row['样点编号']),
    note: cell(row, '备注说明'),
    kind: cell(row, '办理类型') === '暂缓交办' ? '暂缓交办' : '评估办理',
  }
}

function sessionToRow(session: AssessmentSession, id: number): EntryRow {
  return {
    id,
    status: session.status,
    pending: session.status !== '已一次确认',
    abnormal: false,
    办理编号: session.sessionNo,
    手机标识: session.deviceId,
    办理人: session.operator,
    开始时间: session.startedAt,
    办理类型: session.kind,
    样点编号: JSON.stringify(session.pointNos),
    备注说明: session.note,
  }
}

// ---------------------------------------------------------------------------
// 工作流读取
// ---------------------------------------------------------------------------

export interface WorkflowData {
  plots: EntryRow[]
  sowings: EntryRow[]
  batches: SowingBatch[]
  selectionRows: EntryRow[]
  selections: SowingSelection[]
  pointRows: EntryRow[]
  points: AssessmentPoint[]
  sessionRows: EntryRow[]
  sessions: AssessmentSession[]
  growthRows: EntryRow[]
}

export function loadWorkflow(): WorkflowData {
  const plots = listRows('plot')
  const sowings = listRows('sowing')
  const selectionRows = listRows(SELECTION_KEY)
  const pointRows = listRows(POINT_KEY)
  const sessionRows = listRows(SESSION_KEY)
  const growthRows = listRows('growth')
  return {
    plots,
    sowings,
    batches: buildBatches(plots, sowings),
    selectionRows,
    selections: selectionRows.map(rowToSelection),
    pointRows,
    points: pointRows.map(rowToPoint),
    sessionRows,
    sessions: sessionRows.map(rowToSession),
    growthRows,
  }
}

export function listBatches(criteria: BatchFilterCriteria = {}): SowingBatch[] {
  const data = loadWorkflow()
  return filterBatches(data.batches, criteria)
}

export function getCurrentSessionNo(data?: WorkflowData): string {
  const stored = storage()?.getItem(CURRENT_SESSION_KEY)?.trim()
  const workflow = data ?? loadWorkflow()
  if (stored && workflow.sessions.some((session) => session.sessionNo === stored)) return stored
  const active = workflow.sessions.find((session) => session.status === '进行中' && session.kind === '评估办理')
  return active?.sessionNo ?? workflow.sessions.find((session) => session.status === '进行中')?.sessionNo ?? ''
}

export function setCurrentSessionNo(sessionNo: string): void {
  try {
    storage()?.setItem(CURRENT_SESSION_KEY, sessionNo)
  } catch {
    // ignore
  }
}

function savePoint(point: AssessmentPoint): void {
  const rows = listRows(POINT_KEY)
  const index = rows.findIndex((row) => cell(row, '样点编号') === point.pointNo)
  const id = index >= 0 ? Number(rows[index].id) || index + 1 : nextId(rows)
  const row = pointToRow(point, id)
  if (index >= 0) {
    const next = [...rows]
    next[index] = row
    saveRows(POINT_KEY, next)
  } else {
    saveRows(POINT_KEY, [...rows, row])
  }
}

function saveSelection(selection: SowingSelection): void {
  const rows = listRows(SELECTION_KEY)
  const index = rows.findIndex((row) => cell(row, '选用编号') === selection.selectionNo)
  const id = index >= 0 ? Number(rows[index].id) || index + 1 : nextId(rows)
  const row = selectionToRow(selection, id)
  if (index >= 0) {
    const next = [...rows]
    next[index] = row
    saveRows(SELECTION_KEY, next)
  } else {
    saveRows(SELECTION_KEY, [...rows, row])
  }
}

function saveSession(session: AssessmentSession): void {
  const rows = listRows(SESSION_KEY)
  const index = rows.findIndex((row) => cell(row, '办理编号') === session.sessionNo)
  const id = index >= 0 ? Number(rows[index].id) || index + 1 : nextId(rows)
  const row = sessionToRow(session, id)
  if (index >= 0) {
    const next = [...rows]
    next[index] = row
    saveRows(SESSION_KEY, next)
  } else {
    saveRows(SESSION_KEY, [...rows, row])
  }
}

// ---------------------------------------------------------------------------
// 动作：筛选选用
// ---------------------------------------------------------------------------

export interface ChooseBatchArgs {
  pointNo: string
  batchKey?: string
  plotId?: string
  sowingDate?: string
  operator?: string
}

/** 为指定样点显式选用一个播种批次，形成播种选用记录并绑定到样点。 */
export function chooseBatchForPoint(args: ChooseBatchArgs): ServiceResult<{ selection: SowingSelection; point: AssessmentPoint }> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const operator = args.operator?.trim() || getOperator()
  const sessionNo = point.sessionNo || getCurrentSessionNo(data)
  const selectionNo = `SEL-${pad4(Math.max(0, ...data.selections.map((item) => parseInt(item.selectionNo.replace(/\D/g, ''), 10) || 0)) + 1)}`

  const result = createSelectionRecord(
    {
      selectionNo,
      batchKey: args.batchKey,
      plotId: args.plotId,
      sowingDate: args.sowingDate,
      pointNo: point.pointNo,
      sessionNo,
      selectedBy: operator,
      deviceId: getDeviceId(),
      selectedAt: nowStamp(),
    },
    data.batches,
  )
  if (!result.ok) return { ok: false, message: result.errors.join('；'), errors: result.errors }

  const selection = result.selection
  // 样点属于固定地块；即使两块田名称相同，也禁止把别的编号地块的批次绑到该样点。
  if (point.plotId && selection.plotId !== point.plotId) {
    return {
      ok: false,
      message: `样点 ${point.pointNo} 属于地块 ${point.plotId}，不能选用 ${selection.plotId} 的批次；同名田块也不能串到一起`,
      errors: ['地块编号与样点所属地块不一致'],
    }
  }
  saveSelection(selection)

  const updatedPoint = bindSelectionToPoint(point, selection, operator, nowStamp())
  savePoint(updatedPoint)

  // 确保办理的样点清单包含该点。
  if (sessionNo) {
    const session = data.sessions.find((item) => item.sessionNo === sessionNo)
    if (session && !session.pointNos.includes(point.pointNo)) {
      saveSession({ ...session, pointNos: [...session.pointNos, point.pointNo] })
    }
  }

  return {
    ok: true,
    message: `已形成播种选用记录 ${selection.selectionNo}：${selection.plotId} ${selection.batchKind} ${selection.sowingDate}`,
    data: { selection, point: updatedPoint },
  }
}

// ---------------------------------------------------------------------------
// 动作：评分
// ---------------------------------------------------------------------------

export interface ScoreArgs {
  pointNo: string
  heightCm: number | string
  leafCount: number | string
  stage: string
  fruitStatus?: string
  operator?: string
}

/** 按样点已绑定的播种选用批次计算并暂存评分依据。 */
export function savePointScore(args: ScoreArgs): ServiceResult<{ point: AssessmentPoint; basis: ScoreBasis }> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const selection = data.selections.find((item) => item.selectionNo === point.selectionNo)
  if (!selection) {
    return { ok: false, message: '该样点尚未关联播种选用记录，请先按地块与播种日期筛选并选用批次' }
  }
  const height = typeof args.heightCm === 'number' ? args.heightCm : Number(String(args.heightCm).trim())
  const leaves = typeof args.leafCount === 'number' ? args.leafCount : Number(String(args.leafCount).trim())
  const scored = scorePoint({
    pointNo: point.pointNo,
    selection,
    heightCm: height,
    leafCount: leaves,
    stage: args.stage,
    fruitStatus: args.fruitStatus ?? point.fruitStatus,
    calculatedAt: new Date().toISOString(),
  })
  if (!scored.ok) return { ok: false, message: scored.errors.join('；'), errors: scored.errors }

  const operator = args.operator?.trim() || getOperator()
  const updated = applyScoreToPoint(point, scored.basis, operator, nowStamp())
  savePoint(updated)
  return { ok: true, message: `已按 ${scored.basis.sowingDate} ${scored.basis.batchKind} 标准评分：${scored.basis.score}`, data: { point: updated, basis: scored.basis } }
}

// ---------------------------------------------------------------------------
// 动作：补传资料
// ---------------------------------------------------------------------------

/** 从本机田间播种记录（sowing 模块）补传样点所属批次的确茬口资料。 */
export function pullSowingEvidence(args: { pointNo: string; operator?: string }): ServiceResult<{ point: AssessmentPoint; materials: string[] }> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const batch = data.batches.find((item) => item.batchKey === point.batchKey)
  if (!batch) {
    return { ok: false, message: '该样点还没有绑定可追溯的播种批次，无法从田间播种记录补传资料' }
  }
  const materials = [
    `本机田间播种记录 ${batch.sowingRecordNo || batch.batchKey}`,
    ...batch.evidence.filter((item) => !item.startsWith('本机田间播种记录')),
  ]
  const operator = args.operator?.trim() || getOperator()
  const detail = `从这部手机的田间播种记录补传${batch.plotId}「${batch.plotName}」${batch.batchKind} ${batch.sowingDate}（${batch.sowingRecordNo || '无登记编号'}）确属本茬口的资料：${materials.join('、')}`
  const updated = appendPointEvidence(point, materials, operator, nowStamp(), detail)
  savePoint(updated)
  return { ok: true, message: '已补传播种依据资料并记入样点流转', data: { point: updated, materials } }
}

/** 上传/登记一个资料文件（文件名留痕；内容不入库，避免撑爆 localStorage）。 */
export function attachEvidenceFile(args: { pointNo: string; fileName: string; operator?: string }): ServiceResult<AssessmentPoint> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const material = `上传资料：${args.fileName}`
  const updated = appendPointEvidence(
    point,
    [material],
    args.operator?.trim() || getOperator(),
    nowStamp(),
    `补传资料文件 ${args.fileName}`,
  )
  savePoint(updated)
  return { ok: true, message: `资料 ${args.fileName} 已登记到样点`, data: updated }
}

// ---------------------------------------------------------------------------
// 动作：确认评分（写入生长监测）
// ---------------------------------------------------------------------------

export interface ConfirmPointResult {
  point: AssessmentPoint
  growthId: number
  growthNo: string
}

/** 确认单个样点评分：每条评分只写一条生长监测，只引用一个播种日期。 */
export function confirmPoint(args: { pointNo: string; operator?: string }): ServiceResult<ConfirmPointResult> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  if (point.status === '已确认' && point.growthRowId) {
    return { ok: true, message: `样点 ${point.pointNo} 已确认（生长记录 ${point.growthNo || point.growthRowId}）`, data: { point, growthId: Number(point.growthRowId), growthNo: point.growthNo } }
  }
  const selection = data.selections.find((item) => item.selectionNo === point.selectionNo)
  if (!selection) return { ok: false, message: '缺少播种选用记录，不能确认评分' }

  const operator = args.operator?.trim() || point.assessor || getOperator()
  let basis = parseJsonField<ScoreBasis | null>(point.basisJson, null)
  if (!basis) {
    // 没有暂存依据时，用样点现有测量值当场评分。
    const scored = scorePoint({
      pointNo: point.pointNo,
      selection,
      heightCm: point.heightCm ?? NaN,
      leafCount: point.leafCount ?? NaN,
      stage: point.stage,
      fruitStatus: point.fruitStatus,
      calculatedAt: new Date().toISOString(),
    })
    if (!scored.ok) return { ok: false, message: scored.errors.join('；'), errors: scored.errors }
    basis = scored.basis
  }
  const growthRows = listRows('growth')
  const growthId = nextId(growthRows)
  const growthNo = `GROW-${pad4(growthId)}`
  const values: Record<string, string> = {
    株高厘米: String(basis.heightCm),
    叶片数量: String(basis.leafCount),
    果穗状态: basis.fruitStatus || point.fruitStatus || '正常',
    测量日期: point.measuredAt || todayStamp(),
    选用记录编号: selection.selectionNo,
    播种日期: selection.sowingDate,
    地块编号: point.plotId,
    样点编号: point.pointNo,
    办理编号: point.sessionNo,
    长势评分: basis.score,
    评估人: operator,
    登记编号: growthNo,
    负责人: operator,
    生效版本: 'v1.0',
    备注说明: `播种选用 ${selection.selectionNo}｜${selection.plotId} ${selection.batchKind} ${selection.sowingDate}｜${basis.stage}｜${basis.message}`,
  }
  const created = createEntry('growth', values)
  if (!created.ok || typeof created.id !== 'number') {
    return { ok: false, message: created.message }
  }
  const applied = runAction('growth', created.id, '记录生长')
  if (!applied.ok) return { ok: false, message: applied.message }

  const updated = markPointConfirmed(point, created.id, growthNo, operator, nowStamp())
  savePoint(updated)
  return {
    ok: true,
    message: `${point.locationLabel}评分「${basis.score}」已确认，生长监测 ${growthNo} 引用播种日期 ${selection.sowingDate}`,
    data: { point: updated, growthId: created.id, growthNo },
  }
}

/** 一次确认同一手机办理下的全部样点；不同批次各自成条，不合并株高与分数。 */
export function confirmSession(args: { sessionNo?: string; operator?: string } = {}): ServiceResult<SessionScoreReport> {
  const data = loadWorkflow()
  const sessionNo = args.sessionNo?.trim() || getCurrentSessionNo(data)
  const session = data.sessions.find((item) => item.sessionNo === sessionNo)
  if (!session) return { ok: false, message: `没有找到办理 ${sessionNo}` }

  const points = session.pointNos
    .map((no) => data.points.find((point) => point.pointNo === no))
    .filter((point): point is AssessmentPoint => Boolean(point))

  const blockers: string[] = []
  for (const point of points) {
    if (point.status === '已确认') continue
    if (!point.selectionNo) blockers.push(`${point.pointNo}（${point.locationLabel}）尚未选用播种批次`)
    else if (!point.basisJson && (!point.score || point.heightCm === null)) {
      blockers.push(`${point.pointNo}（${point.locationLabel}）尚未完成评分`)
    }
  }
  if (blockers.length) {
    return { ok: false, message: '本次办理还有样点未完成批次选用或评分：' + blockers.join('；'), errors: blockers }
  }

  const operator = args.operator?.trim() || session.operator || getOperator()
  const receipts: Array<{ point: AssessmentPoint; basis: NonNullable<PointTrace['basis']>; growthRowId?: number; growthNo?: string }> = []
  for (const point of points) {
    if (point.status === '已确认' && point.growthRowId) {
      const basis = parseJsonField<PointTrace['basis']>(point.basisJson, null)
      if (basis) receipts.push({ point, basis, growthRowId: point.growthRowId, growthNo: point.growthNo })
      continue
    }
    const result = confirmPoint({ pointNo: point.pointNo, operator })
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message }
    }
    const refreshed = loadWorkflow()
    const refreshedPoint = refreshed.points.find((item) => item.pointNo === point.pointNo) ?? result.data.point
    const basis = parseJsonField<PointTrace['basis']>(refreshedPoint.basisJson, null)
    if (basis) receipts.push({ point: refreshedPoint, basis, growthRowId: result.data.growthId, growthNo: result.data.growthNo })
  }

  const confirmedAt = nowStamp()
  const updatedSession: AssessmentSession = { ...session, status: '已一次确认', confirmedAt }
  saveSession(updatedSession)

  const report = buildSessionReport(session.sessionNo, receipts, confirmedAt)
  return {
    ok: true,
    message: `本次手机办理 ${session.sessionNo} 已一次确认 ${report.items.length} 个样点，分别引用 ${report.batchDates.join('、')}`,
    data: report,
  }
}

// ---------------------------------------------------------------------------
// 动作：暂缓与交办
// ---------------------------------------------------------------------------

export interface DeferArgs {
  pointNo: string
  reason: string
  assignee: string
  operator?: string
}

/** 暂缓样点并交办给后续评估人，生成可回看的交办办理记录。 */
export function deferPoint(args: DeferArgs): ServiceResult<{ point: AssessmentPoint; session: AssessmentSession }> {
  const reason = args.reason.trim()
  const assignee = args.assignee.trim()
  if (!reason) return { ok: false, message: '请填写暂缓原因' }
  if (!assignee) return { ok: false, message: '请选择继续评估人' }

  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const operator = args.operator?.trim() || getOperator()
  const compact = todayStamp().replace(/-/g, '')
  const handoffCount = data.sessions.filter((item) => item.kind === '暂缓交办').length + 1
  const handoffNo = `SESS-${compact}-H${pad4(handoffCount).slice(-2)}`
  const at = nowStamp()
  const handoff = createSession({
    sessionNo: handoffNo,
    deviceId: getDeviceId(),
    operator: assignee,
    startedAt: at,
    pointNos: [point.pointNo],
    note: reason,
    kind: '暂缓交办',
  })
  saveSession(handoff)
  const updated = deferPointState(point, { reason, assignee, operator, at, handoffSessionNo: handoffNo })
  savePoint(updated)
  return { ok: true, message: `样点 ${point.pointNo} 已暂缓并交办给 ${assignee}（办理 ${handoffNo}）`, data: { point: updated, session: handoff } }
}

/** 承接人接手暂缓样点。 */
export function takeOverPoint(args: { pointNo: string; operator?: string }): ServiceResult<AssessmentPoint> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === args.pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${args.pointNo}` }
  const updated = takeOverPointState(point, args.operator?.trim() || getOperator(), nowStamp())
  savePoint(updated)
  return { ok: true, message: `已由 ${updated.assessor} 承接样点 ${point.pointNo} 继续评估`, data: updated }
}

// ---------------------------------------------------------------------------
// 回看追溯
// ---------------------------------------------------------------------------

export function getPointTrace(pointNo: string): ServiceResult<PointTrace> {
  const data = loadWorkflow()
  const point = data.points.find((item) => item.pointNo === pointNo)
  if (!point) return { ok: false, message: `没有找到样点 ${pointNo}` }
  return { ok: true, message: '', data: buildPointTrace(point, data.selections, data.batches, data.sessions, data.growthRows) }
}

export function listTraceSummaries(): TraceSummary[] {
  const data = loadWorkflow()
  return buildTraceSummaries(data.points, data.selections, data.batches, data.sessions, data.growthRows)
}

/** 重置本工作流的三张业务表为示例场景（不影响地块/播种等基础模块）。 */
export function resetWorkflowData(): void {
  resetRows(SELECTION_KEY)
  resetRows(POINT_KEY)
  resetRows(SESSION_KEY)
  try {
    storage()?.removeItem(CURRENT_SESSION_KEY)
  } catch {
    // ignore
  }
}
