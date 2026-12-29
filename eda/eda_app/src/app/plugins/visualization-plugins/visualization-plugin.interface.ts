import { Type } from '@angular/core';

/**
 * Runtime contract of a visualization plugin.
 *
 * The registry file (`visualization-plugin-registry.ts`) is auto-generated at
 * build time from `plugin.meta.ts` files, so this interface only describes the
 * shape produced by `buildOutput` in `scripts/plugin-types/visualization-plugins.js`.
 *
 * Component instance conventions expected by the core panel renderer:
 * - `inject: VisualizationInject` is assigned before `ngOnInit`.
 * - Optional `getConfig(): any` returns the config to persist; when absent the
 *   core persists the last saved config instead.
 * - Optional static `voidConfig(): any` builds the empty config for a new
 *   panel; when absent the persisted config starts as `{}`.
 * - Optional `onClick: EventEmitter<any>` is subscribed by the core when the
 *   plugin opts in to click filters (`clickFilters: true`).
 * - Palette, styles and size changes make the core re-render the plugin with a
 *   fresh inject payload (same behavior as the core D3 charts); the component
 *   does not need a per-change hook.
 */
export interface IVisualizationPlugin {
    /** Persisted as `panel.content.chart` and used as the dispatch key. */
    type: string;
    /** Fallback (source) label; `labels` wins when present. */
    label: string;
    /** Per-language labels keyed by language code ('es', 'ca', 'en', ...). */
    labels?: Record<string, string>;
    /** Material icon name shown in the chart-type selector. */
    icon?: string;
    /** Fallback (source) explanation shown when the data requirements are not met. */
    description?: string;
    /** Per-language explanations keyed by language code. */
    descriptions?: Record<string, string>;
    component: Type<any>;
    /** Standalone dialog component; receives `controller` (EdaDialogController). */
    configDialog?: Type<any>;
    dataRequirements?: VisualizationDataRequirements;
    /** Opt-in: clicks emitted by the component open the filter flow. */
    clickFilters?: boolean;
}

/** Query-shape requirements evaluated against ChartUtilsService.describeData(). */
export interface VisualizationDataRequirements {
    minColumns?: number;
    maxColumns?: number;
    numericMin?: number;
    numericMax?: number;
    otherMin?: number;
    dateMin?: number;
    coordinateMin?: number;
    /** Marks the type as "too many data" above this row count. */
    maxRows?: number;
}

/** Payload the core hands to every visualization plugin component. */
export interface VisualizationInject {
    data: { labels: any[]; values: any[][] };
    query: any[];
    config: any;
    chartType: string;
    edaChart: string;
    palette: string[];
    styles: { fontFamily: string; fontSize: number; fontColor: string };
    dimensions: { width: number; height: number };
    linkedDashboardProps?: any;
}
