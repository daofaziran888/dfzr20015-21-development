/**
 * 播种茬口筛选 / 播种选用记录 / 关联样点评分 / 暂缓交办 的领域规则测试。
 * 场景：PLOT-A01「东畈稻田」首播 2026-06-01（东点）与补种 2026-06-05（西点），
 * 另有同名但编号不同的 PLOT-A03，播种量为空显示待查，两批评分不得合并。
 */
import { describe, it, expect } from 'vitest'
import {
  buildBatches,
  filterBatches,
  filterSowingBatches,
  findBatch,
  displaySowingAmount,
  isSowingAmountUnknown,
  autoSelectBatchForMeasurement,
  batchSelectionWarnings,
  createSelectionRecord,
  assertSingleSowingDate,
  resolveBatchForSelection,
  scorePoint,
  mergeHeightsAcrossBatches,
  buildSessionReport,
  deferPointState,
  createSession,
  buildPointTrace,
  buildTraceSummaries,
  bindSelectionToPoint,
  applyScoreToPoint,
  POINT_STATUS,
  AMOUNT_PENDING,
} from '@/domain/sowing_selection'
import type { AssessmentPoint, SowingSelection } from '@/domain/sowing_selection'

const plots = [
  { 地块编号: 'PLOT-A01', 地块名称: '东畈稻田' },
  { 地块编号: 'PLOT-A02', 地块名称: '西洼稻田' },
  { 地块编号: 'PLOT-A03', 地块名称: '东畈稻田' },
]

const sowings = [
  {
    id: 1, 登记编号: 'SOWI-0001', 地块编号: 'PLOT-A01', 地块名称: '东畈稻田',
    种子品种: '南粳46', 播种方式: '机插秧', 播种密度: '1.8万穴/亩',
    播种量: '3.2公斤/亩', 茬口类型: '首播', 播种日期: '2026-06-01', status: '已确认',
    依据资料: ['sowi-0001-凭证.jpg'],
  },
  {
    id: 6, 登记编号: 'SOWI-0006', 地块编号: 'PLOT-A01', 地块名称: '东畈稻田',
    种子品种: '南粳46', 播种方式: '直播', 播种密度: '4.2公斤/亩',
    播种量: '', 茬口类型: '补种', 播种日期: '2026-06-05', status: '已确认',
    依据资料: ['本机田间播种记录-SOWI-0006'],
  },
  {
    id: 7, 登记编号: 'SOWI-0007', 地块编号: 'PLOT-A03', 地块名称: '东畈稻田',
    种子品种: '南粳46', 播种方式: '机插秧', 播种密度: '1.9万穴/亩',
    播种量: '3.5公斤/亩', 茬口类型: '首播', 播种日期: '2026-06-02', status: '已确认',
    依据资料: [],
  },
  {
    id: 5, 登记编号: 'SOWI-0005', 备注说明: 'A02地块下季备播种',
    播种量: '', 播种日期: '2026-06-03', status: '草稿',
  },
]

const batches = buildBatches(plots, sowings)

describe('buildBatches - 按地块编号与实际播种日期区分茬口', () => {
  it('同一地块的首播与补种生成两个独立批次', () => {
    const a01 = batches.filter((b) => b.plotId === 'PLOT-A01')
    expect(a01.map((b) => b.sowingDate).sort()).toEqual(['2026-06-01', '2026-06-05'])
    expect(a01.find((b) => b.sowingDate === '2026-06-01')?.batchKind).toBe('首播')
    expect(a01.find((b) => b.sowingDate === '2026-06-05')?.batchKind).toBe('补种')
    expect(a01.find((b) => b.sowingDate === '2026-06-01')?.batchOrder).toBe(1)
    expect(a01.find((b) => b.sowingDate === '2026-06-05')?.batchOrder).toBe(2)
  })

  it('名称相同的田块按地块编号分成不同批次，不串到一起', () => {
    const sameName = batches.filter((b) => b.plotName === '东畈稻田')
    expect(sameName.map((b) => b.plotId).sort()).toEqual(['PLOT-A01', 'PLOT-A01', 'PLOT-A03'])
    const keys = new Set(sameName.map((b) => b.batchKey))
    expect(keys.size).toBe(3)
    expect(findBatch(batches, 'PLOT-A03', '2026-06-02')?.sowingRecordNo).toBe('SOWI-0007')
  })

  it('缺少显式地块编号时只从明确编码兜底识别，识别不到则不猜', () => {
    const a02 = findBatch(batches, 'PLOT-A02', '2026-06-03')
    expect(a02).toBeTruthy()
    expect(a02?.plotId).toBe('PLOT-A02')
    expect(batches.some((b) => b.plotId === '')).toBe(false)
  })

  it('播种日期为空的记录不能成为可选用批次', () => {
    const withEmptyDate = buildBatches(plots, [{ 地块编号: 'PLOT-A01', 播种日期: '' }])
    expect(withEmptyDate).toEqual([])
  })
})

describe('filterBatches - 地块与批次双重过滤', () => {
  it('按地块编号精确过滤出同一块田的 6月1日和6月5日两批', () => {
    const result = filterBatches(batches, { plotId: 'PLOT-A01' })
    expect(result.length).toBe(2)
    expect(result.map((b) => b.sowingDate)).toEqual(['2026-06-01', '2026-06-05'])
  })

  it('地块名称过滤会暴露同名田块，但编号条件把它们分开', () => {
    const byName = filterBatches(batches, { plotName: '东畈稻田' })
    expect(byName.length).toBe(3)
    const onlyA01 = filterBatches(batches, { plotName: '东畈稻田', plotId: 'PLOT-A01' })
    expect(onlyA01.length).toBe(2)
    expect(onlyA01.every((b) => b.plotId === 'PLOT-A01')).toBe(true)
  })

  it('地块编号 + 播种日期唯一定位 6月5日补种批', () => {
    const west = filterBatches(batches, { plotId: 'PLOT-A01', sowingDate: '2026-06-05' })
    expect(west.length).toBe(1)
    expect(west[0].batchKind).toBe('补种')
    expect(west[0].sowingRecordNo).toBe('SOWI-0006')
  })

  it('支持灵活入参（原始播种行 + 地块）', () => {
    const result = filterSowingBatches(sowings, { plotId: 'PLOT-A01' }, plots)
    expect(result.length).toBe(2)
    const container = filterSowingBatches({ plots, sowings }, { batchKind: '补种' })
    expect(container.map((b) => b.batchKey)).toContain('PLOT-A01@2026-06-05')
  })
})

describe('播种量为空 → 待查，且测量不能自动选批', () => {
  it('空播种量展示为待查', () => {
    expect(displaySowingAmount('')).toBe(AMOUNT_PENDING)
    expect(displaySowingAmount(null)).toBe(AMOUNT_PENDING)
    expect(displaySowingAmount(undefined)).toBe(AMOUNT_PENDING)
    expect(displaySowingAmount('3.2公斤/亩')).toBe('3.2公斤/亩')
    const west = findBatch(batches, 'PLOT-A01', '2026-06-05')!
    expect(west.amountUnknown).toBe(true)
    expect(west.amountDisplay).toBe('待查')
    expect(isSowingAmountUnknown('')).toBe(true)
  })

  it('任何测量数据都不能自动选定批次', () => {
    const result = autoSelectBatchForMeasurement({ heightCm: 30, leafCount: 5 }, batches)
    expect(result.selected).toBe(false)
    expect(result.batch).toBeNull()
  })

  it('待查批次与同名地块会给出明确风险提示', () => {
    const west = findBatch(batches, 'PLOT-A01', '2026-06-05')!
    const warnings = batchSelectionWarnings(west, batches)
    expect(warnings.some((w) => w.includes('待查'))).toBe(true)
    const east = findBatch(batches, 'PLOT-A01', '2026-06-01')!
    const eastWarnings = batchSelectionWarnings(east, batches)
    expect(eastWarnings.some((w) => w.includes('PLOT-A03'))).toBe(true)
  })
})

describe('createSelectionRecord - 播种选用记录', () => {
  it('为西点选用 6月5日补种批，记录快照包含唯一播种日期', () => {
    const result = createSelectionRecord(
      {
        selectionNo: 'SEL-0003',
        batchKey: 'PLOT-A01@2026-06-05',
        pointNo: 'PT-A01-W',
        sessionNo: 'SESS-20260805-01',
        selectedBy: '张三',
        selectedAt: '2026-08-05 09:40:00',
      },
      batches,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.selection.sowingDate).toBe('2026-06-05')
      expect(result.selection.plotId).toBe('PLOT-A01')
      expect(result.selection.batchKind).toBe('补种')
      expect(result.selection.amountDisplay).toBe('待查')
      expect(result.selection.selectionNo).toBe('SEL-0003')
    }
  })

  it('用地块编号+日期也能定位批次', () => {
    const result = createSelectionRecord(
      { selectionNo: 'SEL-0004', plotId: 'PLOT-A01', sowingDate: '2026-06-01', pointNo: 'PT-A01-E', sessionNo: 'S1', selectedBy: '张三' },
      batches,
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.selection.sowingRecordNo).toBe('SOWI-0001')
  })

  it('地块或日期缺失、批次不存在、评估人缺失都被拒绝', () => {
    expect(createSelectionRecord({ pointNo: 'P', sessionNo: 'S', selectedBy: '张三' }, batches).ok).toBe(false)
    expect(
      createSelectionRecord({ plotId: 'PLOT-A01', sowingDate: '2026-07-01', pointNo: 'P', sessionNo: 'S', selectedBy: '张三' }, batches),
    ).toEqual({ ok: false, errors: expect.arrayContaining([expect.stringContaining('找不到')]) })
    expect(
      createSelectionRecord({ batchKey: 'PLOT-A01@2026-06-01', pointNo: '', sessionNo: 'S', selectedBy: '张三' }, batches),
    ).toEqual({ ok: false, errors: expect.arrayContaining([expect.stringContaining('样点')]) })
    expect(
      createSelectionRecord({ batchKey: 'PLOT-A01@2026-06-01', pointNo: 'P', sessionNo: 'S', selectedBy: '' }, batches),
    ).toEqual({ ok: false, errors: expect.arrayContaining([expect.stringContaining('评估人')]) })
  })

  it('后续新增补种批次不影响已确认评估引用的 6月1日日期可查', () => {
    const withLaterReseed = [
      ...batches,
      buildBatches(plots, [{ id: 8, 登记编号: 'SOWI-0008', 地块编号: 'PLOT-A01', 播种日期: '2026-06-20', 茬口类型: '补种', 播种量: '4公斤/亩', status: '已确认' }])[0],
    ]
    const eastSelection: SowingSelection = {
      selectionNo: 'SEL-0001', batchKey: 'PLOT-A01@2026-06-01', plotId: 'PLOT-A01', plotName: '东畈稻田',
      sowingDate: '2026-06-01', batchKind: '首播', sowingRecordNo: 'SOWI-0001', sowingAmount: '3.2公斤/亩',
      amountDisplay: '3.2公斤/亩', amountUnknown: false, pointNo: 'PT-A01-E', sessionNo: 'SESS-1',
      selectedBy: '张三', deviceId: '', selectedAt: '2026-08-05 09:12:00', status: '已选用', note: '', evidence: [],
    }
    const resolved = resolveBatchForSelection(eastSelection, withLaterReseed)
    expect(resolved?.sowingDate).toBe('2026-06-01')
    expect(filterBatches(withLaterReseed, { plotId: 'PLOT-A01' }).map((b) => b.sowingDate)).toEqual([
      '2026-06-01', '2026-06-05', '2026-06-20',
    ])
  })
})

describe('评分关联选用记录，一条评分只引用一个播种日期', () => {
  const eastSelection: SowingSelection = {
    selectionNo: 'SEL-0001', batchKey: 'PLOT-A01@2026-06-01', plotId: 'PLOT-A01', plotName: '东畈稻田',
    sowingDate: '2026-06-01', batchKind: '首播', sowingRecordNo: 'SOWI-0001', sowingAmount: '3.2公斤/亩',
    amountDisplay: '3.2公斤/亩', amountUnknown: false, pointNo: 'PT-A01-E', sessionNo: 'SESS-20260805-01',
    selectedBy: '张三', deviceId: 'PHONE-ZS-01', selectedAt: '2026-08-05 09:12:00', status: '已选用', note: '', evidence: [],
  }
  const westSelection: SowingSelection = {
    ...eastSelection,
    selectionNo: 'SEL-0003', batchKey: 'PLOT-A01@2026-06-05', sowingDate: '2026-06-05',
    batchKind: '补种', sowingRecordNo: 'SOWI-0006', sowingAmount: '', amountDisplay: '待查', amountUnknown: true,
    pointNo: 'PT-A01-W',
  }

  it('东点按 6月1日首播 + 拔节期标准评分为良，依据只引用 6月1日', () => {
    const result = scorePoint({ pointNo: 'PT-A01-E', selection: eastSelection, heightCm: 65, leafCount: 8, stage: '拔节期' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.basis.score).toBe('良')
      expect(result.basis.sowingDate).toBe('2026-06-01')
      expect(result.basis.selectionNo).toBe('SEL-0001')
    }
  })

  it('西点按 6月5日补种 + 分蘖期标准独立评分，依据只引用 6月5日', () => {
    const result = scorePoint({ pointNo: 'PT-A01-W', selection: westSelection, heightCm: 30, leafCount: 5, stage: '分蘖期' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.basis.score).toBe('良')
      expect(result.basis.sowingDate).toBe('2026-06-05')
      expect(result.basis.batchKind).toBe('补种')
    }
  })

  it('未关联选用记录不能评分', () => {
    const result = scorePoint({
      pointNo: 'P',
      selection: { ...eastSelection, selectionNo: '' },
      heightCm: 65, leafCount: 8, stage: '拔节期',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join('')).toContain('播种选用记录')
  })

  it('非法株高/叶片/阶段被拒绝', () => {
    expect(scorePoint({ pointNo: 'P', selection: eastSelection, heightCm: 'abc' as unknown as number, leafCount: 8, stage: '拔节期' }).ok).toBe(false)
    expect(scorePoint({ pointNo: 'P', selection: eastSelection, heightCm: 65, leafCount: -1, stage: '拔节期' }).ok).toBe(false)
    expect(scorePoint({ pointNo: 'P', selection: eastSelection, heightCm: 65, leafCount: 8, stage: '火星期' }).ok).toBe(false)
  })

  it('单条评分引用多个日期会被断言拦截', () => {
    expect(assertSingleSowingDate([{ sowingDate: '2026-06-01' }])).toEqual([])
    const errors = assertSingleSowingDate([{ sowingDate: '2026-06-01' }, { sowingDate: '2026-06-05' }])
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('2026-06-01')
    expect(errors[0]).toContain('2026-06-05')
  })

  it('跨批次株高合并护栏直接抛错', () => {
    expect(() => mergeHeightsAcrossBatches([
      { sowingDate: '2026-06-01', heightCm: 65 },
      { sowingDate: '2026-06-05', heightCm: 30 },
    ])).toThrow(/不能合并/)
  })

  it('同一次手机办理的两个样点生成两条独立评分报告，不揉成一个分数', () => {
    const eastResult = scorePoint({ pointNo: 'PT-A01-E', selection: eastSelection, heightCm: 65, leafCount: 8, stage: '拔节期' })
    const westResult = scorePoint({ pointNo: 'PT-A01-W', selection: westSelection, heightCm: 30, leafCount: 5, stage: '分蘖期' })
    expect(eastResult.ok && westResult.ok).toBe(true)
    if (!eastResult.ok || !westResult.ok) throw new Error('评分应当成功')
    const eastPoint = { pointNo: 'PT-A01-E', plotId: 'PLOT-A01', plotName: '东畈稻田', locationLabel: '东点', status: POINT_STATUS.READY, assessor: '张三', sessionNo: 'S', selectionNo: 'SEL-0001', batchKey: 'PLOT-A01@2026-06-01', sowingDate: '2026-06-01', batchKind: '首播', heightCm: 65, leafCount: 8, stage: '拔节期', fruitStatus: '', measuredAt: '', score: '良', scoreMessage: '', basisJson: '', evidence: [], assignee: '', handoffSessionNo: '', deferReason: '', growthRowId: null, growthNo: '', history: [] } as AssessmentPoint
    const westPoint = { ...eastPoint, pointNo: 'PT-A01-W', locationLabel: '西点', selectionNo: 'SEL-0003', batchKey: 'PLOT-A01@2026-06-05', sowingDate: '2026-06-05', batchKind: '补种', heightCm: 30, leafCount: 5, stage: '分蘖期' }
    const report = buildSessionReport('SESS-20260805-01', [
      { point: eastPoint, basis: eastResult.basis },
      { point: westPoint, basis: westResult.basis },
    ], '2026-08-05 10:00:00')
    expect(report.items.length).toBe(2)
    expect(report.batchDates).toEqual(['2026-06-01', '2026-06-05'])
    expect(report.mergedHeight).toBeNull()
    expect(report.items[0].heightCm).toBe(65)
    expect(report.items[1].heightCm).toBe(30)
    // 两个分数各自成立，不存在 47.5cm 的合并株高
    expect(report.items.some((item) => item.heightCm === 47.5)).toBe(false)
    expect(report.items[0].score).toBe('良')
    expect(report.items[1].score).toBe('良')
  })
})

describe('暂缓交办与回看追溯', () => {
  function northPoint(): AssessmentPoint {
    return {
      pointNo: 'PT-A01-N', plotId: 'PLOT-A01', plotName: '东畈稻田', locationLabel: '北沿点',
      status: POINT_STATUS.IN_PROGRESS, assessor: '张三', sessionNo: 'SESS-20260804-H01',
      selectionNo: 'SEL-0002', batchKey: 'PLOT-A01@2026-06-01', sowingDate: '2026-06-01', batchKind: '首播',
      heightCm: 48, leafCount: 7, stage: '分蘖期', fruitStatus: '分蘖', measuredAt: '2026-08-04',
      score: '', scoreMessage: '', basisJson: '', evidence: [], assignee: '', handoffSessionNo: '',
      deferReason: '', growthRowId: null, growthNo: '', history: [],
    }
  }

  it('暂缓时记录承接评估人和交办办理，并写入流转事件', () => {
    const handoff = createSession({
      sessionNo: 'SESS-20260804-H01', deviceId: 'PHONE-LS-02', operator: '李四',
      startedAt: '2026-08-04 17:20:00', pointNos: ['PT-A01-N'], note: '北沿积水', kind: '暂缓交办',
    })
    const deferred = deferPointState(northPoint(), {
      reason: '北沿积水，需排水后复测株高', assignee: '李四', operator: '张三',
      at: '2026-08-04 17:20:00', handoffSessionNo: handoff.sessionNo,
    })
    expect(deferred.status).toBe(POINT_STATUS.DEFERRED)
    expect(deferred.assignee).toBe('李四')
    expect(deferred.handoffSessionNo).toBe('SESS-20260804-H01')
    expect(deferred.history.map((e) => e.type)).toContain('暂缓评估')
    expect(deferred.history.map((e) => e.type)).toContain('交办继续评估')
    expect(deferred.history[deferred.history.length - 1].text).toContain('李四')
  })

  it('回看能查到暂缓样点被交给哪次办理、由谁继续', () => {
    const point = deferPointState(northPoint(), {
      reason: '积水', assignee: '李四', operator: '张三', at: '2026-08-04 17:20:00',
      handoffSessionNo: 'SESS-20260804-H01',
    })
    const sessions = [createSession({
      sessionNo: 'SESS-20260804-H01', deviceId: 'PHONE-LS-02', operator: '李四',
      startedAt: '2026-08-04 17:20:00', pointNos: ['PT-A01-N'], kind: '暂缓交办',
    })]
    const trace = buildPointTrace(point, [], batches, sessions)
    expect(trace.handoffSession?.sessionNo).toBe('SESS-20260804-H01')
    expect(trace.handoffSession?.operator).toBe('李四')
    expect(trace.point.assignee).toBe('李四')

    const summaries = buildTraceSummaries([point], [], batches, sessions)
    expect(summaries[0].status).toBe('暂缓')
    expect(summaries[0].assignee).toBe('李四')
    expect(summaries[0].handoffSessionNo).toBe('SESS-20260804-H01')
  })

  it('绑定选用与评分会保留完整事件链，重开后依据仍指向原播种日期', () => {
    let point = northPoint()
    const selection: SowingSelection = {
      selectionNo: 'SEL-0002', batchKey: 'PLOT-A01@2026-06-01', plotId: 'PLOT-A01', plotName: '东畈稻田',
      sowingDate: '2026-06-01', batchKind: '首播', sowingRecordNo: 'SOWI-0001', sowingAmount: '3.2公斤/亩',
      amountDisplay: '3.2公斤/亩', amountUnknown: false, pointNo: 'PT-A01-N', sessionNo: 'SESS-20260804-H01',
      selectedBy: '张三', deviceId: '', selectedAt: '2026-08-04 16:40:00', status: '已选用', note: '', evidence: [],
    }
    point = bindSelectionToPoint(point, selection, '张三', '2026-08-04 16:40:00')
    const scored = scorePoint({ pointNo: 'PT-A01-N', selection, heightCm: 48, leafCount: 7, stage: '分蘖期' })
    expect(scored.ok).toBe(true)
    if (scored.ok) {
      point = applyScoreToPoint(point, scored.basis, '张三', '2026-08-04 16:50:00')
      const trace = buildPointTrace(point, [selection], batches, [])
      expect(trace.basis?.sowingDate).toBe('2026-06-01')
      expect(trace.selection?.selectionNo).toBe('SEL-0002')
    }
  })
})
