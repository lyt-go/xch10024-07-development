import type { EntryRow } from '@/data/types'

/** 点位合并领域对象与规则。合并不删除旧点位，旧点位转为「已合并」并留下可追溯的合并记录。 */

export const MERGE_STATUS = '已合并'
export const MERGE_ACTION = '新增点位合并'

/** 一次点位合并留下的凭据：新点位能据此翻到全部来源与最早登记编号。 */
export type SiteMergeRecord = {
  /** 合并产生的新点位 id */
  targetId: number
  /** 被并入的旧点位 id（按登记先后排序） */
  sourceIds: number[]
  /** 新点位的点位名称（与来源同名） */
  siteName: string
  /** 新点位的区域名称（来源必须同区域） */
  regionName: string
  /** 最早登记的点位编号，合并后仍可从新点位翻到 */
  earliestCode: string
  /** 全部来源的点位编号，按登记先后排序 */
  sourceCodes: string[]
  mergedAt: string
}

/** 到访从某个旧点位提交、却恰好撞上该点位已被合并时，留下的失败凭据。 */
export type FailedVisitRequest = {
  id: number
  /** 发起处（旧点位）id */
  siteId: number
  /** 发起处当时的点位名称 */
  siteName: string
  /** 发起处的点位编号 */
  siteCode: string
  /** 合并后应去补办的点位 id */
  targetSiteId: number
  /** 补办点位的编号 */
  targetSiteCode: string
  /** 提交人填写的到访内容 */
  values: Record<string, string>
  /** 失败原因，供发起处页面直接展示 */
  reason: string
  createdAt: string
}

/**
 * 合并前置校验（纯函数，不写数据）：
 * - 至少选择两个不同点位；
 * - 已合并的点位不能再次并入；
 * - 点位名称必须一致（解决的是同名重复登记）；
 * - 区域名称必须一致（另一个区域的同名点位不能一起归入）。
 */
export function validateMergeSelection(sites: EntryRow[], selectedIds: number[]): string | null {
  const ids = [...new Set(selectedIds.map((id) => Number(id)))]
  if (ids.length < 2) {
    return '合并点位至少需要选中两个观察点位'
  }
  const selected = ids
    .map((id) => sites.find((row) => Number(row.id) === id))
    .filter((row): row is EntryRow => Boolean(row))
  if (selected.length !== ids.length) {
    return '选中的观察点位里有已经不存在的记录，请刷新后重新选择'
  }
  const merged = selected.find((row) => row.status === MERGE_STATUS)
  if (merged) {
    return `点位「${merged.点位名称}」（编号 ${merged.登记编号}）已合并，不能再次参与合并`
  }
  const names = new Set(selected.map((row) => String(row.点位名称).trim()))
  if (names.size !== 1) {
    return `点位名称不一致，无法合并：${[...names].join('、')}`
  }
  const regions = new Set(selected.map((row) => String(row.区域名称).trim()))
  if (regions.size !== 1) {
    return `选中点位分属不同区域（${[...regions].join('、')}），跨区域同名点位不能合并`
  }
  return null
}

/** 按登记先后排列合并来源：登记编号升序，编号为空的排到最后。 */
export function orderMergeSources(sites: EntryRow[]): EntryRow[] {
  return [...sites].sort((a, b) => {
    const codeA = String(a.登记编号 ?? '')
    const codeB = String(b.登记编号 ?? '')
    if (!codeA && !codeB) return Number(a.id) - Number(b.id)
    if (!codeA) return 1
    if (!codeB) return -1
    return codeA.localeCompare(codeB, 'zh-Hans-CN', { numeric: true })
  })
}

/** 到访与点位的关联凭据，随到访一起落库，合并后仍指向最初登记的点位。 */
export const VISIT_SITE_ID_FIELD = '关联点位id'
export const VISIT_SITE_CODE_FIELD = '关联点位编号'
