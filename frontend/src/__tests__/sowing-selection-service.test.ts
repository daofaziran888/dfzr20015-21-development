/**
 * 播种选用工作流服务集成测试：
 * 用 localStorage 种子数据走一遍题述手机办理全过程，
 * 并模拟「重新打开评分」后东点仍引用 6 月 1 日、西点依据可查、暂缓点交办可查。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { listRows, saveRows, resetRows } from '@/data/local-store'
import { listEntries, moduleMeta } from '@/api/local-service'
import { domainFor } from '@/domain'
import {
  loadWorkflow,
  listBatches,
  chooseBatchForPoint,
  savePointScore,
  pullSowingEvidence,
  attachEvidenceFile,
  confirmSession,
  confirmPoint,
  deferPoint,
  takeOverPoint,
  getPointTrace,
  listTraceSummaries,
  getCurrentSessionNo,
  resetWorkflowData,
  SELECTION_KEY,
  POINT_KEY,
  SESSION_KEY,
} from '@/api/selection-service'

beforeEach(() => {
  localStorage.clear()
  resetWorkflowData()
  resetRows('growth')
})

describe('种子场景与通用模块登记', () => {
  it('sowing_selection 已登记为通用模块，种子含东点 SEL-0001', () => {
    expect(moduleMeta('sowing_selection').name).toBe('播种选用')
    expect(domainFor('sowing_selection').validate({})).toEqual(
      expect.arrayContaining(['选用编号', '地块编号', '播种日期']),
    )
    const page = listEntries('sowing_selection')
    expect(page.total).toBe(2)
    expect(page.items.map((row) => row['选用编号'])).toContain('SEL-0001')
  })

  it('当前手机办理是 SESS-20260805-01，包含东点与西点', () => {
    const data = loadWorkflow()
    expect(getCurrentSessionNo(data)).toBe('SESS-20260805-01')
    const session = data.sessions.find((item) => item.sessionNo === 'SESS-20260805-01')
    expect(session?.pointNos).toEqual(['PT-A01-E', 'PT-A01-W'])
    const east = data.points.find((p) => p.pointNo === 'PT-A01-E')!
    expect(east.selectionNo).toBe('SEL-0001')
    expect(east.sowingDate).toBe('2026-06-01')
    expect(east.score).toBe('良')
  })

  it('同一块 PLOT-A01 筛选出 6月1日与6月5日两批，6月5日播种量待查', () => {
    const batches = listBatches({ plotId: 'PLOT-A01' })
    expect(batches.map((b) => b.sowingDate).sort()).toEqual(['2026-06-01', '2026-06-05'])
    const west = batches.find((b) => b.sowingDate === '2026-06-05')!
    expect(west.batchKind).toBe('补种')
    expect(west.amountDisplay).toBe('待查')
  })

  it('按同名「东畈稻田」筛选会同时看到 PLOT-A01 与 PLOT-A03', () => {
    const sameName = listBatches({ plotName: '东畈稻田' })
    expect(new Set(sameName.map((b) => b.plotId))).toEqual(new Set(['PLOT-A01', 'PLOT-A03']))
  })
})

describe('题述手机办理全过程', () => {
  it('筛选两批 → 东点维持6/1 → 西点选用6/5并补传资料 → 各自评分 → 一次确认两条生长记录 → 重开可追溯', () => {
    // 1) 先按首播评东点：种子里东点已有 6/1 的评分依据（良，拔节期 65cm/8叶）。
    const eastBefore = getPointTrace('PT-A01-E')
    expect(eastBefore.ok).toBe(true)
    expect(eastBefore.data?.basis?.sowingDate).toBe('2026-06-01')
    expect(eastBefore.data?.selection?.selectionNo).toBe('SEL-0001')

    // 2) 为西点显式选用 6 月 5 日补种批（播种量为空显示待查，但人工选用被允许）。
    const choose = chooseBatchForPoint({
      pointNo: 'PT-A01-W',
      batchKey: 'PLOT-A01@2026-06-05',
      operator: '张三',
    })
    expect(choose.ok, choose.message).toBe(true)
    expect(choose.data?.selection.selectionNo).toBe('SEL-0003')
    expect(choose.data?.selection.sowingDate).toBe('2026-06-05')
    expect(choose.data?.selection.amountDisplay).toBe('待查')

    // 3) 准备确认时，从这部手机的田间播种记录补传西点确属补种的资料。
    const evidence = pullSowingEvidence({ pointNo: 'PT-A01-W', operator: '张三' })
    expect(evidence.ok, evidence.message).toBe(true)
    expect(evidence.data?.materials.join(' ')).toContain('SOWI-0006')
    const withFile = attachEvidenceFile({ pointNo: 'PT-A01-W', fileName: 'west-reseed-voucher.jpg' })
    expect(withFile.ok).toBe(true)

    // 4) 西点按补种批次对应的分蘖期标准评分（30cm/5叶 → 良）。
    const westScore = savePointScore({
      pointNo: 'PT-A01-W', heightCm: 30, leafCount: 5, stage: '分蘖期', fruitStatus: '分蘖', operator: '张三',
    })
    expect(westScore.ok, westScore.message).toBe(true)
    expect(westScore.data?.basis.score).toBe('良')
    expect(westScore.data?.basis.sowingDate).toBe('2026-06-05')

    // 5) 一次确认今天实测的两个样点；两批日期不同，各自生成一条生长监测。
    const confirmed = confirmSession({ operator: '张三' })
    expect(confirmed.ok, confirmed.message).toBe(true)
    expect(confirmed.data?.items.map((item) => item.pointNo).sort()).toEqual(['PT-A01-E', 'PT-A01-W'])
    expect(confirmed.data?.batchDates).toEqual(['2026-06-01', '2026-06-05'])
    expect(confirmed.data?.mergedHeight).toBeNull()

    const growth = listRows('growth')
    const eastGrowth = growth.find((row) => row['样点编号'] === 'PT-A01-E')
    const westGrowth = growth.find((row) => row['样点编号'] === 'PT-A01-W')
    expect(eastGrowth?.['选用记录编号']).toBe('SEL-0001')
    expect(eastGrowth?.['播种日期']).toBe('2026-06-01')
    expect(eastGrowth?.['长势评分']).toBe('良')
    expect(westGrowth?.['选用记录编号']).toBe('SEL-0003')
    expect(westGrowth?.['播种日期']).toBe('2026-06-05')
    expect(westGrowth?.['长势评分']).toBe('良')
    // 两条记录株高分别保留，不存在揉合值
    expect(String(eastGrowth?.['株高厘米'])).toBe('65')
    expect(String(westGrowth?.['株高厘米'])).toBe('30')

    // 6) 模拟重新打开评分：从持久化存储重新装载。
    const reopened = loadWorkflow()
    const eastReopen = reopened.points.find((p) => p.pointNo === 'PT-A01-E')!
    const westReopen = reopened.points.find((p) => p.pointNo === 'PT-A01-W')!
    expect(eastReopen.status).toBe('已确认')
    expect(eastReopen.selectionNo).toBe('SEL-0001')
    expect(eastReopen.sowingDate).toBe('2026-06-01')
    expect(westReopen.status).toBe('已确认')
    expect(westReopen.sowingDate).toBe('2026-06-05')

    const westTrace = getPointTrace('PT-A01-W')
    expect(westTrace.ok).toBe(true)
    expect(westTrace.data?.basis?.sowingDate).toBe('2026-06-05')
    expect(westTrace.data?.basis?.selectionNo).toBe('SEL-0003')
    expect(westTrace.data?.growthRow?.['登记编号']).toBe(westReopen.growthNo)
    // 补传事件留在流转记录里
    expect(westReopen.history.some((e) => e.type === '补传播种资料' && e.text.includes('SOWI-0006'))).toBe(true)

    // 选用记录已落盘 3 条
    expect(listRows(SELECTION_KEY).length).toBe(3)
    expect(listRows(POINT_KEY).length).toBe(3)
    expect(listRows(SESSION_KEY).find((r) => r['办理编号'] === 'SESS-20260805-01')?.status).toBe('已一次确认')
  })

  it('未选用批次的样点不能确认评分，且整次办理不会部分落盘', () => {
    // 新建一个未绑定样点加入当前办理
    const data = loadWorkflow()
    const sessions = listRows(SESSION_KEY)
    const current = sessions.find((r) => r['办理编号'] === 'SESS-20260805-01')!
    current['样点编号'] = JSON.stringify(['PT-A01-E', 'PT-A01-W', 'PT-A01-X'])
    saveRows(SESSION_KEY, sessions)
    saveRows(POINT_KEY, [
      ...listRows(POINT_KEY),
      {
        id: 99, status: '待评估', pending: true, abnormal: false,
        样点编号: 'PT-A01-X', 地块编号: 'PLOT-A01', 地块名称: '东畈稻田', 方位: '南点',
        批次键: '', 批次类型: '', 播种日期: '', 选用记录编号: '', 办理编号: 'SESS-20260805-01',
        株高厘米: '20', 叶片数量: '3', 果穗状态: '苗期', 作物阶段: '苗期', 测量日期: '2026-08-05',
        长势评分: '', 评分依据: '', 依据资料: '[]', 评估人: '张三', 承接评估人: '', 交办办理编号: '',
        暂缓原因: '', 生长记录编号: '', 生长记录id: '', 流转记录: '[]', 备注说明: '',
      },
    ])

    const result = confirmSession({ operator: '张三' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('PT-A01-X')
    // 东点种子状态为评估中且有依据——本测试里它尚未经本用例确认；确认应被阻断，不新增 growth
    const growthCount = listRows('growth').length
    expect(growthCount).toBe(5)
  })

  it('同名地块串批被服务层拒绝', () => {
    const result = chooseBatchForPoint({ pointNo: 'PT-A01-W', batchKey: 'PLOT-A03@2026-06-02' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('PLOT-A03')
    expect(result.message).toContain('PLOT-A01')
    // 西点仍未绑定
    const point = loadWorkflow().points.find((p) => p.pointNo === 'PT-A01-W')!
    expect(point.selectionNo).toBe('')
  })
})

describe('暂缓样点的承接与回看', () => {
  it('北沿点回看可知由李四继续评估及交办办理 SESS-20260804-H01', () => {
    const trace = getPointTrace('PT-A01-N')
    expect(trace.ok).toBe(true)
    expect(trace.data?.point.status).toBe('暂缓')
    expect(trace.data?.point.assignee).toBe('李四')
    expect(trace.data?.handoffSession?.sessionNo).toBe('SESS-20260804-H01')
    expect(trace.data?.handoffSession?.operator).toBe('李四')

    const summaries = listTraceSummaries()
    const north = summaries.find((s) => s.pointNo === 'PT-A01-N')!
    expect(north.status).toBe('暂缓')
    expect(north.assignee).toBe('李四')
    expect(north.handoffSessionNo).toBe('SESS-20260804-H01')
  })

  it('可以把当前样点暂缓交办给王五，生成新的交办办理并落盘', () => {
    const result = deferPoint({ pointNo: 'PT-A01-W', reason: '西点复测受阵雨影响', assignee: '王五', operator: '张三' })
    expect(result.ok, result.message).toBe(true)
    expect(result.data?.point.status).toBe('暂缓')
    expect(result.data?.point.assignee).toBe('王五')
    expect(result.data?.session.kind).toBe('暂缓交办')
    expect(listRows(SESSION_KEY).some((r) => r['办理编号'] === result.data?.session.sessionNo)).toBe(true)

    const taken = takeOverPoint({ pointNo: 'PT-A01-W', operator: '王五' })
    expect(taken.ok).toBe(true)
    expect(taken.data?.status).toBe('评估中')
    expect(taken.data?.assessor).toBe('王五')
    expect(taken.data?.history.some((e) => e.type === '承接继续评估')).toBe(true)
  })

  it('暂缓必须填写原因与承接人', () => {
    expect(deferPoint({ pointNo: 'PT-A01-W', reason: '', assignee: '李四' }).ok).toBe(false)
    expect(deferPoint({ pointNo: 'PT-A01-W', reason: '原因', assignee: '' }).ok).toBe(false)
  })

  it('单个样点确认会写入一条关联选用日期的生长监测', () => {
    const choose = chooseBatchForPoint({ pointNo: 'PT-A01-W', batchKey: 'PLOT-A01@2026-06-05' })
    expect(choose.ok).toBe(true)
    const score = savePointScore({ pointNo: 'PT-A01-W', heightCm: 30, leafCount: 5, stage: '分蘖期' })
    expect(score.ok).toBe(true)
    const confirmed = confirmPoint({ pointNo: 'PT-A01-W', operator: '张三' })
    expect(confirmed.ok, confirmed.message).toBe(true)
    const growth = listRows('growth').find((row) => row['样点编号'] === 'PT-A01-W')
    expect(growth?.['播种日期']).toBe('2026-06-05')
    expect(growth?.status).toBe('已确认')
  })
})
