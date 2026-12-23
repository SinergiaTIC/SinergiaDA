/**
 * Meta-data for the visualization plugin "dynamic-pivot".
 *
 * Interactive pivot table (client-side): dimensions and metrics are fixed by
 * the saved query, but in view mode the user can drag fields between the
 * Rows / Columns / Values areas, toggle metrics and expand or collapse
 * drill-down levels; the cross is recomputed in the browser.
 */
export const meta = {
    type: 'dynamicPivot',
    label: 'Tabla dinámica',
    labels: { es: 'Tabla dinámica', ca: 'Taula dinàmica', en: 'Pivot table' },
    icon: 'pivot_table_chart',
    description: 'La tabla dinámica necesita al menos una dimensión y un valor',
    descriptions: {
        es: 'La tabla dinámica necesita al menos una dimensión y un valor',
        ca: 'La taula dinàmica necessita almenys una dimensió i un valor',
        en: 'The pivot table needs at least one dimension and one value',
    },
    dataRequirements: { minColumns: 2, otherMin: 1 },
    componentFile: './dynamic-pivot.component',
    componentExport: 'DynamicPivotComponent',
    dialogFile: './dynamic-pivot-dialog.component',
    dialogExport: 'DynamicPivotDialogComponent',
    clickFilters: false,
};
