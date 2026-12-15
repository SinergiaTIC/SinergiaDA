import * as fs from 'fs';

let oracleModule: any;

export function getOracleClient(): any {
    if (!oracleModule) {
        oracleModule = require('oracledb');
        const clientPath = require('../../../../config/oracle-config.js').EDA_ORACLE_CLIENT;
        const oracleConfigured = !!clientPath && fs.existsSync(clientPath);

        if (!oracleConfigured) {
            console.log('[Oracle] Oracle client not configured');
        } else {
            try {
                oracleModule.initOracleClient({ libDir: clientPath });
            } catch (err) {
                // Not gated by isFirstWorker(): this runs lazily on the first Oracle use in
                // each worker (once per process), so any worker may be the one that fails.
                console.error('[Oracle] Error initializing the Oracle client at', clientPath, err);
            }
        }
    }

    return oracleModule;
}
