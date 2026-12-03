import type { EntryRow } from '@/data/types'
import { evaluateGrowthVigor } from '@/services/business-rules'
import type { GrowthStage } from '@/services/business-rules'

export const MODULE = 'growth'
export const ENTITY = '监测数据'
export const NAME = '生长监测'
export const OPERATION_TERM = "记录生长"
export const FIELDS = ["株高厘米", "叶片数量", "果穗状态", "测量日期", "选用记录编号", "播种日期", "地块编号", "样点编号", "办理编号", "长势评分", "评估人", "登记编号", "负责人", "生效版本", "备注说明"]
export const REQUIRED_FIELDS = ["株高厘米", "叶片数量", "果穗状态"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"记录生长": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  if (!missing.length) {
    const height = parseFloat(values['株高厘米'] ?? '')
    if (isNaN(height) || height < 0) {
      missing.push('株高厘米（需为非负数字）')
    }
    const leaves = parseInt(values['叶片数量'] ?? '', 10)
    if (isNaN(leaves) || leaves < 0) {
      missing.push('叶片数量（需为非负整数）')
    }
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/**
 * 长势评估：根据株高、叶片数和生长阶段
 */
export function assessGrowth(
  values: Record<string, string>,
  stage?: GrowthStage,
) {
  const height = parseFloat(values['株高厘米'] ?? '0')
  const leaves = parseInt(values['叶片数量'] ?? '0', 10)
  return evaluateGrowthVigor(height, leaves, stage ?? '拔节期')
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
