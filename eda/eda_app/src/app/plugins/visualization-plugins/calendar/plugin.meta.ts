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
    labels: { es: 'Calendario', ca: 'Calendari', en: 'Calendar' },
    icon: 'calendar_month',
    description: 'El calendario necesita una fecha agregada por día y un valor numérico',
    descriptions: {
        es: 'El calendario necesita una fecha agregada por día y un valor numérico',
        ca: 'El calendari necessita una data agregada per dia i un valor numèric',
        en: 'The calendar needs a date aggregated by day and a numeric value',
    },
    dataRequirements: { minColumns: 2, maxColumns: 2, dateMin: 1, numericMin: 1 },
    componentFile: './calendar.component',
    componentExport: 'CalendarComponent',
    dialogFile: './calendar-dialog.component',
    dialogExport: 'CalendarDialogComponent',
    clickFilters: false,
};
