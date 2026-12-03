<template>
  <section class="ss-page" data-testid="ss-page">
    <header class="page-head">
      <div>
        <h2>播种选用与长势评估</h2>
        <p class="page-desc">
          按「地块编号 + 实际播种茬口日期」筛选同一地块的首播与补种批次，显式选用后形成播种选用记录；
          生长监测关联选用记录再评分，一条评分只引用一个播种日期，同一次手机办理的不同样点分别计分。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" data-testid="ss-reset-scenario" type="button" @click="resetScenario">
          重置示例场景
        </button>
      </div>
    </header>

    <!-- 本次手机办理 -->
    <div class="ss-session-bar" data-testid="session-card">
      <div class="ss-session-main">
        <span class="ss-field-label">当前手机办理</span>
        <strong data-testid="current-session-no">{{ currentSessionNo || '未开启' }}</strong>
        <span class="ss-status-pill" :data-status="currentSession?.status ?? ''">{{ currentSession?.status ?? '—' }}</span>
      </div>
      <label class="ss-inline-field">
        <span>本机标识</span>
        <input v-model="deviceId" data-testid="device-id" readonly aria-label="本机标识" />
      </label>
      <label class="ss-inline-field">
        <span>长势评估人</span>
        <input v-model="operator" data-testid="operator-name" aria-label="长势评估人" @change="persistOperator" />
      </label>
    </div>

    <!-- ① 筛选播种批次 -->
    <section class="ss-card" aria-labelledby="ss-filter-title">
      <h3 id="ss-filter-title">① 筛选同一块田的 6 月 1 日 / 6 月 5 日两批</h3>
      <form class="filter-bar ss-filter-bar" @submit.prevent="applyFilter">
        <label class="filter-item">
          <span>地块编号（同名田块以此区分）</span>
          <select v-model="filterPlotId" data-testid="filter-plot">
            <option value="">全部地块</option>
            <option v-for="plot in plots" :key="String(plot.id)" :value="String(plot['地块编号'] ?? '')">
              {{ plot['地块编号'] }} · {{ plot['地块名称'] || '未命名地块' }}
            </option>
          </select>
        </label>
        <label class="filter-item">
          <span>地块名称（模糊检索）</span>
          <input v-model="filterPlotName" data-testid="filter-plot-name" placeholder="例如：东畈稻田" />
        </label>
        <label class="filter-item">
          <span>实际播种日期</span>
          <input v-model="filterDate" type="date" data-testid="filter-sowing-date" />
        </label>
        <label class="filter-item">
          <span>茬口类型</span>
          <select v-model="filterKind" data-testid="filter-batch-kind">
            <option value="">全部茬口</option>
            <option value="首播">首播</option>
            <option value="补种">补种</option>
          </select>
        </label>
        <button class="btn primary" data-testid="query" type="submit">筛选批次</button>
        <button class="btn ghost" data-testid="reset-filter" type="button" @click="resetFilter">重置条件</button>
        <button class="btn" data-testid="scenario-a01" type="button" @click="loadA01Scenario">示例：PLOT-A01 两批</button>
      </form>
      <p class="ss-hint" data-testid="filter-hint">
        身份以地块编号为准：PLOT-A01 与 PLOT-A03 都叫「东畈稻田」，名称相同也不会串到一起；播种量为空一律显示「待查」，实测株高不会自动选定批次。
      </p>

      <div class="ss-batch-grid">
        <article
          v-for="batch in filteredBatches"
          :key="batch.batchKey"
          class="ss-batch-card"
          :data-batch-key="batch.batchKey"
          :data-testid="`batch-card-${batch.plotId}-${batch.sowingDate}`"
        >
          <header class="ss-batch-head">
            <span class="ss-kind-badge" :class="batch.batchKind === '补种' ? 'is-reseed' : 'is-first'">
              {{ batch.batchKind }}
            </span>
            <strong>{{ batch.plotId }} · {{ batch.plotName }}</strong>
          </header>
          <dl class="ss-kv">
            <dt>实际播种日期</dt>
            <dd :data-testid="`batch-date-${batch.plotId}-${batch.sowingDate}`">{{ batch.sowingDate }}</dd>
            <dt>播种记录</dt>
            <dd>{{ batch.sowingRecordNo || '—' }}</dd>
            <dt>品种 / 方式 / 密度</dt>
            <dd>{{ [batch.seedVariety, batch.sowingMethod, batch.density].filter(Boolean).join(' / ') || '—' }}</dd>
            <dt>播种量</dt>
            <dd>
              <span
                class="ss-amount"
                :class="{ 'is-pending': batch.amountUnknown }"
                :data-testid="`batch-amount-${batch.plotId}-${batch.sowingDate}`"
              >{{ batch.amountDisplay }}</span>
            </dd>
            <dt>档案状态</dt>
            <dd>{{ batch.status }}</dd>
            <dt>依据资料</dt>
            <dd>{{ batch.evidence.length ? batch.evidence.join('、') : '暂无' }}</dd>
          </dl>
          <p v-for="warning in warningsFor(batch)" :key="warning" class="ss-warning" data-testid="batch-warning">
            ⚠ {{ warning }}
          </p>
          <button
            class="btn primary ss-select-batch"
            type="button"
            :data-testid="`select-batch-${batch.plotId}-${batch.sowingDate}`"
            @click="chooseBatch(batch)"
          >
            选用本批 → 绑定{{ targetPointLabel }}
          </button>
        </article>
        <p v-if="!filteredBatches.length" class="empty-state" data-testid="batch-empty">
          没有符合条件的播种批次，请调整地块编号、日期或茬口条件。
        </p>
      </div>
    </section>

    <!-- ② 本次办理样点 -->
    <section class="ss-card" aria-labelledby="ss-points-title">
      <h3 id="ss-points-title">② 今天实测的样点：先评东点（6/1），西点补证后按 6/5 评，一次确认两点</h3>
      <div class="ss-point-grid">
        <article
          v-for="point in sessionPoints"
          :key="point.pointNo"
          class="ss-point-card"
          :data-testid="`point-${point.pointNo}`"
          :data-status="point.status"
        >
          <header class="ss-point-head">
            <div>
              <strong>{{ point.pointNo }} · {{ point.locationLabel }}</strong>
              <span class="ss-status-pill" :data-status="point.status">{{ point.status }}</span>
            </div>
            <label class="ss-target-radio">
              <input
                v-model="targetPointNo"
                type="radio"
                name="target-point"
                :value="point.pointNo"
                :data-testid="`target-point-${point.pointNo}`"
              />
              筛选批次绑定此点
            </label>
          </header>

          <div class="ss-binding" :class="{ 'is-bound': !!point.selectionNo }" :data-testid="`binding-${point.pointNo}`">
            <template v-if="point.selectionNo">
              已关联播种选用记录
              <strong :data-testid="`point-selection-${point.pointNo}`">{{ point.selectionNo }}</strong>
              ｜引用播种日期
              <strong class="ss-bound-date" :data-testid="`point-bound-date-${point.pointNo}`">{{ point.sowingDate }}</strong>
              （{{ point.batchKind }} · {{ point.batchKey }}）
            </template>
            <template v-else>
              <span class="ss-unbound" data-testid="point-unbound">
                尚未选用批次：请在上方筛选本块田的批次后点「选用本批」；测量数据不会自动选定 6 月 5 日。
              </span>
            </template>
          </div>

          <div class="ss-measure-grid">
            <label>
              <span>株高厘米</span>
              <input v-model="measurements[point.pointNo].height" type="number" min="0" step="0.1"
                :data-testid="`height-${point.pointNo}`" />
            </label>
            <label>
              <span>叶片数量</span>
              <input v-model="measurements[point.pointNo].leaves" type="number" min="0" step="1"
                :data-testid="`leaves-${point.pointNo}`" />
            </label>
            <label>
              <span>生育阶段（评分标准）</span>
              <select v-model="measurements[point.pointNo].stage" :data-testid="`stage-${point.pointNo}`">
                <option v-for="stage in GROWTH_STAGES" :key="stage" :value="stage">{{ stage }}</option>
              </select>
            </label>
            <label>
              <span>果穗状态</span>
              <input v-model="measurements[point.pointNo].fruit" :data-testid="`fruit-${point.pointNo}`" />
            </label>
            <label>
              <span>测量日期</span>
              <input v-model="measurements[point.pointNo].measuredAt" type="date"
                :data-testid="`measuredAt-${point.pointNo}`" />
            </label>
          </div>

          <div class="ss-score-line" :data-testid="`score-preview-${point.pointNo}`">
            评分依据结果：
            <strong class="ss-score" :class="scoreTone(point.score)">{{ point.score || '未评分' }}</strong>
            <span v-if="point.scoreMessage" class="ss-score-msg">{{ point.scoreMessage }}</span>
          </div>

          <div class="ss-point-actions">
            <button class="btn primary" type="button" :data-testid="`score-point-${point.pointNo}`" @click="scorePoint(point)">
              保存评分依据
            </button>
            <button class="btn" type="button" :data-testid="`pull-evidence-${point.pointNo}`" @click="pullEvidence(point)">
              从本机播种记录补传资料
            </button>
            <label class="btn ss-file-btn" :data-testid="`file-label-${point.pointNo}`">
              上传资料文件
              <input type="file" hidden :data-testid="`evidence-file-${point.pointNo}`" @change="onFileChange($event, point)" />
            </label>
            <button class="btn ghost" type="button" :data-testid="`view-basis-${point.pointNo}`" @click="openTrace(point.pointNo)">
              查看评分依据
            </button>
          </div>

          <div v-if="point.evidence.length" class="ss-evidence" :data-testid="`evidence-list-${point.pointNo}`">
            <span class="ss-field-label">依据资料：</span>
            <span v-for="(item, index) in point.evidence" :key="index" class="ss-evidence-chip">{{ item }}</span>
          </div>

          <details class="ss-defer" :open="point.status === '暂缓'">
            <summary>暂缓该样点 / 交办给其他评估人继续</summary>
            <div class="ss-defer-form">
              <input v-model="deferReason[point.pointNo]" :data-testid="`defer-reason-${point.pointNo}`"
                placeholder="暂缓原因，例如：西半区积水，待排水后复测" />
              <select v-model="deferAssignee[point.pointNo]" :data-testid="`defer-assignee-${point.pointNo}`">
                <option value="">选择继续评估人</option>
                <option v-for="name in ASSIGNEES" :key="name" :value="name">{{ name }}</option>
              </select>
              <button class="btn ss-btn-warn" type="button" :data-testid="`defer-point-${point.pointNo}`" @click="deferPoint(point)">
                确认暂缓并交办
              </button>
              <button v-if="point.status === '暂缓'" class="btn" type="button" :data-testid="`takeover-${point.pointNo}`" @click="takeOver(point)">
                我来承接评估
              </button>
            </div>
            <p v-if="point.status === '暂缓'" class="ss-defer-info" :data-testid="`defer-info-${point.pointNo}`">
              暂缓样点由 <strong :data-testid="`defer-assignee-name-${point.pointNo}`">{{ point.assignee || '—' }}</strong> 继续评估；
              交办办理
              <button class="link" type="button" :data-testid="`view-handoff-${point.pointNo}`" @click="openTrace(point.pointNo)">
                {{ point.handoffSessionNo || '—' }}
              </button>
            </p>
          </details>
        </article>
      </div>

      <div v-if="confirmReport" class="ss-confirm-report" data-testid="confirm-report">
        <h4>本次办理已一次确认（{{ confirmReport.sessionNo }}）</h4>
        <ul>
          <li v-for="item in confirmReport.items" :key="item.pointNo" :data-testid="`confirm-item-${item.pointNo}`">
            {{ item.pointNo }}（{{ item.locationLabel }}）：引用 {{ item.sowingDate }} {{ item.batchKind }}
            ｜株高 {{ item.heightCm }}cm / {{ item.leafCount }}叶（{{ item.stage }}）｜评分
            <strong>{{ item.score }}</strong>｜生长记录 {{ item.growthNo || `#${item.growthRowId}` }}
          </li>
        </ul>
        <p class="ss-hint">涉及播种日期：{{ confirmReport.batchDates.join('、') }}；每个分数仅引用其中一个日期，未做跨批次株高合并。</p>
      </div>

      <div class="ss-session-confirm">
        <button class="btn primary ss-btn-big" type="button" data-testid="confirm-session" @click="confirmAll">
          一次确认本办理全部样点（分批次各自成条）
        </button>
        <p class="ss-hint">若还有样点未选用批次或未评分，会明确指出是哪个样点，不会部分确认、更不会合并株高。</p>
      </div>
    </section>

    <!-- ③ 回看追溯 -->
    <section class="ss-card" aria-labelledby="ss-trace-title">
      <h3 id="ss-trace-title">③ 回看：东点仍用 6 月 1 日；西点可查评分依据或交办办理</h3>
      <div class="table-scroll">
        <table class="data-table ss-trace-table">
          <thead>
            <tr>
              <th>样点</th>
              <th>地块编号 / 名称</th>
              <th>批次日期</th>
              <th>选用记录</th>
              <th>评分</th>
              <th>状态 / 评估人</th>
              <th>暂缓承接 / 办理</th>
              <th>生长记录</th>
              <th>追溯</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in traces" :key="row.pointNo" :data-testid="`trace-row-${row.pointNo}`" :data-status="row.status">
              <td>{{ row.pointNo }} · {{ row.locationLabel }}</td>
              <td>{{ row.plotId }}<br /><small>{{ row.plotName }}</small></td>
              <td>{{ row.sowingDate || '未选用' }}<br /><small>{{ row.batchKind || '—' }}</small></td>
              <td>{{ row.selectionNo || '—' }}</td>
              <td>{{ row.score || '—' }}</td>
              <td>{{ row.status }}<br /><small>评估人：{{ row.assessor || '—' }}</small></td>
              <td>
                <template v-if="row.status === '暂缓'">
                  承接：{{ row.assignee || '—' }}<br />
                  <button class="link" type="button" :data-testid="`trace-handoff-${row.pointNo}`" @click="openTrace(row.pointNo)">
                    {{ row.handoffSessionNo || '查看交办' }}
                  </button>
                </template>
                <template v-else>—</template>
              </td>
              <td>{{ row.growthNo || '—' }}</td>
              <td>
                <button class="link" type="button" :data-testid="`trace-view-${row.pointNo}`" @click="openTrace(row.pointNo)">
                  查看依据
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <output
      class="ss-toast"
      data-testid="ss-message"
      aria-live="polite"
      :class="{ 'is-error': noticeError }"
    >{{ noticeText }}</output>

    <!-- 追溯弹窗 -->
    <div v-if="traceModal" class="modal-backdrop" data-testid="trace-modal" @click.self="closeTrace">
      <div class="modal ss-trace-modal" role="dialog" aria-modal="true" aria-label="样点评分追溯">
        <h3>{{ traceModal.point.pointNo }} · {{ traceModal.point.locationLabel }} 追溯</h3>

        <div v-if="traceModal.basis" class="ss-trace-block" data-testid="trace-basis">
          <h4>评分依据（只引用一个播种日期）</h4>
          <dl class="ss-kv">
            <dt>播种选用记录</dt>
            <dd>{{ traceModal.basis.selectionNo }}</dd>
            <dt>地块</dt>
            <dd>{{ traceModal.basis.plotId }} · {{ traceModal.basis.plotName }}</dd>
            <dt>引用播种日期</dt>
            <dd data-testid="trace-basis-date">
              {{ traceModal.basis.sowingDate }}（{{ traceModal.basis.batchKind }}，播种档案 {{ traceModal.basis.sowingRecordNo || '—' }}）
            </dd>
            <dt>评分标准</dt>
            <dd>{{ traceModal.basis.standardVersion }} · {{ traceModal.basis.stage }}</dd>
            <dt>本次实测</dt>
            <dd>株高 {{ traceModal.basis.heightCm }}cm · 叶片 {{ traceModal.basis.leafCount }} · 果穗 {{ traceModal.basis.fruitStatus }}</dd>
            <dt>评分</dt>
            <dd><strong class="ss-score">{{ traceModal.basis.score }}</strong>（{{ traceModal.basis.message }}）</dd>
          </dl>
        </div>
        <p v-else class="ss-trace-block" data-testid="trace-no-basis">该样点尚未生成评分依据（可能仍在待评估或已暂缓交办）。</p>

        <div v-if="traceModal.handoffSession" class="ss-trace-block" data-testid="trace-handoff-detail">
          <h4>交给哪次办理</h4>
          <p>办理编号：<strong data-testid="trace-handoff-no">{{ traceModal.handoffSession.sessionNo }}</strong>（{{ traceModal.handoffSession.kind }}）</p>
          <p>办理/承接人：{{ traceModal.handoffSession.operator }} ｜ 手机标识：{{ traceModal.handoffSession.deviceId || '—' }} ｜ 开始：{{ traceModal.handoffSession.startedAt }}</p>
          <p>交办说明：{{ traceModal.handoffSession.note || '—' }}</p>
        </div>

        <div v-if="traceModal.growthRow" class="ss-trace-block" data-testid="trace-growth">
          <h4>生长监测记录</h4>
          <p>
            {{ traceModal.growthRow['登记编号'] }} ｜ 状态：{{ traceModal.growthRow.status }}
            ｜长势评分：{{ traceModal.growthRow['长势评分'] || '—' }}
            ｜关联播种日期：{{ traceModal.growthRow['播种日期'] || '—' }}
          </p>
        </div>

        <div class="ss-trace-block">
          <h4>流转记录（选用 / 评分 / 补证 / 暂缓交办）</h4>
          <ul class="ss-event-list" data-testid="trace-events">
            <li v-for="(event, index) in traceModal.point.history" :key="index">
              <small>{{ event.at }} · {{ event.by }} · {{ event.type }}<template v-if="event.sessionNo"> · {{ event.sessionNo }}</template></small>
              <span>{{ event.text }}</span>
            </li>
            <li v-if="!traceModal.point.history.length">暂无流转记录</li>
          </ul>
        </div>

        <div class="page-actions">
          <button class="btn primary" type="button" data-testid="close-trace" @click="closeTrace">关闭</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { GROWTH_STAGES } from '@/services/business-rules'
import {
  chooseBatchForPoint,
  confirmSession,
  deferPoint as deferPointService,
  getDeviceId,
  getOperator,
  getPointTrace,
  listTraceSummaries,
  loadWorkflow,
  pullSowingEvidence,
  resetWorkflowData,
  savePointScore,
  setOperator,
  takeOverPoint,
  attachEvidenceFile,
} from '@/api/selection-service'
import type { WorkflowData } from '@/api/selection-service'
import { batchSelectionWarnings, filterBatches } from '@/domain/sowing_selection'
import type { AssessmentPoint, PointTrace, SessionScoreReport, SowingBatch, TraceSummary } from '@/domain/sowing_selection'

const ASSIGNEES = ['张三', '李四', '王五', '赵六']

const workflow = ref<WorkflowData | null>(null)
const traces = ref<TraceSummary[]>([])
const confirmReport = ref<SessionScoreReport | null>(null)
const traceModal = ref<PointTrace | null>(null)

const deviceId = ref(getDeviceId())
const operator = ref(getOperator())
const currentSessionNo = ref('')
const targetPointNo = ref('')

const filterPlotId = ref('PLOT-A01')
const filterPlotName = ref('')
const filterDate = ref('')
const filterKind = ref('')

const noticeText = ref('')
const noticeError = ref(false)

type MeasureForm = { height: string; leaves: string; stage: string; fruit: string; measuredAt: string }
const measurements = reactive<Record<string, MeasureForm>>({})
const deferReason = reactive<Record<string, string>>({})
const deferAssignee = reactive<Record<string, string>>({})

const plots = computed(() => workflow.value?.plots ?? [])
const allBatches = computed<SowingBatch[]>(() => workflow.value?.batches ?? [])

const filteredBatches = computed<SowingBatch[]>(() =>
  filterBatches(allBatches.value, {
    plotId: filterPlotId.value,
    plotName: filterPlotName.value,
    sowingDate: filterDate.value,
    batchKind: filterKind.value,
  }),
)

const currentSession = computed(() =>
  workflow.value?.sessions.find((session) => session.sessionNo === currentSessionNo.value) ?? null,
)

const sessionPoints = computed<AssessmentPoint[]>(() => {
  const data = workflow.value
  if (!data) return []
  const session = currentSession.value
  const nos = session ? session.pointNos : data.points.map((point) => point.pointNo)
  return nos
    .map((no) => data.points.find((point) => point.pointNo === no))
    .filter((point): point is AssessmentPoint => Boolean(point))
})

const targetPoint = computed<AssessmentPoint | null>(
  () => sessionPoints.value.find((point) => point.pointNo === targetPointNo.value) ?? sessionPoints.value[0] ?? null,
)
const targetPointLabel = computed(() => (targetPoint.value ? `${targetPoint.value.pointNo}·${targetPoint.value.locationLabel}` : '当前样点'))

function notify(text: string, error = false): void {
  noticeText.value = text
  noticeError.value = error
}

function syncForms(points: AssessmentPoint[]): void {
  const today = new Date().toISOString().slice(0, 10)
  for (const point of points) {
    if (!measurements[point.pointNo]) {
      measurements[point.pointNo] = {
        height: point.heightCm === null ? '' : String(point.heightCm),
        leaves: point.leafCount === null ? '' : String(point.leafCount),
        stage: point.stage || '拔节期',
        fruit: point.fruitStatus || '',
        measuredAt: point.measuredAt || today,
      }
    }
    if (deferReason[point.pointNo] === undefined) deferReason[point.pointNo] = point.deferReason || ''
    if (deferAssignee[point.pointNo] === undefined) deferAssignee[point.pointNo] = point.assignee || ''
  }
}

function reload(): void {
  const data = loadWorkflow()
  workflow.value = data
  if (!currentSessionNo.value) {
    const active =
      data.sessions.find((session) => session.status === '进行中' && session.kind === '评估办理') ??
      data.sessions.find((session) => session.status === '进行中')
    currentSessionNo.value = active?.sessionNo ?? data.sessions[0]?.sessionNo ?? ''
  }
  syncForms(data.points)
  traces.value = listTraceSummaries()
  if (!targetPointNo.value) {
    const session = data.sessions.find((item) => item.sessionNo === currentSessionNo.value)
    const nos = session?.pointNos ?? data.points.map((point) => point.pointNo)
    const points = nos.map((no) => data.points.find((point) => point.pointNo === no)).filter(Boolean) as AssessmentPoint[]
    const unbound = points.find((point) => !point.selectionNo)
    targetPointNo.value = (unbound ?? points[0])?.pointNo ?? ''
  }
}

function persistOperator(): void {
  setOperator(operator.value)
}

function applyFilter(): void {
  notify(`已筛选出 ${filteredBatches.value.length} 个播种批次`)
}

function resetFilter(): void {
  filterPlotId.value = ''
  filterPlotName.value = ''
  filterDate.value = ''
  filterKind.value = ''
  notify('筛选条件已重置')
}

function loadA01Scenario(): void {
  filterPlotId.value = 'PLOT-A01'
  filterPlotName.value = ''
  filterDate.value = ''
  filterKind.value = ''
  notify('已定位 PLOT-A01「东畈稻田」的 2026-06-01 首播与 2026-06-05 补种两批')
}

function warningsFor(batch: SowingBatch): string[] {
  return batchSelectionWarnings(batch, allBatches.value)
}

function scoreTone(score: string): string {
  if (score === '优') return 'tone-excellent'
  if (score === '良') return 'tone-good'
  if (score === '一般') return 'tone-normal'
  if (score === '差') return 'tone-bad'
  return 'tone-none'
}

function chooseBatch(batch: SowingBatch): void {
  const target = targetPoint.value
  if (!target) {
    notify('当前办理没有可绑定的样点', true)
    return
  }
  const result = chooseBatchForPoint({
    pointNo: target.pointNo,
    batchKey: batch.batchKey,
    operator: operator.value,
  })
  if (!result.ok) {
    notify(result.message, true)
    return
  }
  confirmReport.value = null
  reload()
  notify(result.message)
  // 选用后把绑定目标切到下一个未绑定样点，方便连续处理西点。
  const nextUnbound = sessionPoints.value.find((point) => !point.selectionNo)
  if (nextUnbound) targetPointNo.value = nextUnbound.pointNo
}

function scorePoint(point: AssessmentPoint): void {
  const form = measurements[point.pointNo]
  if (!form) return
  const result = savePointScore({
    pointNo: point.pointNo,
    heightCm: form.height,
    leafCount: form.leaves,
    stage: form.stage,
    fruitStatus: form.fruit,
    operator: operator.value,
  })
  if (!result.ok) {
    notify(result.message, true)
    return
  }
  confirmReport.value = null
  reload()
  notify(result.message)
}

function pullEvidence(point: AssessmentPoint): void {
  const result = pullSowingEvidence({ pointNo: point.pointNo, operator: operator.value })
  if (!result.ok) {
    notify(result.message, true)
    return
  }
  reload()
  notify(result.message)
}

function onFileChange(event: Event, point: AssessmentPoint): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const result = attachEvidenceFile({ pointNo: point.pointNo, fileName: file.name, operator: operator.value })
  if (!result.ok) {
    notify(result.message, true)
  } else {
    reload()
    notify(`资料 ${file.name} 已补传到 ${point.pointNo}`)
  }
  input.value = ''
}

function deferPoint(point: AssessmentPoint): void {
  const result = deferPointService({
    pointNo: point.pointNo,
    reason: deferReason[point.pointNo] ?? '',
    assignee: deferAssignee[point.pointNo] ?? '',
    operator: operator.value,
  })
  if (!result.ok) {
    notify(result.message, true)
    return
  }
  reload()
  notify(result.message)
}

function takeOver(point: AssessmentPoint): void {
  const result = takeOverPoint({ pointNo: point.pointNo, operator: operator.value })
  if (!result.ok) {
    notify(result.message, true)
    return
  }
  reload()
  notify(result.message)
}

function confirmAll(): void {
  const result = confirmSession({ sessionNo: currentSessionNo.value || undefined, operator: operator.value })
  if (!result.ok || !result.data) {
    notify(result.message, true)
    return
  }
  confirmReport.value = result.data
  reload()
  notify(result.message)
}

function openTrace(pointNo: string): void {
  const result = getPointTrace(pointNo)
  if (!result.ok || !result.data) {
    notify(result.message, true)
    return
  }
  traceModal.value = result.data
}

function closeTrace(): void {
  traceModal.value = null
}

function resetScenario(): void {
  resetWorkflowData()
  confirmReport.value = null
  traceModal.value = null
  targetPointNo.value = ''
  currentSessionNo.value = ''
  filterPlotId.value = 'PLOT-A01'
  filterPlotName.value = ''
  filterDate.value = ''
  filterKind.value = ''
  Object.keys(measurements).forEach((key) => delete measurements[key])
  Object.keys(deferReason).forEach((key) => delete deferReason[key])
  Object.keys(deferAssignee).forEach((key) => delete deferAssignee[key])
  reload()
  notify('示例场景已重置：PLOT-A01 东点 6 月 1 日评估中、西点待选用 6 月 5 日补种批、北沿点暂缓交办李四')
}

//  setup 阶段先装载一次，保证首屏渲染前每个样点的表单对象已存在（v-model 可写）。
reload()
onMounted(reload)
</script>

<style scoped>
.ss-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ss-card {
  background: #fff;
  border: 1px solid var(--border, #cfdbd5);
  border-radius: 12px;
  padding: 18px;
}
.ss-card h3 {
  margin: 0 0 12px;
  font-size: 17px;
  color: #173c32;
}
.ss-hint {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: var(--muted, #50665e);
  line-height: 1.6;
}
.ss-session-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 20px;
  align-items: center;
  background: #173c32;
  color: #e7f0ea;
  border-radius: 12px;
  padding: 14px 18px;
}
.ss-session-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ss-field-label {
  font-size: 12px;
  color: #9fc3b2;
}
.ss-session-bar strong {
  font-family: 'IBM Plex Mono', monospace;
  font-size: 15px;
}
.ss-inline-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.ss-inline-field input {
  width: 150px;
  border-radius: 6px;
  border: 1px solid #476b5c;
  background: #0f2e25;
  color: #e7f0ea;
  padding: 7px 9px;
  font: inherit;
}
.ss-status-pill {
  display: inline-block;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  background: #dce9cc;
  color: #163e32;
  white-space: nowrap;
}
.ss-status-pill[data-status='暂缓'] {
  background: #f6e2c3;
  color: #8a5310;
}
.ss-status-pill[data-status='已确认'] {
  background: #cfe8d8;
  color: #14532d;
}
.ss-status-pill[data-status='待评估'] {
  background: #e3e8ef;
  color: #334155;
}
.ss-filter-bar {
  margin: 0 0 10px;
  background: transparent;
  border: 0;
  padding: 0;
}
.ss-batch-grid,
.ss-point-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
  margin-top: 12px;
}
.ss-batch-card,
.ss-point-card {
  border: 1px solid var(--border, #cfdbd5);
  border-radius: 10px;
  padding: 14px;
  background: #fbfdfb;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ss-batch-card {
  border-top: 4px solid #708c70;
}
.ss-batch-card:has(.is-reseed) {
  border-top-color: #b07a2c;
}
.ss-batch-head,
.ss-point-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}
.ss-batch-head strong {
  font-size: 14.5px;
  color: #192e27;
}
.ss-kind-badge {
  flex: none;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 700;
}
.ss-kind-badge.is-first {
  background: #dce9cc;
  color: #163e32;
}
.ss-kind-badge.is-reseed {
  background: #f6e2c3;
  color: #8a5310;
}
.ss-kv {
  display: grid;
  grid-template-columns: 7.5em 1fr;
  gap: 4px 10px;
  margin: 0;
  font-size: 13px;
}
.ss-kv dt {
  color: var(--muted, #50665e);
}
.ss-kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.ss-amount.is-pending {
  color: #b42318;
  font-weight: 700;
}
.ss-warning {
  margin: 0;
  font-size: 12px;
  color: #8a5310;
  background: #fdf6ea;
  border: 1px solid #ecd9b8;
  border-radius: 6px;
  padding: 6px 8px;
  line-height: 1.5;
}
.ss-select-batch {
  margin-top: auto;
}
.ss-point-card[data-status='暂缓'] {
  border-color: #e0b978;
  background: #fffdf7;
}
.ss-point-card[data-status='已确认'] {
  border-color: #9cc7ac;
  background: #f7fcf8;
}
.ss-target-radio {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--muted, #50665e);
  white-space: nowrap;
  font-weight: 400;
}
.ss-target-radio input {
  width: auto;
}
.ss-binding {
  font-size: 13px;
  border-radius: 8px;
  padding: 8px 10px;
  background: #f1f4f2;
  line-height: 1.6;
}
.ss-binding.is-bound {
  background: #e7f2ea;
  color: #14532d;
}
.ss-bound-date {
  font-family: 'IBM Plex Mono', monospace;
}
.ss-unbound {
  color: #9a6712;
}
.ss-measure-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 10px;
}
.ss-measure-grid label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
  color: var(--muted, #50665e);
  font-weight: 600;
  margin: 0;
}
.ss-measure-grid input,
.ss-measure-grid select {
  width: 100%;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  padding: 7px 9px;
  font: inherit;
  font-size: 13px;
  background: #fff;
  color: #192e27;
}
.ss-score-line {
  font-size: 13.5px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.ss-score {
  font-size: 18px;
}
.ss-score.tone-excellent { color: #15803d; }
.ss-score.tone-good { color: #1d6fa5; }
.ss-score.tone-normal { color: #b07a2c; }
.ss-score.tone-bad { color: #b42318; }
.ss-score.tone-none { color: #94a3b8; font-size: 14px; }
.ss-score-msg {
  font-size: 12px;
  color: var(--muted, #50665e);
}
.ss-point-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ss-point-actions .btn {
  min-height: 38px;
  padding: 7px 12px;
  font-size: 13px;
}
.ss-file-btn {
  position: relative;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
}
.ss-evidence {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}
.ss-evidence-chip {
  background: #eef2f7;
  border: 1px solid var(--border, #cfdbd5);
  border-radius: 999px;
  padding: 2px 10px;
  color: #344e40;
}
.ss-defer {
  border-top: 1px dashed var(--border, #cfdbd5);
  padding-top: 8px;
  font-size: 13px;
}
.ss-defer summary {
  cursor: pointer;
  color: #8a5310;
  font-weight: 600;
}
.ss-defer-form {
  display: grid;
  grid-template-columns: 1fr 150px auto auto;
  gap: 8px;
  margin-top: 8px;
}
.ss-defer-form input,
.ss-defer-form select {
  border: 1px solid #9eafa4;
  border-radius: 6px;
  padding: 7px 9px;
  font: inherit;
  font-size: 13px;
  min-width: 0;
}
.ss-btn-warn {
  background: #b07a2c;
  border-color: #b07a2c;
  color: #fff;
}
.ss-defer-info {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: #8a5310;
}
.ss-session-confirm {
  margin-top: 14px;
  text-align: center;
}
.ss-btn-big {
  min-height: 52px;
  font-size: 16px;
  padding: 12px 26px;
}
.ss-confirm-report {
  margin-top: 14px;
  border: 1px solid #9cc7ac;
  background: #f4faf6;
  border-radius: 10px;
  padding: 12px 16px;
}
.ss-confirm-report h4 {
  margin: 0 0 8px;
  color: #14532d;
}
.ss-confirm-report ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
}
.ss-toast {
  display: block;
  min-height: 24px;
  font-size: 14px;
  font-weight: 600;
  color: #175849;
  padding: 0 2px;
}
.ss-toast:empty {
  display: none;
}
.ss-toast.is-error {
  color: #b42318;
}
.ss-trace-modal {
  width: min(720px, 100%);
}
.ss-trace-block {
  border-top: 1px solid #e6ede7;
  padding: 10px 0;
}
.ss-trace-block h4 {
  margin: 0 0 8px;
  font-size: 14px;
  color: #173c32;
}
.ss-event-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ss-event-list li {
  border-left: 3px solid #708c70;
  background: #f6f9f7;
  border-radius: 0 6px 6px 0;
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
}
.ss-event-list small {
  color: var(--muted, #50665e);
}
.ss-trace-table small {
  color: var(--muted, #50665e);
}
@media (max-width: 720px) {
  .ss-card {
    padding: 14px;
  }
  .ss-batch-grid,
  .ss-point-grid {
    grid-template-columns: 1fr;
  }
  .ss-defer-form {
    grid-template-columns: 1fr;
  }
  .ss-inline-field {
    width: 100%;
    justify-content: space-between;
  }
  .ss-inline-field input {
    flex: 1;
    width: auto;
  }
  .ss-measure-grid {
    grid-template-columns: 1fr 1fr;
  }
  .ss-btn-big {
    width: 100%;
  }
}
</style>
