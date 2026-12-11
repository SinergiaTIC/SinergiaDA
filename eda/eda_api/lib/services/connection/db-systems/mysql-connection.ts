import { createConnection, createPool, Connection as SqlConnection } from 'mysql2/promise';
import { MySqlBuilderService } from "../../query-builder/qb-systems/mySql-builder.service";
import { AbstractConnection } from "../abstract-connection";
import { AggregationTypes } from "../../../module/global/model/aggregation-types";
import { ConnectionOptions, PoolOptions } from 'mysql2/typings/mysql';
import { Pool } from 'mysql2/promise';
import { PoolManagerConnectionSingleton } from '../pool-manager-connection';
import { logDbError } from '../db-error-format';
const EDA_API_CONFIG = require('../../../../config/eda_api_config');

// Alternative: a short cooldown after a transient connection failure makes
// the rest of a dashboard fail fast instead of each panel waiting again.
const CONNECTION_COOLDOWN_MS = 5000;
const TRANSIENT_CONNECTION_CODES = ['ETIMEDOUT', 'ECONNREFUSED', 'ER_GET_CONNECTION_TIMEOUT', 'PROTOCOL_CONNECTION_LOST'];


export class MysqlConnection extends AbstractConnection {
    private static instance: MysqlConnection;
    private queryBuilder: MySqlBuilderService;
    private AggTypes: AggregationTypes;
    private pool: Pool;
    private isMariaDB: boolean | null = null;

    private static connectionCooldowns = new Map<string, { until: number, code: string, message: string }>();
    private static querySlots = new Map<string, { active: number, waiters: Array<{ grant: (release: () => void) => void, reject: (err: any) => void, timer: NodeJS.Timeout }> }>();

    public GetDefaultSchema(): string { return null; }

    private connectionKey(): string {
        return `${this.config?.host}:${this.config?.port}/${this.config?.database}`;
    }

    private connectTimeoutMs(): number {
        return Number(this.config?.connectTimeout) || 5000;
    }

    private acquireTimeoutMs(): number {
        return Number(this.config?.acquireTimeout) || 10000;
    }

    private maxConcurrentQueries(): number {
        return Number(this.config?.poolLimit) || 10;
    }

    private assertConnectionNotCoolingDown(): void {
        const cooldown = MysqlConnection.connectionCooldowns.get(this.connectionKey());
        if (cooldown && cooldown.until > Date.now()) {
            const err: any = new Error(cooldown.message);
            err.code = cooldown.code;
            err.fatal = true;
            err.fromCooldown = true;
            throw err;
        }
    }

    private registerConnectionFailure(err: any): void {
        if (TRANSIENT_CONNECTION_CODES.includes(err?.code)) {
            MysqlConnection.connectionCooldowns.set(this.connectionKey(), {
                until: Date.now() + CONNECTION_COOLDOWN_MS,
                code: err.code,
                message: err.message || 'connect failed'
            });
        }
    }

    private targetExtra(): string {
        return `targetHost=${this.config?.host} targetPort=${this.config?.port} database=${this.config?.database}`;
    }

    // Alternative: the semaphore is static because a new MysqlConnection
    // instance is created per request, so an instance limit would not hold.
    private static async acquireQuerySlot(key: string, maxConcurrent: number, timeoutMs: number): Promise<() => void> {
        let slot = MysqlConnection.querySlots.get(key);
        if (!slot) {
            slot = { active: 0, waiters: [] };
            MysqlConnection.querySlots.set(key, slot);
        }
        const makeRelease = (): (() => void) => {
            let released = false;
            return () => {
                if (released) return;
                released = true;
                slot.active--;
                const next = slot.waiters.shift();
                if (next) {
                    clearTimeout(next.timer);
                    slot.active++;
                    next.grant(makeRelease());
                }
            };
        };
        if (slot.active < maxConcurrent) {
            slot.active++;
            return makeRelease();
        }
        return new Promise<() => void>((resolve, reject) => {
            const waiter = {
                grant: (release: () => void) => resolve(release),
                reject,
                timer: setTimeout(() => {
                    const index = slot.waiters.indexOf(waiter);
                    if (index >= 0) slot.waiters.splice(index, 1);
                    const err: any = new Error('Timed out waiting for a database connection slot');
                    err.code = 'ER_GET_CONNECTION_TIMEOUT';
                    err.fatal = true;
                    reject(err);
                }, timeoutMs)
            };
            slot.waiters.push(waiter);
        });
    }

    public async getclient() {
        this.assertConnectionNotCoolingDown();
        if (this.config.poolLimit) {
            const poolManager = PoolManagerConnectionSingleton.getInstance();
            const existingPool = poolManager.getPool(this.config.database);

            if (existingPool) {
                console.log('same pool');
                this.pool = existingPool;
            } else {
                const mySqlConn: PoolOptions = {
                    host: this.config.host,
                    port: this.config.port,
                    user: this.config.user,
                    password: this.config.password,
                    database: this.config.database,
                    waitForConnections: true,
                    connectionLimit: this.config.poolLimit,
                    queueLimit: 0,
                    connectTimeout: this.connectTimeoutMs(),
                    enableKeepAlive: true,
                    keepAliveInitialDelay: 0
                };

                if ( this.config.ssl  && ( this.config.ssl === true)) {
                    mySqlConn.ssl= { rejectUnauthorized: false };
                }

                poolManager.createPool(this.config.database, mySqlConn);
                this.pool = poolManager.getPool(this.config.database);

                console.log('neew pool');
            }

            return this.pool;
        } 

        const mySqlConn: ConnectionOptions = {
            host: this.config.host,
            port: this.config.port,
            database: this.config.database,
            user: this.config.user,
            password: this.config.password,
            connectTimeout: this.connectTimeoutMs(),
        };

        if ( this.config.ssl  && ( this.config.ssl === true)) {
            mySqlConn.ssl= { rejectUnauthorized: false };
        }

        try {
            return await createConnection(mySqlConn);
        } catch (err) {
            this.registerConnectionFailure(err);
            logDbError(err, this.targetExtra());
            throw err;
        }
    }

    async tryConnection(): Promise<any> {
        try {
            const mySqlConn: ConnectionOptions = {
                host: this.config.host,
                port: this.config.port,
                database: this.config.database,
                user: this.config.user,
                password: this.config.password,
                connectTimeout: this.connectTimeoutMs()
            };
            if (this.config.ssl && (this.config.ssl === 'true')) {
                mySqlConn.ssl = { rejectUnauthorized: false };
            }
            console.log('\x1b[32m%s\x1b[0m', 'Connecting to MySQL database...\n');
            const connection = await createConnection(mySqlConn);
            this.itsConnected();
            await connection.end();
            return connection;
        } catch (err) {
            this.registerConnectionFailure(err);
            logDbError(err, this.targetExtra());
            throw err;
        }
    }

    async generateDataModel(optimize:number, filter:string): Promise<any> {
        try {
            const tableNames = [];
            this.client = await this.getclient();
            const schema = this.config.database;
            let tables = [];


            /**
            * Set filter for tables if exists
            */
             const filters = filter ? filter.split(',') : []
             let filter_str = filter ? `AND ( table_name LIKE '${filters[0].trim()}'` : ``;
             for (let i = 1; i < filters.length; i++) {
                 filter_str += ` OR table_name LIKE '${filters[i].trim()}'`;
             }
             if (filter) filter_str += ' )';


            const query = `
            SELECT *  FROM information_schema.tables   
            WHERE table_type in ( 'BASE TABLE', 'VIEW', 'base table', 'view')  
            and TABLE_SCHEMA = '${schema}' ${filter_str};
            `;

            const getResults = await this.execQuery(query);
            getResults.forEach(r => {
                let tableName = r['TABLE_NAME'];
                tableNames.push(tableName);
            });

            /**Search for foreign keys */
            const fkQuery = `SELECT TABLE_NAME as 'primary_table', COLUMN_NAME as 'pk_column', 
                                    REFERENCED_TABLE_NAME as 'foreign_table', REFERENCED_COLUMN_NAME as 'fk_column'
                            FROM  INFORMATION_SCHEMA.KEY_COLUMN_USAGE
                            WHERE
                            REFERENCED_TABLE_SCHEMA = '${schema}'
                            and REFERENCED_TABLE_NAME is not null
                            AND REFERENCED_COLUMN_NAME is not null;`

            this.client = await this.getclient();
            const foreignKeys = await this.execQuery(fkQuery);
            this.client = await this.getclient();
            try {
                for (let i = 0; i < tableNames.length; i++) {
                    let new_table = await this.setTable(tableNames[i]);
                    let count = 0;
                    if(optimize === 1){
                        const dbCount = await this.countTable(tableNames[i]);
                        count = dbCount[0].count;
                    }
                    new_table.tableCount = count;
                    tables.push(new_table);
                    if(i> 400){
                        console.log('Un datasource no puede tener más de 400 tablas ');
                        i = tableNames.length + 1;
                    }
                }
                for (let i = 0; i < tables.length; i++) {
                    for (let j = 0; j < tables[i].columns.length; j++) {
                        tables[i].columns[j] = this.setColumns(tables[i].columns[j], tables[i].tableCount);
                    }
                }
            } finally {
                if (!this.pool) this.client.destroy();
            }

            /**Return datamodel with foreign-keys-relations if exists or custom relations if not */
            if(foreignKeys.length > 0) return await this.setForeignKeys(tables, foreignKeys);
            else return await this.setRelations(tables);

        } catch (err) {
            throw err;
        }
    }

async execQuery(query: string): Promise<any> {
        const maxStatementTime = EDA_API_CONFIG.maxStatementTime ?? 900;
        const queryTimeoutMessage = `Query execution timed out after ${maxStatementTime} seconds`;
        let timeoutHandle: NodeJS.Timeout | undefined;
        let releaseSlot: (() => void) | undefined;
        let poolConnection: any;
        let connectionDestroyed = false;
        const startedAt = Date.now();
        try {
            this.assertConnectionNotCoolingDown();
            releaseSlot = await MysqlConnection.acquireQuerySlot(this.connectionKey(), this.maxConcurrentQueries(), this.acquireTimeoutMs());
            console.log(`SET maxStatementTime=${maxStatementTime}`);

            if (!this.client) this.client = await this.getclient();
            let queryClient = this.client;
            if (typeof queryClient?.getConnection === 'function') {
                poolConnection = await queryClient.getConnection();
                queryClient = poolConnection;
            }

            // Detectar si es MariaDB (se cachea tras la primera consulta)
            if (this.isMariaDB === null) {
                const [[versionRow]] = await queryClient.query('SELECT VERSION() as v') as any;
                this.isMariaDB = String(versionRow.v).includes('MariaDB');
                console.log(`DB engine detected: ${this.isMariaDB ? 'MariaDB' : 'MySQL'} (${versionRow.v})`);
            }

            // Añadir timeout según el motor
            const trimmed = query.trimStart();
            let queryWithTimeout: string;
            if (this.isMariaDB) {
                queryWithTimeout = `SET STATEMENT max_statement_time=${maxStatementTime} FOR ${trimmed}`;
            } else {
                const maxMs = maxStatementTime * 1000;
                queryWithTimeout = /^SELECT/i.test(trimmed)
                    ? trimmed.replace(/^SELECT/i, `SELECT /*+ MAX_EXECUTION_TIME(${maxMs}) */`)
                    : trimmed;
            }

            const timeoutPromise = new Promise((_, reject) => {
                timeoutHandle = setTimeout(() => {
                    reject(new Error(queryTimeoutMessage));
                }, (maxStatementTime * 1000));
            });

            // Ejecutar race based entre query y timeout (mysql2/promise devuelve [rows, fields])
            const [rows] = await Promise.race([
                queryClient.query(queryWithTimeout),
                timeoutPromise
            ]) as any;
            return rows;
        } catch (err) {
            if (!err?.fromCooldown && err?.message !== 'Timed out waiting for a database connection slot') {
                this.registerConnectionFailure(err);
            }
            const isQueryTimeout = err?.message === queryTimeoutMessage;
            if (isQueryTimeout) {
                // Alternative: destroying the connection is what actually
                // cancels the query; rejecting the race alone leaves it
                // running on the server holding the pool slot.
                const clientToDestroy = poolConnection || this.client;
                if (clientToDestroy && typeof clientToDestroy.destroy === 'function'
                    && (poolConnection || typeof clientToDestroy.getConnection !== 'function')) {
                    try {
                        clientToDestroy.destroy();
                        connectionDestroyed = true;
                    } catch (ignored) {
                        // The connection may already be gone; the timeout error still propagates.
                    }
                }
            }
            logDbError(err, `${this.targetExtra()}${isQueryTimeout ? ` phase=query-timeout durationMs=${Date.now() - startedAt}` : ''}`);
            throw err;
        } finally {
            if (timeoutHandle) clearTimeout(timeoutHandle);
            if (poolConnection && !connectionDestroyed) {
                try { poolConnection.release(); } catch (ignored) { }
            }
            if (releaseSlot) releaseSlot();
        }
    }

    async execSqlQuery(query: string): Promise<any> {
        return this.execQuery(query);
    }


    /**
     * issue #667: value-list filters may carry the label (or nothing) in filter_codes — that is how
     * 2.x kept them and how the old selector built them. When USE_VALUE_LIST_CODE_FOR_FILTERS is on the query must
     * compare the internal `code` column against codes, so the selected values are translated to their codes here,
     * before building the SQL (a small read per value-list table; never a subquery inside the panel query).
     */
    private async resolveValueListFilterCodes(query: any) {
        if (!EDA_API_CONFIG.custom_behaviour?.USE_VALUE_LIST_CODE_FOR_FILTERS) return;
        const maps = new Map<string, Map<string, string>>();
        const resolve = async (filter: any) => {
            const vls = filter?.valueListSource;
            const elements = filter?.filter_elements?.[0]?.value1;
            if (!vls?.target_table || !vls?.target_id_column || !Array.isArray(elements) || elements.length === 0) return;
            let map = maps.get(vls.target_table);
            if (!map) {
                if (!this.client) this.client = await this.getclient();
                const [rows] = await this.client.query(`SELECT code, value FROM \`${vls.target_table}\``) as any;
                map = new Map((rows || []).map((r: any) => [String(r.value), String(r.code)]));
                maps.set(vls.target_table, map);
            }
            filter.filter_codes = [{
                ...(filter.filter_codes?.[0] || {}),
                value1: elements.map((e: any) => map.has(String(e)) ? map.get(String(e)) : e)
            }];
        };
        for (const filter of query?.filters || []) await resolve(filter);
        for (const filter of query?.sortedFilters || []) await resolve(filter);
    }

    async getQueryBuilded(queryData: any, dataModel: any, user: any) {
        await this.resolveValueListFilterCodes(queryData);
        this.queryBuilder = new MySqlBuilderService(queryData, dataModel, user);
        return this.queryBuilder.builder();
    }

    BuildSqlQuery(queryData: any, dataModel: any, user: any){
        this.queryBuilder = new MySqlBuilderService(queryData, dataModel, user);
        return this.queryBuilder.sqlBuilder(queryData, queryData.filters);
    }

    private async countTable(tableName: string): Promise<any> {
        const query = `
        SELECT count(*) as count from ${tableName} 
        `;
        return new Promise(async (resolve, reject) => {
            try {
                const [count] = await this.client.query(query) as any;
                resolve(count);
            } catch (err) {
                reject(err);
            }
        })
    }

    private async setTable(tableName: string): Promise<any> {
        const query = `
                    SELECT COLUMN_NAME AS column_name, DATA_TYPE AS column_type
                    FROM INFORMATION_SCHEMA.COLUMNS
                    WHERE TABLE_SCHEMA = '${this.config.database}' AND TABLE_NAME = '${tableName}';  
    `;

        return new Promise(async (resolve, reject) => {
            try {
                //this.client = createConnection(this.config);
                const [getColumns] = await this.client.query(query) as any;
                const newTable = {
                    table_name: tableName,
                    display_name: {
                        "default": this.normalizeName(tableName),
                        "localized": []
                    },
                    description: {
                        "default": `${this.normalizeName(tableName)}`,
                        "localized": []
                    },
                    table_granted_roles: [],
                    table_type: [],
                    columns: getColumns,
                    relations: [],
                    visible: true,
                    ia_visibility: 'FULL'
                };
                resolve(newTable);
            } catch (err) {
                reject(err);
            }
        });
    }

    private setColumns(c: any, tableCount?:number) {
        let column = c;
        column.display_name = { default: this.normalizeName(column.column_name), localized: [] };
        column.description = { default: this.normalizeName(column.column_name), localized: [] };
        
        const dbType = column.column_type;
        column.column_type = this.normalizeType(dbType) || dbType;
        let floatOrInt =  this.floatOrInt(dbType);
        column.minimumFractionDigits = floatOrInt === 'int' &&  column.column_type === 'numeric' ? 0 
        : floatOrInt === 'float' &&  column.column_type === 'numeric' ? 2 : null;

        if (column.column_type === 'numeric') {
            column.aggregation_type = AggregationTypes.getValuesForNumbers();
        } else if (column.column_type === 'text' || column.column_type === 'html') {
            column.aggregation_type = AggregationTypes.getValuesForText();
            if (column.column_name === 'CONTACTFIRSTNAME') {
                console.log('set text aggregation type')
                console.log(column);
            }
        } else {
            column.aggregation_type = AggregationTypes.getValuesForOthers();
        }

        column.column_granted_roles = [];
        column.row_granted_roles = [];
        column.visible = true;
        column.ia_visibility = 'FULL';
        column.tableCount = tableCount || 0;

        return column;
    }

    private normalizeName(name: string) {
        let out = name.split('_').join(' ');
        return out.toLowerCase()
            .split(' ')
            .map((s) => s.charAt(0).toUpperCase() + s.substring(1))
            .join(' ');
    }

    createTable(queryData: any, user:any): string {

        this.queryBuilder = new MySqlBuilderService(queryData, { ds: { model: { tables: [] } } }, user._id);
        return this.queryBuilder.createTable(queryData);
    }

    generateInserts(queryData: any, user:any): string {
 
        this.queryBuilder = new MySqlBuilderService(queryData, { ds: { model: { tables: [] } } }, user._id);
        return this.queryBuilder.generateInserts(queryData);
    }


}
