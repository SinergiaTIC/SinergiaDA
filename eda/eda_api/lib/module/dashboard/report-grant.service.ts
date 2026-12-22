import Dashboard from './model/dashboard.model'

const eda_api_config = require('../../../config/eda_api_config')

const ADMIN_ROLE = '135792467811111111111110'
const ANONYMOUS_USER = '135792467811111111111112'
/** Valor especial en config.sdaReadGrant.tables[].columns: todas las columnas de la tabla */
const ALL_COLUMNS = '*'

/**
 * Concesión de lectura por informe (config.sdaReadGrant).
 * Añade acceso a las columnas indicadas para los usuarios/grupos listados,
 * sin saltarse el resto de restricciones del modelo.
 */
export interface ReportGrantConfig {
  users?: string[]
  groups?: string[]
  tables?: { table: string; columns: string[] }[]
}

/** Mapa tabla -> columnas permitidas por la concesión */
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

  /** Cambiar la concesión de un informe (crear, actualizar, parcial, clonar) solo lo puede hacer un administrador. */
  static isGrantChangeBlocked(key: string, user: any): boolean {
    return ReportGrantService.isEnabled() && !ReportGrantService.isAdmin(user) && (key === 'config' || key.startsWith('config.sdaReadGrant'))
  }

  /** Solo un administrador puede crear o modificar la concesión. Para el resto, conserva la anterior. */
  static keepGrantForNonAdmin(newConfig: any, previousConfig: any, user: any): void {
    if (!ReportGrantService.isEnabled() || !newConfig || ReportGrantService.isAdmin(user)) return
    if (previousConfig?.sdaReadGrant !== undefined) {
      newConfig.sdaReadGrant = previousConfig.sdaReadGrant
    } else {
      delete newConfig.sdaReadGrant
    }
  }

  /** Devuelve la concesión del usuario para ese informe, o null si no aplica. Se lee siempre de base de datos. */
  static async resolve(dashboardId: any, user: any): Promise<ReportGrant | null> {
    if (!ReportGrantService.isEnabled() || !dashboardId || typeof dashboardId !== 'string' || !user || ReportGrantService.isPrivileged(user)) return null
    const dashboard: any = await Dashboard.findById(dashboardId, 'config.sdaReadGrant').exec()
    const grant: ReportGrantConfig | undefined = dashboard?.config?.sdaReadGrant
    if (!grant) return null

    const userId = user._id.toString()
    const userRoles = (user.role || []).map(String)
    const isGranted =
      (grant.users || []).map(String).includes(userId) ||
      (grant.groups || []).map(String).some(g => userRoles.includes(g))
    if (!isGranted) return null

    const result: ReportGrant = new Map()
    ;(grant.tables || []).forEach(t => result.set(t.table, new Set(t.columns || [])))
    return result
  }

  /** Campos extra al clonar: un no admin no hereda la concesión del original. */
  static cloneGrantFields(user: any): any {
    if (!ReportGrantService.isEnabled() || ReportGrantService.isAdmin(user)) return {}
    return { sdaReadGrant: undefined }
  }

  /** Quita de la lista de tablas prohibidas las tablas concedidas. */
  static releaseTables(forbiddenTables: string[], grant: ReportGrant | null): string[] {
    if (!grant) return forbiddenTables
    return forbiddenTables.filter(t => !grant.has(t))
  }

  /** Añade como prohibidas las columnas de tablas concedidas que no están en la concesión. */
  static withGrantedColumns(forbiddenColumns: any[], dataModelObject: any, grant: ReportGrant | null): any[] {
    if (!grant) return forbiddenColumns
    const extra: any[] = []
    grant.forEach((allowed, table) => {
      if (allowed.has(ALL_COLUMNS)) return
      const tableDef = dataModelObject.ds.model.tables.find(t => t.table_name === table)
      tableDef?.columns.forEach(col => {
        if (!allowed.has(col.column_name)) extra.push({ table, column: col.column_name })
      })
    })
    return forbiddenColumns.concat(extra)
  }

  static isDenied(grant: ReportGrant | null, table: string, column: string): boolean {
    if (!grant || !grant.has(table)) return false
    const allowed = grant.get(table)
    return !allowed.has(ALL_COLUMNS) && !allowed.has(column)
  }

  /** Recoge referencias (tabla/columna) en campos (table_id/column_name) y filtros (filter_table/filter_column). */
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
   * True si la consulta usa SQL libre o referencia alguna columna no concedida.
   * Nunca elimina campos en silencio: el llamador devuelve noDataAllowed, como el resto de restricciones.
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
