/**
 * Meta-data for the visualization plugin "calendar".
 *
 * D3 heatmap calendar (reference: observablehq.com/@d3/calendar/2) contributed
 * as the first visualization plugin. Fields follow the visualization-plugins
 * builder contract (scripts/plugin-types/visualization-plugins.js).
 */
export const meta = {
    type: 'calendar',
    label: 'Calendario',
    i18n: '',
    icon: 'calendar_month',
    description: 'El calendario necesita una fecha agregada por día y un valor numérico',
    family: 'd3',
    dataRequirements: { minColumns: 2, maxColumns: 2, dateMin: 1, numericMin: 1 },
    componentFile: './calendar.component',
    componentExport: 'CalendarComponent',
    dialogFile: './calendar-dialog.component',
    dialogExport: 'CalendarDialogComponent',
    clickFilters: false,
};
