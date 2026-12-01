/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean | null
}

/** 引用型字段：值来自另一个模块（如今建到访的点位名称只能从有效点位里选）。 */
export type ReferenceField = {
  /** 被引用的模块 key，例如 site */
  module: string
  /** 被引用模块里用于展示/回填的字段 */
  labelField: string
  /** 被引用模块里的业务编号字段，随表单一起带回用于校验 */
  codeField: string
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
  /** 模块级批量动作（如观察点位的「新增点位合并」）。 */
  bulkActions?: string[]
  /** 需要从其他模块选取值的字段及其取数配置。 */
  referenceFields?: Record<string, ReferenceField>
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
