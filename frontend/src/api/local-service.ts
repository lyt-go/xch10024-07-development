import { MODULE_BY_KEY } from '@/data/modules'
import {
  allRows,
  listCollection,
  listRows,
  resetRows,
  saveCollection,
  saveRows,
} from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  MERGE_STATUS,
  VISIT_SITE_CODE_FIELD,
  VISIT_SITE_ID_FIELD,
  orderMergeSources,
  validateMergeSelection,
} from '@/domain/site-merge'
import type { FailedVisitRequest, SiteMergeRecord } from '@/domain/site-merge'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

// 点位合并凭据、撞合并失败的到访申请各自存放的本地集合名。
const SITE_MERGES_COLLECTION = 'site-merge-records'
const FAILED_VISITS_COLLECTION = 'failed-visit-requests'

function nowText(): string {
  return new Date().toLocaleString('zh-CN', { hour12: false })
}

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  // 引用型字段（如今建到访选择点位）：先把选项 id 解析成实际字段值和来源凭据，
  // 之后即便点位被合并，这条记录仍关联最初登记的点位。
  const resolvedValues: Record<string, string> = { ...values }
  const sourceRefs: { field: string; id: number; code: string; row: EntryRow }[] = []
  if (meta.referenceFields) {
    for (const [field, ref] of Object.entries(meta.referenceFields)) {
      const refId = values[`${field}__refId`]
      if (!refId) continue
      const refRow = listRows(ref.module).find((row) => String(row.id) === String(refId))
      if (!refRow) {
        return { ok: false, message: `所选择的${field}来源不存在，请重新选择后再提交` }
      }
      resolvedValues[field] = String(refRow[ref.labelField] ?? '')
      sourceRefs.push({ field, id: Number(refRow.id), code: String(refRow[ref.codeField] ?? ''), row: refRow })
    }
  }
  const missing = domainFor(key).validate(resolvedValues)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, resolvedValues[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  for (const source of sourceRefs) {
    entry[`${source.field}来源id`] = source.id
    if (source.field === '点位名称' && key === 'visit') {
      entry[VISIT_SITE_ID_FIELD] = source.id
      entry[VISIT_SITE_CODE_FIELD] = source.code
      // 撞上点位合并：旧点位已经「已合并」，本次申请不能接收，
      // 落一条失败凭据，让发起处能查到原因和补办点位。
      if (source.row.status === MERGE_STATUS) {
        const reason = `点位「${source.row.点位名称}」（编号 ${source.row.登记编号}）已合并停用，本次到访申请未被接收`
        recordFailedVisit(source.row, values, reason)
        const target = resolveMergedTarget(source.id)
        const tip = target
          ? `；请到合并后的点位「${target.点位名称}」（编号 ${target.登记编号}）重新补办登记`
          : ''
        return { ok: false, message: reason + tip }
      }
    }
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  // 已合并点位只保留查看与追溯，不再接受任何状态流转。
  if (rows[index].status === MERGE_STATUS) {
    return {
      ok: false,
      message: `点位「${rows[index].点位名称}」（编号 ${rows[index].登记编号}）已合并停用，不能执行「${action}」`,
    }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  // 重置观察点位时，合并凭据与失败申请属于点位域的衍生数据，一并清掉。
  if (key === 'site') {
    saveCollection(SITE_MERGES_COLLECTION, [])
    saveCollection(FAILED_VISITS_COLLECTION, [])
  }
  return listEntries(key)
}

// ---------------------------------------------------------------------------
// 观察点位合并
// ---------------------------------------------------------------------------

/** 供新到访表单选择的引用选项：已合并点位不再出现在可选列表里。 */
export function referenceOptions(moduleKey: string): EntryRow[] {
  const meta = moduleMeta(moduleKey)
  return listRows(moduleKey).filter((row) => {
    if (moduleKey === 'site') return row.status !== MERGE_STATUS
    return true
  })
}

/** 拼接选项展示文本：同名点位靠区域名称和登记编号区分，避免误选另一个区域的同名点位。 */
export function referenceLabel(row: EntryRow): string {
  const parts = [
    row.点位名称,
    row.区域名称 ? `区域：${row.区域名称}` : '',
    row.登记编号 ? `编号：${row.登记编号}` : '',
  ].filter(Boolean)
  return parts.join(' / ')
}

function nextSiteCode(sites: EntryRow[]): string {
  const maxSerial = sites.reduce((max, row) => {
    const match = /(\d+)\s*$/.exec(String(row.登记编号 ?? ''))
    return match ? Math.max(max, Number(match[1])) : max
  }, 0)
  return `SITE-${String(maxSerial + 1).padStart(4, '0')}`
}

/** 找到旧点位合并后指向的新点位；没有合并记录时返回 null。 */
export function resolveMergedTarget(siteId: number): EntryRow | null {
  const record = listCollection<SiteMergeRecord>(SITE_MERGES_COLLECTION).find((item) =>
    item.sourceIds.includes(siteId),
  )
  if (!record) return null
  return listRows('site').find((row) => Number(row.id) === record.targetId) ?? null
}

function recordFailedVisit(
  oldSite: EntryRow,
  values: Record<string, string>,
  reason: string,
): void {
  const target = resolveMergedTarget(Number(oldSite.id))
  const requests = listCollection<FailedVisitRequest>(FAILED_VISITS_COLLECTION)
  const requestId =
    Math.max(0, ...requests.map((item) => Number(item.id) || 0)) + 1
  requests.push({
    id: requestId,
    siteId: Number(oldSite.id),
    siteName: String(oldSite.点位名称 ?? ''),
    siteCode: String(oldSite.登记编号 ?? ''),
    targetSiteId: target ? Number(target.id) : 0,
    targetSiteCode: target ? String(target.登记编号 ?? '') : '',
    values: Object.fromEntries(
      Object.entries(values).filter(([key]) => !key.endsWith('__refId')),
    ),
    reason,
    createdAt: nowText(),
  })
  saveCollection(FAILED_VISITS_COLLECTION, requests)
}

/**
 * 新增点位合并：
 * 选中的同区域同名点位合成一个新点位，旧点位转为「已合并」但不删除；
 * 新点位保留全部来源编号和最早登记编号，到访记录原样保留、各算一次。
 */
export function mergeSites(selectedIds: number[]): ActionResult & { targetId?: number } {
  const sites = listRows('site')
  const error = validateMergeSelection(sites, selectedIds)
  if (error) {
    return { ok: false, message: error }
  }
  const ids = [...new Set(selectedIds.map((id) => Number(id)))]
  const selected = orderMergeSources(
    ids.map((id) => sites.find((row) => Number(row.id) === id) as EntryRow),
  )
  const earliest = selected[0]
  const mergedAt = nowText()
  const newId = Math.max(0, ...sites.map((row) => Number(row.id) || 0)) + 1
  const newCode = nextSiteCode(sites)
  const sourceCodes = selected.map((row) => String(row.登记编号 ?? ''))
  const newSite: EntryRow = {
    id: newId,
    status: '已确认',
    pending: false,
    abnormal: false,
    点位名称: String(earliest.点位名称 ?? ''),
    区域名称: String(earliest.区域名称 ?? ''),
    路径编号: String(earliest.路径编号 ?? ''),
    登记编号: newCode,
    负责人: String(earliest.负责人 ?? ''),
    生效版本: String(earliest.生效版本 ?? ''),
    附注: `由 ${sourceCodes.join('、')} 合并；最早登记编号 ${earliest.登记编号 || '—'}`,
  }
  const sourceIdSet = new Set(selected.map((row) => Number(row.id)))
  const nextRows = sites.map((row) =>
    sourceIdSet.has(Number(row.id))
      ? {
          ...row,
          status: MERGE_STATUS,
          pending: false,
          附注: `已并入新点位 ${newCode}（合并时间 ${mergedAt}）`,
        }
      : row,
  )
  nextRows.push(newSite)
  saveRows('site', nextRows)

  const record: SiteMergeRecord = {
    targetId: newId,
    sourceIds: selected.map((row) => Number(row.id)),
    siteName: newSite.点位名称 as string,
    regionName: newSite.区域名称 as string,
    earliestCode: String(earliest.登记编号 ?? ''),
    sourceCodes,
    mergedAt,
  }
  const records = listCollection<SiteMergeRecord>(SITE_MERGES_COLLECTION)
  records.push(record)
  saveCollection(SITE_MERGES_COLLECTION, records)

  return {
    ok: true,
    targetId: newId,
    message: `已合并 ${selected.length} 个点位，新点位编号 ${newCode}，最早登记编号 ${record.earliestCode || '—'} 可在新点位追溯`,
  }
}

/** 到访问询：按最初关联点位 id 精确匹配，杜绝跨区域同名点位串数据。 */
function visitsOfSite(siteId: number): EntryRow[] {
  return listRows('visit').filter((row) => Number(row[VISIT_SITE_ID_FIELD]) === siteId)
}

/**
 * 旧的播种数据没有来源 id，仅在同名点位全部处于同一区域时才按名称兜底，
 * 避免把另一个区域同名点位的到访错误归入。已合并的旧点位与新点位同区域，不算歧义。
 */
function legacyVisitsByUniqueName(siteName: string, regionName: string): EntryRow[] {
  const sameNameSites = listRows('site').filter(
    (row) => String(row.点位名称 ?? '') === siteName,
  )
  const ambiguous = sameNameSites.some(
    (row) => String(row.区域名称 ?? '') !== regionName,
  )
  if (ambiguous) return []
  return listRows('visit').filter(
    (row) =>
      row[VISIT_SITE_ID_FIELD] === undefined &&
      String(row.点位名称 ?? '') === siteName,
  )
}

export type SiteDetail = {
  site: EntryRow
  /** 合并凭据：新点位有来源信息，旧点位有指向的新点位信息。 */
  merge: {
    role: 'target' | 'source' | null
    record: SiteMergeRecord | null
    targetSite: EntryRow | null
  }
  /** 该点位（新点位含全部来源）关联的到访，按 id 去重，每条只出现一次。 */
  visits: EntryRow[]
  /** 从这个旧点位发起、却撞上合并而失败的到访申请。 */
  failedRequests: FailedVisitRequest[]
}

export function loadSiteDetail(siteId: number): SiteDetail | null {
  const sites = listRows('site')
  const site = sites.find((row) => Number(row.id) === siteId)
  if (!site) return null
  const mergeRecords = listCollection<SiteMergeRecord>(SITE_MERGES_COLLECTION)
  const asTarget = mergeRecords.find((item) => item.targetId === siteId)
  const asSource = mergeRecords.find((item) => item.sourceIds.includes(siteId))
  const record = asTarget ?? asSource ?? null
  const role = asTarget ? 'target' : asSource ? 'source' : null
  const targetSite = asSource
    ? sites.find((row) => Number(row.id) === asSource.targetId) ?? null
    : null

  const relatedIds: number[] = asTarget
    ? [asTarget.targetId, ...asTarget.sourceIds]
    : [siteId]
  const visitMap = new Map<number, EntryRow>()
  for (const id of relatedIds) {
    for (const visit of visitsOfSite(id)) {
      visitMap.set(Number(visit.id), visit)
    }
  }
  // 新点位首次合并时，历史到访可能还是没有关联 id 的旧数据。
  const legacy = asTarget
    ? legacyVisitsByUniqueName(String(site.点位名称 ?? ''), String(site.区域名称 ?? ''))
    : []
  for (const visit of legacy) visitMap.set(Number(visit.id), visit)
  const visits = [...visitMap.values()].sort((a, b) => Number(a.id) - Number(b.id))

  const failedRequests = listCollection<FailedVisitRequest>(FAILED_VISITS_COLLECTION).filter(
    (item) => item.siteId === siteId,
  )

  return { site, merge: { role, record, targetSite }, visits, failedRequests }
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
