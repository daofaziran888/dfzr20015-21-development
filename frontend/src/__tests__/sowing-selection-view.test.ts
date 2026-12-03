/**
 * 播种选用与长势评估页面的组件级场景测试：
 * 挂载真实 Vue 视图，按题述手机办理路径操作，并在「重新打开」（重新挂载）后断言
 * 东点仍引用 2026-06-01、西点依据为 2026-06-05、北沿暂缓点交办给李四。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import SowingSelectionView from '@/views/SowingSelectionView.vue'
import { resetRows } from '@/data/local-store'
import { resetWorkflowData } from '@/api/selection-service'

function byTestId(wrapper: ReturnType<typeof mount>, testid: string) {
  return wrapper.find(`[data-testid="${testid}"]`)
}

beforeEach(() => {
  localStorage.clear()
  resetWorkflowData()
  resetRows('growth')
})

describe('SowingSelectionView 手机办理场景', () => {
  it('筛选两批 → 东点保持6/1 → 西点选6/5补证评分 → 一次确认 → 重开可追溯', async () => {
    const wrapper = mount(SowingSelectionView)
    await flushPromises()
    await nextTick()

    // 初始默认筛选 PLOT-A01，批次区恰好展示 6/1 与 6/5 两批。
    const batchCards = wrapper.findAll('[data-testid^="batch-card-PLOT-A01-"]')
    expect(batchCards.length).toBe(2)
    expect(byTestId(wrapper, 'batch-amount-PLOT-A01-2026-06-05').text()).toBe('待查')
    expect(byTestId(wrapper, 'batch-amount-PLOT-A01-2026-06-01').text()).toBe('3.2公斤/亩')

    // 东点种子状态：仍引用 6 月 1 日首播，评分良。
    expect(byTestId(wrapper, 'point-bound-date-PT-A01-E').text()).toContain('2026-06-01')
    expect(byTestId(wrapper, 'point-selection-PT-A01-E').text()).toBe('SEL-0001')
    expect(byTestId(wrapper, 'score-preview-PT-A01-E').text()).toContain('良')

    // 同名地块检索会同时出现 PLOT-A01 与 PLOT-A03 的批次（先清掉编号筛选）。
    await byTestId(wrapper, 'filter-plot').setValue('')
    await byTestId(wrapper, 'filter-plot-name').setValue('东畈稻田')
    await nextTick()
    const sameNameCards = wrapper.findAll('[data-testid^="batch-card-"]')
    expect(sameNameCards.length).toBe(3)
    await byTestId(wrapper, 'filter-plot-name').setValue('')
    await byTestId(wrapper, 'filter-plot').setValue('PLOT-A01')
    await nextTick()

    // 默认绑定目标是未选用批次的西点；点击 6/5 批次的「选用本批」。
    expect((byTestId(wrapper, 'target-point-PT-A01-W').element as HTMLInputElement).checked).toBe(true)
    await byTestId(wrapper, 'select-batch-PLOT-A01-2026-06-05').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, 'point-bound-date-PT-A01-W').text()).toContain('2026-06-05')
    expect(byTestId(wrapper, 'point-selection-PT-A01-W').text()).toBe('SEL-0003')
    expect(byTestId(wrapper, 'ss-message').text()).toContain('SEL-0003')

    // 保存西点评分依据（预填 30cm / 5叶 / 分蘖期 → 良）。
    await byTestId(wrapper, 'score-point-PT-A01-W').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, 'score-preview-PT-A01-W').text()).toContain('良')
    expect(byTestId(wrapper, 'ss-message').text()).toContain('2026-06-05')

    // 从本机田间播种记录补传西点确属补种的资料。
    await byTestId(wrapper, 'pull-evidence-PT-A01-W').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, 'evidence-list-PT-A01-W').text()).toContain('SOWI-0006')
    expect(byTestId(wrapper, 'ss-message').text()).toContain('补传')

    // 一次确认两个样点。
    await byTestId(wrapper, 'confirm-session').trigger('click')
    await nextTick()
    const report = byTestId(wrapper, 'confirm-report')
    expect(report.exists()).toBe(true)
    expect(byTestId(wrapper, 'confirm-item-PT-A01-E').text()).toContain('2026-06-01')
    expect(byTestId(wrapper, 'confirm-item-PT-A01-W').text()).toContain('2026-06-05')
    expect(byTestId(wrapper, 'confirm-item-PT-A01-E').text()).toContain('GROW-0006')
    expect(byTestId(wrapper, 'confirm-item-PT-A01-W').text()).toContain('GROW-0007')

    // 打开西点追溯弹窗，评分依据日期为 6/5。
    await byTestId(wrapper, 'trace-view-PT-A01-W').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, 'trace-modal').exists()).toBe(true)
    expect(byTestId(wrapper, 'trace-basis-date').text()).toContain('2026-06-05')
    expect(byTestId(wrapper, 'trace-events').text()).toContain('补传播种资料')
    await byTestId(wrapper, 'close-trace').trigger('click')
    await nextTick()

    // 北沿暂缓点在回看表中：可知由李四继续、交给 SESS-20260804-H01。
    expect(byTestId(wrapper, 'trace-row-PT-A01-N').text()).toContain('李四')
    await byTestId(wrapper, 'trace-handoff-PT-A01-N').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, 'trace-handoff-no').text()).toBe('SESS-20260804-H01')
    expect(byTestId(wrapper, 'trace-handoff-detail').text()).toContain('李四')
    await byTestId(wrapper, 'close-trace').trigger('click')
    await nextTick()

    // 模拟重新打开评分页面：重新挂载视图，数据从持久化层恢复。
    wrapper.unmount()
    const reopened = mount(SowingSelectionView)
    await flushPromises()
    await nextTick()
    expect(byTestId(reopened, 'point-bound-date-PT-A01-E').text()).toContain('2026-06-01')
    expect(byTestId(reopened, `point-PT-A01-E`).attributes('data-status')).toBe('已确认')
    expect(byTestId(reopened, 'point-bound-date-PT-A01-W').text()).toContain('2026-06-05')
    expect(byTestId(reopened, `point-PT-A01-W`).attributes('data-status')).toBe('已确认')

    await byTestId(reopened, 'trace-view-PT-A01-W').trigger('click')
    await nextTick()
    expect(byTestId(reopened, 'trace-basis-date').text()).toContain('2026-06-05')
    reopened.unmount()
  })

  it('存在未评分样点时一次确认被阻断并提示样点编号', async () => {
    const wrapper = mount(SowingSelectionView)
    await flushPromises()
    await nextTick()

    // 西点初始未选用批次，直接确认应失败。
    await byTestId(wrapper, 'confirm-session').trigger('click')
    await nextTick()
    const message = byTestId(wrapper, 'ss-message').text()
    expect(message).toContain('PT-A01-W')
    expect(byTestId(wrapper, 'ss-message').classes()).toContain('is-error')
    wrapper.unmount()
  })

  it('可在页面上把样点暂缓交办给王五并展示承接人', async () => {
    const wrapper = mount(SowingSelectionView)
    await flushPromises()
    await nextTick()

    await byTestId(wrapper, 'defer-reason-PT-A01-W').setValue('阵雨后复测')
    await byTestId(wrapper, 'defer-assignee-PT-A01-W').setValue('王五')
    await byTestId(wrapper, 'defer-point-PT-A01-W').trigger('click')
    await nextTick()
    expect(byTestId(wrapper, `point-PT-A01-W`).attributes('data-status')).toBe('暂缓')
    expect(byTestId(wrapper, 'defer-assignee-name-PT-A01-W').text()).toBe('王五')
    expect(byTestId(wrapper, 'ss-message').text()).toContain('王五')
    wrapper.unmount()
  })
})
