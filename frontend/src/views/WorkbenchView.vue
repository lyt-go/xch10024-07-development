<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button
          v-for="bulkAction in meta.bulkActions ?? []"
          :key="bulkAction"
          class="btn"
          type="button"
          :data-testid="`bulk-${bulkAction}`"
          :disabled="selectedIds.size < 2"
          @click="openMergeConfirm"
        >
          {{ bulkAction }}（已选 {{ selectedIds.size }} 个）
        </button>
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate()">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-if="isSiteModule" class="select-col">选择</th>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-if="isSiteModule" class="select-col">
            <input
              type="checkbox"
              :data-testid="`select-site-${row.id}`"
              :value="Number(row.id)"
              :disabled="row.status === '已合并'"
              v-model="selection"
            />
          </td>
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>
            {{ row.status }}
            <span v-if="row.status === '已合并'" class="merged-tag">已停用</span>
          </td>
          <td class="row-actions">
            <button
              v-if="isSiteModule"
              class="link"
              type="button"
              :data-testid="`detail-${row.id}`"
              @click="openDetail(row)"
            >
              查看点位详情
            </button>
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="tableColumnCount" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <!-- 新增点位合并确认框 -->
    <div v-if="showMerge" class="modal-backdrop" data-testid="merge-modal">
      <form class="modal" @submit.prevent="submitMerge">
        <h3>新增点位合并</h3>
        <p class="modal-tip">仅同区域、同名的观察点位允许合并；合并后旧点位停用并保留全部到访，新点位可追溯最早登记编号。</p>
        <ul class="merge-list">
          <li v-for="row in mergeCandidates" :key="String(row.id)">
            {{ row.点位名称 }} / 区域：{{ row.区域名称 }} / 编号：{{ row.登记编号 }} / 状态：{{ row.status }}
          </li>
        </ul>
        <div class="page-actions">
          <button class="btn" type="button" @click="showMerge = false">取消</button>
          <button class="btn primary" data-testid="submit-merge" type="submit">确认合并</button>
        </div>
      </form>
    </div>

    <!-- 点位详情：合并追溯 + 有效到访 + 撞合并失败的到访申请 -->
    <div v-if="detail" class="modal-backdrop" data-testid="site-detail-modal">
      <div class="modal modal-wide">
        <h3>点位详情 · {{ detail.site.点位名称 }}</h3>

        <dl class="detail-grid">
          <template v-for="field in meta.fields" :key="field">
            <dt>{{ field }}</dt>
            <dd>{{ detail.site[field] ?? '—' }}</dd>
          </template>
          <dt>当前状态</dt>
          <dd>{{ detail.site.status }}</dd>
        </dl>

        <section v-if="detail.merge.record" class="detail-section" data-testid="merge-trace">
          <h4>合并追溯</h4>
          <p v-if="detail.merge.role === 'target'">
            本点位为合并后的新点位，来源编号：
            <strong>{{ detail.merge.record.sourceCodes.join('、') }}</strong>；
            最早登记的点位编号：<strong data-testid="earliest-code">{{ detail.merge.record.earliestCode || '—' }}</strong>；
            合并时间：{{ detail.merge.record.mergedAt }}
          </p>
          <p v-else>
            本点位已并入新点位「{{ detail.merge.targetSite?.点位名称 }}」
            （编号 <strong>{{ detail.merge.targetSite?.登记编号 }}</strong>），合并时间：{{ detail.merge.record.mergedAt }}
          </p>
        </section>

        <section class="detail-section" data-testid="site-visits">
          <h4>关联到访（{{ detail.visits.length }} 条，每条只计一次）</h4>
          <table v-if="detail.visits.length" class="data-table inner-table">
            <thead>
              <tr>
                <th>到访编号</th>
                <th>到访时刻</th>
                <th>观察人员</th>
                <th>关联点位编号</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="visit in detail.visits" :key="String(visit.id)" :data-testid="`detail-visit-${visit.id}`">
                <td>{{ visit.登记编号 }}</td>
                <td>{{ visit.到访时刻 }}</td>
                <td>{{ visit.观察人员 }}</td>
                <td>{{ visit.关联点位编号 ?? '—' }}</td>
                <td>{{ visit.status }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="empty-state">该点位暂无到访记录</p>
        </section>

        <section v-if="detail.failedRequests.length" class="detail-section" data-testid="failed-requests">
          <h4>未办成的到访申请（{{ detail.failedRequests.length }} 条）</h4>
          <article v-for="request in detail.failedRequests" :key="request.id" class="failed-card">
            <p class="failed-reason">失败原因：{{ request.reason }}</p>
            <p class="failed-meta">
              申请时间：{{ request.createdAt }}；
              补办点位：{{ request.targetSiteCode || '—' }}
            </p>
            <p class="failed-meta">
              原申请内容：到访时刻「{{ request.values.到访时刻 || '—' }}」、
              观察人员「{{ request.values.观察人员 || '—' }}」
            </p>
            <button
              v-if="detail.merge.targetSite"
              class="btn primary"
              type="button"
              :data-testid="`retry-visit-${request.id}`"
              @click="retryFailedVisit(request)"
            >
              到新点位补办
            </button>
          </article>
        </section>

        <div class="page-actions">
          <button class="btn" type="button" @click="detail = null">关闭</button>
        </div>
      </div>
    </div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in createFields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <select
            v-if="referenceConfig(field)"
            v-model="createValues[`${field}__refId`]"
            :data-testid="`create-${field}`"
            required
          >
            <option value="" disabled>请选择{{ field }}（已合并点位不在列表中）</option>
            <option v-for="option in referenceOptionsFor(field)" :key="String(option.id)" :value="String(option.id)">
              {{ referenceLabel(option) }}
            </option>
          </select>
          <input
            v-else
            v-model="createValues[field]"
            :data-testid="`create-${field}`"
            :required="meta.fields.slice(0, 3).includes(field)"
          />
        </label>
        <p v-if="hasReferenceFields" class="modal-tip">
          点位名称需从有效观察点位中选择；选中后点位编号自动关联，到访始终挂在最初登记的点位上。
        </p>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="noticeMessage" class="notice-text">{{ noticeMessage }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  loadSiteDetail,
  mergeSites,
  moduleMeta,
  referenceLabel,
  referenceOptions,
  runAction as applyAction,
} from '@/api/local-service'
import type { ActionResult, EntryRow } from '@/data/types'
import type { SiteDetail } from '@/api/local-service'
import type { FailedVisitRequest } from '@/domain/site-merge'
import { VISIT_SITE_CODE_FIELD } from '@/domain/site-merge'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const isSiteModule = props.moduleKey === 'site'
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const noticeMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const selection = ref<number[]>([])
const showMerge = ref(false)
const detail = ref<SiteDetail | null>(null)

const selectedIds = computed(() => new Set(selection.value))
const tableColumnCount = meta.fields.length + 2 + (isSiteModule ? 1 : 0)
const hasReferenceFields = computed(() => Object.keys(meta.referenceFields ?? {}).length > 0)
// 随引用字段自动回填的内部编号字段不在登记表单里手填，只在列表/详情/导出中展示。
const createFields = computed(() =>
  meta.fields.filter((field) => !(meta.key === 'visit' && field === VISIT_SITE_CODE_FIELD)),
)
const mergeCandidates = computed(() =>
  rows.value.filter((row) => selectedIds.value.has(Number(row.id))),
)
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function referenceConfig(field: string) {
  return meta.referenceFields?.[field] ?? null
}

function referenceOptionsFor(field: string): EntryRow[] {
  const config = referenceConfig(field)
  return config ? referenceOptions(config.module) : []
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate(prefill: Record<string, string> = {}) {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  for (const [field, ref] of Object.entries(meta.referenceFields ?? {})) {
    createValues.value[`${field}__refId`] = ''
    void ref
  }
  Object.assign(createValues.value, prefill)
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

function openMergeConfirm() {
  if (selectedIds.value.size < 2) {
    errorMessage.value = '合并点位至少需要选中两个观察点位'
    return
  }
  errorMessage.value = ''
  showMerge.value = true
}

async function submitMerge() {
  errorMessage.value = ''
  const result: ActionResult & { targetId?: number } = mergeSites([...selectedIds.value])
  if (!result.ok) {
    errorMessage.value = result.message
    showMerge.value = false
    return
  }
  showMerge.value = false
  selection.value = []
  await reload()
  noticeMessage.value = result.message
}

async function openDetail(row: EntryRow) {
  errorMessage.value = ''
  const payload = loadSiteDetail(Number(row.id))
  if (!payload) {
    errorMessage.value = '没有找到该点位的详情'
    return
  }
  detail.value = payload
}

/** 从旧点位的失败申请处直接跳到新点位补办，原填内容带回到访表单。 */
function retryFailedVisit(request: FailedVisitRequest) {
  if (!detail.value?.merge.targetSite) return
  const target = detail.value.merge.targetSite
  detail.value = null
  openCreate({
    ...request.values,
    点位名称__refId: String(target.id),
  })
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  noticeMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    const liveIds = new Set(rows.value.map((row) => Number(row.id)))
    selection.value = selection.value.filter((id) => liveIds.has(id))
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
