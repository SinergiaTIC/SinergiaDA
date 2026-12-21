import { IVisualizationPlugin } from './visualization-plugin.interface';
import { VISUALIZATION_PLUGINS } from './visualization-plugin-registry';

/**
 * Lookup helpers shared by the core panel pipeline. Everything here reads the
 * auto-generated registry and never imports chart-related core services, so
 * the dependency direction stays plugins → core and not the other way around.
 */

export function getVisualizationPlugin(type: string): IVisualizationPlugin | undefined {
    if (!type) return undefined;
    return VISUALIZATION_PLUGINS.find(plugin => plugin.type === type);
}

/**
 * Picks the text for the active UI language from a per-language map, falling
 * back to the source language ('es') and then to the plain fallback string.
 */
function pluginText(texts: Record<string, string> | undefined, fallback?: string): string {
    const locale = (($localize as any)?.locale || 'es') as string;
    const lang = String(locale).split('-')[0].toLowerCase();
    return texts?.[lang] ?? texts?.es ?? fallback ?? '';
}

/** Label shown in the chart-type selector for a visualization plugin. */
export function getVisualizationPluginLabel(plugin: IVisualizationPlugin): string {
    return pluginText(plugin.labels, plugin.label);
}

/** Explanation shown when the plugin data requirements are not met. */
export function getVisualizationPluginDescription(plugin: IVisualizationPlugin): string {
    return pluginText(plugin.descriptions, plugin.description);
}

/**
 * Evaluates the declarative dataRequirements of a plugin against the output of
 * ChartUtilsService.describeData() ({ totalColumns, numericColumns, otherColumns,
 * coordinateColumns, query }).
 */
export function pluginAllowedByRequirements(plugin: IVisualizationPlugin, dataDescription: any): boolean {
    const req = plugin.dataRequirements;
    if (!req || !dataDescription) return true;

    const numericCount = (dataDescription.numericColumns || []).length;
    const otherCount = (dataDescription.otherColumns || []).length;
    const totalColumns = dataDescription.totalColumns ?? 0;
    const dateCount = (dataDescription.query || []).filter((c: any) => c.column_type === 'date').length;

    if (req.minColumns !== undefined && totalColumns < req.minColumns) return false;
    if (req.maxColumns !== undefined && totalColumns > req.maxColumns) return false;
    if (req.numericMin !== undefined && numericCount < req.numericMin) return false;
    if (req.numericMax !== undefined && numericCount > req.numericMax) return false;
    if (req.otherMin !== undefined && otherCount < req.otherMin) return false;
    if (req.dateMin !== undefined && dateCount < req.dateMin) return false;
    if (req.coordinateMin !== undefined && (dataDescription.coordinateColumns || 0) < req.coordinateMin) return false;

    return true;
}

/**
 * Applies the requirements of every registered plugin to the chartTypes entries
 * (matched by subValue). verifyData() has already reset both flags, so this only
 * marks unmet requirements. dataSize is the row count of the current result
 * (ebp.chartData.length), used for the maxRows threshold.
 */
export function applyPluginDataRequirements(chartTypes: any[], dataDescription: any, dataSize?: number): void {
    if (!chartTypes) return;

    for (const plugin of VISUALIZATION_PLUGINS) {
        const entry = chartTypes.find((chart: any) => chart.subValue === plugin.type);
        if (!entry) continue;

        if (!pluginAllowedByRequirements(plugin, dataDescription)) {
            entry.ngIf = true;
        }
        if (plugin.dataRequirements?.maxRows !== undefined
            && dataSize !== undefined
            && dataSize > plugin.dataRequirements.maxRows) {
            entry.tooManyData = true;
        }
    }
}
