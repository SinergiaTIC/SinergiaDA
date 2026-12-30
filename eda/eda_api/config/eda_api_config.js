const applyConfigOverwrite = require('./apply-config-overwrite');

module.exports = applyConfigOverwrite('eda_api_config', {
    // we can modify the null value of the bbdd to give us another value read on the screen
    null_value: '',
    // Number of workers in cluster mode. If it is 0 or not defined, it uses all available cores.
    cluster_workers: 4,
    port: 8666,
    authentication_type: {
      type: 'native',
      native: true,
      options: {
        authentication: "EDA",
        authorization: "EDA",
        elements: []
      }
    },
    maxStatementTime: 900, // time before killing the MySQL query
    log_file: "XXXXXXXXXXXXXXXXXX", // server query log
    error_log_file: "XXXXXXXXXXXXXXXXXX", // server error log
    log_rotation_schedule: '0 0 * * *', // daily at midnight: archive yesterday's log_file and empty it in place
    custom_behaviour:{
      ALLOW_NON_ADMIN_MANAGE_PUBLIC_REPORTS: true, // true -> Non-admin users can manage "open" dashboards.
      USE_VALUE_LIST_CODE_FOR_FILTERS: true, // true -> For using the filters with code values.
      USE_RECURSIVE_PERMISSIONS: true, // true -> QueryBuilderService.builder() getRecursivePermissions (Edalitics). false -> with getFlatPermissions (Alternative).
      RESTRICT_TABLE_TO_GRANTED_COLUMN: true, // true -> closed model: granting permission on one column hides the rest of the table's columns (Edalitics). false -> row-level permissions never hide sibling columns (Alternative).
      SHOW_EMPTY_VALUE_IN_FILTERS: true, // true -> selector queries for global filters always include an empty/null row (UNION SELECT '').
      ENFORCE_PERMISSIONS_ON_LINK_TABLES: true, // true -> closed model strictly follows model_granted_roles, no exceptions (Edalitics). false -> table names matching CLOSED_MODEL_EXEMPT_TABLE_REGEX are never forbidden, regardless of granted roles (Alternative).
      CLOSED_MODEL_EXEMPT_TABLE_REGEX: null, // regular expression (as a string) used when ENFORCE_PERMISSIONS_ON_LINK_TABLES is false.
      AND_PERMISSIONS_WITHIN_TABLE: true, // true -> each permission rule on the same table is ANDed individually (Edalitics). false -> permissions are grouped by table: OR within table, AND across tables (Alternative).
      ENABLE_REPORT_READ_GRANT: false, // true -> per-report read grant (config.sdaReadGrant) is applied and editable by admins. false -> feature off, grant ignored.
      
    }
  });
