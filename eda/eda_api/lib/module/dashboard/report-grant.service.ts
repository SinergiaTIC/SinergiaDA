import Dashboard from './model/dashboard.model'

const eda_api_config = require('../../../config/eda_api_config')

const ADMIN_ROLE = '135792467811111111111110'
const ANONYMOUS_USER = '135792467811111111111112'
/** Special value in config.sdaReadGrant.tables[].columns: all columns of the table */
const ALL_COLUMNS = '*'

/**
 * One read grant entry of a report (config.sdaReadGrant is a list of them).
 * Grants access to the listed columns for the listed users/groups,
 * without bypassing the rest of the model restrictions.
 */
export interface ReportGrantConfig {
  users?: string[]
  groups?: string[]
  tables?: { table: string; columns: string[] }[]
}

/** Map table -> columns allowed by the grant */
export type ReportGrant = Map<string, Set<string>>

export class ReportGrantService {

  static isPrivileged(user: any): boolean {
    return !!user?.role?.includes(ADMIN_ROLE) || user?._id?.toString() === ANONYMOUS_USER
  }

  static isEnabled(): boolean {
    return eda_api_config.custom_behaviour?.ENABLE_REPORT_READ_GRANT === true
  }

  static isAdmin(user: any): boolean {
    return !!user?.role?.includes(ADMIN_ROLE)
  }

  /** Changing a report grant (create, update, partial update, clone) is admin-only. */
  static isGrantChangeBlocked(key: string, user: any): boolean {
    return ReportGrantService.isEnabled() && !ReportGrantService.isAdmin(user) && (key === 'config' || key.startsWith('config.sdaReadGrant'))
  }

  /** Only an administrator may create or modify the grant. For everyone else, the previous grant is kept. */
  static keepGrantForNonAdmin(newConfig: any, previousConfig: any, user: any): void {
    if (!ReportGrantService.isEnabled() || !newConfig || ReportGrantService.isAdmin(user)) return
    if (previousConfig?.sdaReadGrant !== undefined) {
      newConfig.sdaReadGrant = previousConfig.sdaReadGrant
    } else {
      delete newConfig.sdaReadGrant
    }
  }

  /** Grant entries of a report. A single object (legacy format) is read as one entry. */
  static entries(grant: any): ReportGrantConfig[] {
    if (Array.isArray(grant)) return grant.filter(g => g && typeof g === 'object')
    return grant && typeof grant === 'object' ? [grant] : []
  }

  /**
   * Returns the user's grant for that report, or null when it does not apply. Always read from the database.
   * Entries are cumulative: the result is the union of every entry that applies to the user, and a full table ('*') wins over single columns.
   */
  static async resolve(dashboardId: any, user: any): Promise<ReportGrant | null> {
    if (!ReportGrantService.isEnabled() || !user || ReportGrantService.isPrivileged(user)) return null
    // The id arrives as a string from the client; an ObjectId is also accepted. Any other
    // value (or an id with an invalid format) is treated as "no grant" and the normal
    // security flow continues, instead of failing the query.
    const id = typeof dashboardId === 'string'
      ? dashboardId
      : (dashboardId?._bsontype === 'ObjectId' ? dashboardId.toString() : null)
    if (!id) return null

    let grants: ReportGrantConfig[]
    try {
      const dashboard: any = await Dashboard.findById(id, 'config.sdaReadGrant').exec()
      grants = ReportGrantService.entries(dashboard?.config?.sdaReadGrant)
    } catch {
      return null
    }

    const userId = user._id.toString()
    const userRoles = (user.role || []).map(String)
    const result: ReportGrant = new Map()
    grants.forEach(grant => {
      const isGranted =
        (grant.users || []).map(String).includes(userId) ||
        (grant.groups || []).map(String).some(g => userRoles.includes(g))
      if (!isGranted) return
      ;(grant.tables || []).forEach(t => {
        const columns = (t.columns || []).map(String)
        if (!t.table || columns.length === 0) return
        const merged = result.get(t.table) || new Set<string>()
        columns.forEach(c => merged.add(c))
        result.set(t.table, merged)
      })
    })
    // With no granted tables/columns there is no effective grant (e.g. user listed but
    // with no tables in the report): no check must be bypassed.
    return result.size > 0 ? result : null
  }

  /** Extra fields when cloning: a non-admin does not inherit the original grant. */
  static cloneGrantFields(user: any): any {
    if (!ReportGrantService.isEnabled() || ReportGrantService.isAdmin(user)) return {}
    return { sdaReadGrant: undefined }
  }

  /** Removes granted tables from the forbidden tables list. */
  static releaseTables(forbiddenTables: string[], grant: ReportGrant | null): string[] {
    if (!grant) return forbiddenTables
    return forbiddenTables.filter(t => !grant.has(t))
  }

  /** True when the grant allows reading that column (column listed or full table '*'). */
  static allowsColumn(grant: ReportGrant | null, table: string, column: string): boolean {
    if (!grant || !table || !column) return false
    const allowed = grant.get(table)
    return !!allowed && (allowed.has(ALL_COLUMNS) || allowed.has(column))
  }

  /**
   * Adjusts forbidden columns to the grant: removes granted columns that the
   * model marked as forbidden for the user and adds, as forbidden, the columns
   * of partially granted tables that are not part of the grant.
   */
  static withGrantedColumns(forbiddenColumns: any[], dataModelObject: any, grant: ReportGrant | null): any[] {
    if (!grant) return forbiddenColumns
    const result = forbiddenColumns.filter(fc => !ReportGrantService.allowsColumn(grant, fc.table, fc.column))
    const seen = new Set(result.map(fc => `${fc.table}.${fc.column}`))
    grant.forEach((allowed, table) => {
      if (allowed.has(ALL_COLUMNS)) return
      const tableDef = dataModelObject.ds.model.tables.find(t => t.table_name === table)
      tableDef?.columns.forEach(col => {
        const key = `${table}.${col.column_name}`
        if (!allowed.has(col.column_name) && !seen.has(key)) {
          result.push({ table, column: col.column_name })
          seen.add(key)
        }
      })
    })
    return result
  }

  /**
   * Copy of the model without the row restrictions (model_granted_roles) on granted
   * columns. The QueryBuilder injects those restrictions per user (e.g. seeing
   * only their own contacts); without this, a report with a grant may return 0 rows
   * even though the table/column was released by the previous checks. Restrictions
   * on non-granted columns are kept. 'fullTable' entries are not used by the
   * builder, but they are kept in case the object is used for other purposes.
   */
  static withoutGrantedColumnRestrictions(dataModelObject: any, grant: ReportGrant | null): any {
    if (!grant) return dataModelObject
    const copy = JSON.parse(JSON.stringify(dataModelObject))
    const roles = copy.ds?.metadata?.model_granted_roles
    if (Array.isArray(roles)) {
      copy.ds.metadata.model_granted_roles = roles.filter((r: any) =>
        !(r && r.column && r.column !== 'fullTable' && ReportGrantService.allowsColumn(grant, r.table, r.column))
      )
    }
    return copy
  }

  /** True when the SQL references the table name as a whole identifier. */
  static sqlReferencesTable(sql: string, table: string): boolean {
    if (!sql || !table) return false
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'i').test(sql)
  }

  /**
   * True when a SQL panel must be denied despite having a grant: free SQL can only
   * be bounded by table, so it is only allowed when the granted tables it
   * references are granted in full ('*'). With specific columns it is not possible
   * to verify what the SQL reads, so it is denied, just like in EDA/TREE queries.
   */
  static hasDeniedSqlReference(sql: any, grant: ReportGrant | null): boolean {
    if (!grant || typeof sql !== 'string' || !sql) return false
    let denied = false
    grant.forEach((allowed, table) => {
      if (!allowed.has(ALL_COLUMNS) && ReportGrantService.sqlReferencesTable(sql, table)) denied = true
    })
    return denied
  }

  static isDenied(grant: ReportGrant | null, table: string, column: string): boolean {
    if (!grant || !grant.has(table)) return false
    const allowed = grant.get(table)
    return !allowed.has(ALL_COLUMNS) && !allowed.has(column)
  }

  /** Collects references (table/column) in fields (table_id/column_name) and filters (filter_table/filter_column). */
  static collectReferences(node: any, out: { table: string; column: string }[] = []): { table: string; column: string }[] {
    if (Array.isArray(node)) {
      node.forEach(n => ReportGrantService.collectReferences(n, out))
    } else if (node && typeof node === 'object') {
      const table = node.table_id ?? node.filter_table
      const column = node.column_name ?? node.filter_column
      if (typeof table === 'string' && typeof column === 'string') {
        out.push({ table: table.split('.')[0], column })
      }
      Object.values(node).forEach(v => ReportGrantService.collectReferences(v, out))
    }
    return out
  }

  /**
   * True when the query uses free SQL or references a non-granted column.
   * Never silently drops fields: the caller returns noDataAllowed, like the rest of the restrictions.
   */
  static hasDeniedReference(query: any, grant: ReportGrant | null): boolean {
    if (!grant || !query) return false
    if (query.SQLexpression) return true
    const refs = ReportGrantService.collectReferences({
      fields: query.fields,
      filters: query.filters,
      sortedFilters: query.sortedFilters,
      resultSortingColumns: query.resultSortingColumns,
      predictionConfig: query.predictionConfig,
    })
    return refs.some(r => ReportGrantService.isDenied(grant, r.table, r.column))
  }
}
