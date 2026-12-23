import { Component, HostListener, Input, OnChanges, OnInit, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CdkDragDrop, DragDropModule, moveItemInArray, transferArrayItem } from '@angular/cdk/drag-drop';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Persisted layout under output.config.plugin.dynamicPivot. Field ids are the
 * column indexes in the saved query.
 */
export interface DynamicPivotConfig {
    rowFields?: string[];
    colFields?: string[];
    valueFields?: string[];
    expanded?: string[];
    /** Chosen operation per metric field id (only derivable operations). */
    ops?: Record<string, string>;
    /** Concatenation settings per field id (groupConcat operation). */
    concat?: Record<string, { separator?: string; order?: string; newLine?: boolean }>;
    /** Grid appearance (properties dialog). Empty colors keep the defaults. */
    backgroundColor?: string;
    headerColor?: string;
    subtotalColor?: string;
    totalColor?: string;
    fontFamily?: string;
    fontColor?: string;
    fontSize?: number;
    showHeaders?: boolean;
    showRowTotals?: boolean;
    showGrandTotal?: boolean;
    /** 'number' (default) or 'percent' (share of the metric grand total). */
    valueFormat?: string;
    decimals?: number;
    rowSort?: string;
    colSort?: string;
    freezePanes?: boolean;
    showBorders?: boolean;
    borderColor?: string;
    alignValues?: string;
    zebra?: boolean;
    hideEmpty?: boolean;
    density?: string;
}

interface FieldDef {
    id: string;
    label: string;
    kind: 'dim' | 'metric';
    colType?: string;
    agg?: string;
    /** Aggregation values the field offers, with the names the app already uses. */
    aggOptions?: { value: string; label: string }[];
    /** Runtime operation chosen in view mode (derivability depends on agg). */
    op?: string;
}

/**
 * Reads the pivot config from a saved panel config. The current shape is
 * `plugin.dynamicPivot`; root-level keys from earlier builds are still accepted.
 */
export function extractDynamicPivotConfig(saved: any): Partial<DynamicPivotConfig> {
    const section = saved?.plugin?.dynamicPivot;
    if (section && typeof section === 'object') return section;
    if (!saved || typeof saved !== 'object') return {};
    const legacy: Partial<DynamicPivotConfig> = {};
    for (const key of ['rowFields', 'colFields', 'valueFields', 'expanded', 'ops', 'concat']) {
        if (key in saved) (legacy as any)[key] = saved[key];
    }
    return legacy;
}

/**
 * Interactive pivot table (client-side cross). The saved query must bring the
 * dimensions (text/date columns) and the metrics (numeric columns, aggregated
 * by sum/count/min/max in the server query) at their finest grain; in view
 * mode the user drags fields between the Rows / Columns / Values areas and
 * expands or collapses drill-down levels, and the cross is recomputed here.
 * Average and count-distinct metrics cannot be re-aggregated from grouped
 * rows, so they are rejected with an inline message.
 */
@Component({
    standalone: true,
    selector: 'dynamic-pivot-viz',
    template: `
        <div class="dp-root" [class.dp-no-borders]="!stShowBorders" [class.dp-compact]="stDensity === 'compact'"
             [style.font-family]="effectiveFontFamily()" [style.font-size.px]="stFontSize" [style.color]="effectiveFontColor()"
             [style.background]="stBackground || null" [style.--dp-border]="stBorderColor || null"
             [style.--dp-align]="stAlignValues" [style.--dp-font-size.px]="stFontSize">
            @if (message) {
                <div class="dp-message">{{ message }}</div>
            } @else {
                <div class="dp-areas">
                    <div class="dp-area">
                        <span class="dp-area-title" i18n="@@dynamicPivotAvailable">Campos disponibles</span>
                        <div class="dp-list" cdkDropList #paletteList="cdkDropList" [cdkDropListConnectedTo]="[rowsList, colsList, valuesList]" [cdkDropListData]="palette"
                             (cdkDropListDropped)="drop($event, 'palette')">
                            @for (f of palette; track f.id) {
                                <div class="dp-chip" cdkDrag (cdkDragStarted)="onDragStarted(f)" (cdkDragEnded)="onDragEnded()"><span class="mdi {{ typeIcon(f) }}"></span> {{ f.label }}</div>
                            }
                        </div>
                    </div>
                    <div class="dp-area">
                        <span class="dp-area-title" i18n="@@dynamicPivotRows">Filas</span>
                        <div class="dp-list" cdkDropList #rowsList="cdkDropList" [class.dp-drop-invalid]="draggingKind === 'metric'" [cdkDropListConnectedTo]="[paletteList, colsList, valuesList]" [cdkDropListData]="rowFields"
                             (cdkDropListDropped)="drop($event, 'rows')">
                            @for (f of rowFields; track f.id) {
                                <div class="dp-chip" cdkDrag (cdkDragStarted)="onDragStarted(f)" (cdkDragEnded)="onDragEnded()"><span class="mdi {{ typeIcon(f) }}"></span> {{ f.label }}</div>
                            }
                        </div>
                    </div>
                    <div class="dp-area">
                        <span class="dp-area-title" i18n="@@dynamicPivotCols">Columnas</span>
                        <div class="dp-list" cdkDropList #colsList="cdkDropList" [class.dp-drop-invalid]="draggingKind === 'metric'" [cdkDropListConnectedTo]="[paletteList, rowsList, valuesList]" [cdkDropListData]="colFields"
                             (cdkDropListDropped)="drop($event, 'cols')">
                            @for (f of colFields; track f.id) {
                                <div class="dp-chip" cdkDrag (cdkDragStarted)="onDragStarted(f)" (cdkDragEnded)="onDragEnded()"><span class="mdi {{ typeIcon(f) }}"></span> {{ f.label }}</div>
                            }
                        </div>
                    </div>
                    <div class="dp-area">
                        <span class="dp-area-title" i18n="@@dynamicPivotValues">Valores</span>
                        <div class="dp-list" cdkDropList #valuesList="cdkDropList" [cdkDropListConnectedTo]="[paletteList, rowsList, colsList]" [cdkDropListData]="valueFields"
                             (cdkDropListDropped)="drop($event, 'values')">
                            @for (f of valueFields; track f.id) {
                                <div class="dp-chip-wrap">
                                    <div class="dp-chip dp-chip-metric" cdkDrag (cdkDragStarted)="onDragStarted(f)" (cdkDragEnded)="onDragEnded()">
                                        <span class="mdi {{ typeIcon(f) }}"></span> {{ f.label }}
                                        <button type="button" class="dp-gear-btn" (pointerdown)="$event.stopPropagation()"
                                                (click)="toggleFieldSettings(f, $event)"><i class="pi pi-cog"></i></button>
                                    </div>
                                    @if (openFieldId === f.id) {
                                        <div class="dp-field-popup" (pointerdown)="$event.stopPropagation()">
                                            @if (allowedOps(f).length > 1) {
                                                <label class="dp-popup-row">
                                                    <span i18n="@@dynamicPivotOperation">Operación</span>
                                                    <select class="dp-op-select" [value]="f.op" (change)="onOpChange(f, $any($event.target).value)">
                                                        @for (op of allowedOps(f); track op) {
                                                            <option [value]="op">{{ opLabel(op, f) }}</option>
                                                        }
                                                    </select>
                                                </label>
                                            }
                                            @if (f.kind === 'dim' || f.op === 'groupConcat') {
                                                <label class="dp-popup-row">
                                                    <span i18n="@@dynamicPivotOrdering">Ordenación</span>
                                                    <select class="dp-op-select" [value]="concatOpt(f.id).order" (change)="onConcatOrder(f, $any($event.target).value)">
                                                        @for (ord of ['asc', 'desc', 'none']; track ord) {
                                                            <option [value]="ord">{{ concatOrderLabel(ord) }}</option>
                                                        }
                                                    </select>
                                                </label>
                                                <label class="dp-popup-row">
                                                    <span i18n="@@dynamicPivotSeparator">Separador</span>
                                                    <input class="dp-concat-sep" [value]="concatOpt(f.id).separator" (change)="onConcatSep(f, $any($event.target).value)" />
                                                </label>
                                                <label class="dp-popup-row">
                                                    <span i18n="@@dynamicPivotConcatNewLine">Un elemento por línea</span>
                                                    <input type="checkbox" class="dp-concat-newline" [checked]="concatOpt(f.id).newLine"
                                                           (change)="onConcatNewLine(f, $any($event.target).checked)" />
                                                </label>
                                            }
                                        </div>
                                    }
                                </div>
                            }
                        </div>
                    </div>
                </div>

                @if (rowFields.length > 1) {
                    <div class="dp-level-buttons">
                        <button type="button" class="dp-level-btn" (click)="expandAllRows()" i18n="@@dynamicPivotExpandAll">Expandir todo</button>
                        <button type="button" class="dp-level-btn" (click)="collapseAllRows()" i18n="@@dynamicPivotCollapseAll">Contraer todo</button>
                    </div>
                }

                <div class="dp-table-wrap">
                    <table class="dp-table" [class.dp-freeze]="stFreezePanes">
                        @if (stShowHeaders) {
                        <thead>
                            @for (headerRow of headerRows; track $index) {
                                <tr [style.--dp-hrow]="$index">
                                    @if ($first) {
                                        <th class="dp-corner" [attr.rowspan]="headerRows.length" [style.background]="stHeaderColor || null"></th>
                                    }
                                    @for (cell of headerRow; track cell.id) {
                                        <th [attr.colspan]="cell.colspan" [style.background]="stHeaderColor || null"><span [innerHTML]="cell.labelHtml"></span></th>
                                    }
                                    @if ($last && showTotalColumn) {
                                        <th i18n="@@dynamicPivotTotal">Total</th>
                                    }
                                </tr>
                            }
                        </thead>
                        }
                        <tbody>
                            @for (row of displayRows; track row.pathKey; let rowIndex = $index) {
                                <tr [class.dp-subtotal]="row.isSubtotal" [class.dp-row-band]="stZebra && rowIndex % 2 === 1 && !row.isSubtotal" [style.background]="row.isSubtotal ? (stSubtotalColor || null) : null">
                                    <td [style.padding-left.px]="8 + row.level * 18">
                                        @if (row.expandable) {
                                            <button type="button" class="dp-toggle" (click)="toggle(row.pathKey)">{{ collapsed.has(row.pathKey) ? '+' : '−' }}</button>
                                        }
                                        <span [innerHTML]="row.labelHtml"></span>
                                    </td>
                                    @for (v of row.values; track $index) {
                                        <td class="dp-num" [class.dp-concat]="isConcatPosition($index)" [class.dp-concat-lines]="newLineForPosition($index)" [attr.title]="cellTitle(v)" [innerHTML]="cellHtml(v, $index)"></td>
                                    }
                                    @if (showTotalColumn) {
                                        <td class="dp-num dp-total">{{ formatTotal(row.total) }}</td>
                                    }
                                </tr>
                            }
                            @if (stShowGrandTotal && displayRows.length > 0) {
                                <tr class="dp-grand" [style.background]="stTotalColor || null">
                                    <td i18n="@@dynamicPivotTotal">Total</td>
                                    @for (v of grandValues; track $index) {
                                        <td class="dp-num" [class.dp-concat]="isConcatPosition($index)" [class.dp-concat-lines]="newLineForPosition($index)" [attr.title]="cellTitle(v)" [innerHTML]="cellHtml(v, $index)"></td>
                                    }
                                    @if (showTotalColumn) {
                                        <td class="dp-num">{{ formatTotal(grandTotal) }}</td>
                                    }
                                </tr>
                            }
                        </tbody>
                    </table>
                </div>
            }
        </div>
    `,
    styles: [`
        dynamic-pivot-viz { display: block; width: 100%; height: 100%; }
        .dp-root { display: flex; flex-direction: column; height: 100%; box-sizing: border-box; }
        .dp-message { height: 100%; display: flex; align-items: center; justify-content: center; text-align: center; padding: 12px; }
        .dp-areas { display: flex; gap: 8px; padding: 8px 4px 4px 4px; flex-wrap: wrap; }
        .dp-area { flex: 1 1 140px; min-width: 120px; }
        .dp-area-title { font-size: 11px; font-weight: 600; text-transform: uppercase; opacity: 0.7; }
        .dp-list { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; padding: 6px; min-height: 30px; border: 1px dashed #cbd5e1; border-radius: 6px; transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s, opacity 0.15s; }
        .dp-list.cdk-drop-list-dragging { border-color: #94a3b8; background: #f8fafc; }
        .dp-list.cdk-drop-list-receiving { border-color: #b4bc32; background: rgba(180, 188, 50, 0.14); box-shadow: inset 0 0 0 1px #b4bc32; }
        .dp-list.dp-drop-invalid { opacity: 0.45; border-style: dotted; box-shadow: none; }
        .dp-chip { padding: 2px 8px; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 999px; background: #f8fafc; cursor: grab; user-select: none; }
        .dp-chip-metric { background: #eef3fb; border-color: #b9cbe4; font-weight: 600; }
        .dp-op-select { margin-left: 6px; font-size: 11px; border: 1px solid #b9cbe4; border-radius: 4px; background: #fff; padding: 1px 2px; cursor: pointer; }
        .dp-concat-sep { width: 44px; margin-left: 4px; font-size: 11px; border: 1px solid #b9cbe4; border-radius: 4px; padding: 1px 3px; background: #fff; }
        .dp-concat-newline { margin-left: 4px; vertical-align: middle; cursor: pointer; }
        .dp-chip-wrap { position: relative; display: inline-flex; }
        .dp-gear-btn { margin-left: 6px; border: none; background: transparent; cursor: pointer; color: #64748b; padding: 1px 2px; font-size: 11px; }
        .dp-gear-btn:hover { color: #0f172a; }
        .dp-field-popup { position: absolute; top: calc(100% + 4px); left: 0; z-index: 30; display: flex; flex-direction: column; gap: 6px; min-width: 210px; padding: 10px; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; box-shadow: 0 8px 20px rgba(15, 23, 42, 0.18); }
        .dp-popup-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
        .dp-popup-row .dp-op-select { margin-left: 0; }
        .dp-table td.dp-concat { text-align: left; }
        .dp-table td.dp-concat-lines { white-space: pre-line; }
        .cdk-drag-preview { box-shadow: 0 4px 12px rgba(0,0,0,0.18); }
        .dp-table-wrap { flex: 1; overflow: auto; padding: 4px; }
        .dp-table { border-collapse: collapse; font-size: 12px; }
        .dp-table th, .dp-table td { border: 1px solid var(--dp-border, #e2e8f0); padding: 4px 8px; white-space: nowrap; }
        .dp-table th { background: #f1f5f9; text-align: center; font-weight: 600; }
        .dp-no-borders .dp-table th, .dp-no-borders .dp-table td { border: none; }
        .dp-compact .dp-table th, .dp-compact .dp-table td { padding: 2px 6px; }
        .dp-row-band td { background: #f8fafc; }
        .dp-freeze .dp-table thead th { position: sticky; top: calc((var(--dp-font-size, 12px) + 10px) * var(--dp-hrow, 0)); z-index: 2; }
        .dp-freeze .dp-table th:first-child, .dp-freeze .dp-table td:first-child { position: sticky; left: 0; z-index: 1; }
        .dp-freeze .dp-table thead th:first-child { z-index: 3; }
        .dp-freeze .dp-table td:first-child { background: #fff; }
        .dp-corner { background: #f8fafc; }
        .dp-num { text-align: var(--dp-align, right); font-variant-numeric: tabular-nums; }
        .dp-total { font-weight: 600; background: #f8fafc; }
        .dp-subtotal td { font-weight: 700; background: #f1f5f9; }
        .dp-grand td { font-weight: 700; border-top: 2px solid #94a3b8; background: #e8eef5; }
        .dp-toggle { width: 18px; height: 18px; margin-right: 4px; border: 1px solid #94a3b8; border-radius: 4px; background: #fff; cursor: pointer; line-height: 1; font-weight: 700; }
        .dp-level-buttons { display: flex; gap: 6px; padding: 2px 4px 0 4px; }
        .dp-level-btn { font-size: 11px; padding: 2px 8px; border: 1px solid #94a3b8; border-radius: 4px; background: #fff; cursor: pointer; }
        .dp-level-btn:hover { background: #f1f5f9; }
    `],
    imports: [CommonModule, FormsModule, DragDropModule],
})
export class DynamicPivotComponent implements OnInit, OnChanges {
    @Input() inject: VisualizationInject;

    public message = '';
    public palette: FieldDef[] = [];
    public rowFields: FieldDef[] = [];
    public colFields: FieldDef[] = [];
    public valueFields: FieldDef[] = [];
    public collapsed = new Set<string>();
    public openFieldId: string | null = null;
    public concatOpts: Record<string, { separator: string; order: string; newLine?: boolean }> = {};
    public fontFamily = 'inherit';
    public fontColor = '#455a64';
    public draggingKind: string | null = null;

    public headerRows: { id: string; label: string; labelHtml: string; colspan: number }[][] = [];
    public displayRows: { label: string; labelHtml: string; level: number; isSubtotal: boolean; pathKey: string; expandable: boolean; values: (number | string | null)[]; total: number | null }[] = [];
    public grandValues: (number | string | null)[] = [];
    public grandTotal: number | null = null;
    /** Total column exists only when a numeric (non-concat) value field is present. */
    public showTotalColumn = false;
    // Grid appearance from the properties dialog (empty = defaults).
    public stBackground = '';
    public stHeaderColor = '';
    public stSubtotalColor = '';
    public stTotalColor = '';
    public stFontFamily = '';
    public stFontColor = '';
    public stFontSize = 12;
    public stShowHeaders = true;
    public stShowRowTotals = true;
    public stShowGrandTotal = true;
    public stValueFormat = 'number';
    public stDecimals = 2;
    public stRowSort = 'none';
    public stColSort = 'none';
    public stFreezePanes = true;
    public stShowBorders = true;
    public stBorderColor = '';
    public stAlignValues = 'right';
    public stZebra = false;
    public stHideEmpty = false;
    public stDensity = 'normal';
    private grandByField = new Map<string, number | null>();

    private dims: FieldDef[] = [];
    private metrics: FieldDef[] = [];
    private rawRows: { dimValues: Map<string, string>; metricValues: Map<string, number> }[] = [];
    private layoutReady = false;

    static voidConfig(): DynamicPivotConfig {
        return {
            rowFields: [], colFields: [], valueFields: [], expanded: [],
            backgroundColor: '', headerColor: '', subtotalColor: '', totalColor: '',
            fontFamily: '', fontColor: '', fontSize: 12,
            showHeaders: true, showRowTotals: true, showGrandTotal: true,
            valueFormat: 'number', decimals: 2,
            rowSort: 'none', colSort: 'none',
            freezePanes: true, showBorders: true, borderColor: '',
            alignValues: 'right', zebra: false, hideEmpty: false, density: 'normal',
        };
    }

    ngOnInit(): void {
        this.fontFamily = this.inject?.styles?.fontFamily || 'inherit';
        this.fontColor = this.inject?.styles?.fontColor || '#455a64';
        this.applyStyleConfig();
        if (this.readData()) this.initLayout();
    }

    /** Core re-renders keep the current layout; data and styles are refreshed. */
    ngOnChanges(changes: SimpleChanges): void {
        const changed = changes['inject'];
        if (changed && !changed.firstChange && this.readData()) {
            this.applyStyleConfig();
            if (!this.layoutReady) this.initLayout();
            else this.rebuild();
        }
    }

    private applyStyleConfig(): void {
        const saved = extractDynamicPivotConfig(this.inject?.config || {});
        this.stBackground = saved.backgroundColor || '';
        this.stHeaderColor = saved.headerColor || '';
        this.stSubtotalColor = saved.subtotalColor || '';
        this.stTotalColor = saved.totalColor || '';
        this.stFontFamily = saved.fontFamily || '';
        this.stFontColor = saved.fontColor || '';
        this.stFontSize = Math.max(8, Math.min(32, saved.fontSize ?? 12));
        this.stShowHeaders = saved.showHeaders !== false;
        this.stShowRowTotals = saved.showRowTotals !== false;
        this.stShowGrandTotal = saved.showGrandTotal !== false;
        this.stValueFormat = saved.valueFormat === 'percent' ? 'percent' : 'number';
        this.stDecimals = Math.max(0, Math.min(4, saved.decimals ?? 2));
        this.stRowSort = saved.rowSort || 'none';
        this.stColSort = saved.colSort || 'none';
        this.stFreezePanes = saved.freezePanes !== false;
        this.stShowBorders = saved.showBorders !== false;
        this.stBorderColor = saved.borderColor || '';
        this.stAlignValues = saved.alignValues || 'right';
        this.stZebra = saved.zebra === true;
        this.stHideEmpty = saved.hideEmpty === true;
        this.stDensity = saved.density === 'compact' ? 'compact' : 'normal';
    }

    effectiveFontFamily(): string {
        return this.stFontFamily || this.fontFamily;
    }

    effectiveFontColor(): string {
        return this.stFontColor || this.fontColor;
    }

    getConfig(): any {
        // The plugin config lives under output.config.plugin.dynamicPivot, away from
        // the core config keys (assignedColors, paletteName, ...).
        return {
            plugin: {
                dynamicPivot: {
                    rowFields: this.rowFields.map(f => f.id),
                    colFields: this.colFields.map(f => f.id),
                    valueFields: this.valueFields.map(f => f.id),
                    expanded: Array.from(this.collapsed).map(k => '!' + k),
                    ops: Object.fromEntries(this.metrics.map(m => [m.id, m.op || 'sum'])),
                    concat: this.concatOpts,
                    backgroundColor: this.stBackground,
                    headerColor: this.stHeaderColor,
                    subtotalColor: this.stSubtotalColor,
                    totalColor: this.stTotalColor,
                    fontFamily: this.stFontFamily,
                    fontColor: this.stFontColor,
                    fontSize: this.stFontSize,
                    showHeaders: this.stShowHeaders,
                    showRowTotals: this.stShowRowTotals,
                    showGrandTotal: this.stShowGrandTotal,
                    valueFormat: this.stValueFormat,
                    decimals: this.stDecimals,
                    rowSort: this.stRowSort,
                    colSort: this.stColSort,
                    freezePanes: this.stFreezePanes,
                    showBorders: this.stShowBorders,
                    borderColor: this.stBorderColor,
                    alignValues: this.stAlignValues,
                    zebra: this.stZebra,
                    hideEmpty: this.stHideEmpty,
                    density: this.stDensity,
                } as DynamicPivotConfig,
            },
        };
    }

    private readData(): boolean {
        const query = this.inject?.query || [];
        const values = this.inject?.data?.values || [];
        this.fontFamily = this.inject?.styles?.fontFamily || 'inherit';
        this.fontColor = this.inject?.styles?.fontColor || '#455a64';

        this.dims = [];
        this.metrics = [];
        query.forEach((col: any, index: number) => {
            const id = String(index);
            const label = col?.display_name?.default || String(index);
            if (col?.column_type === 'numeric') {
                const aggList = Array.isArray(col.aggregation_type) ? col.aggregation_type : [];
                const agg = aggList.find((a: any) => a.selected)?.value;
                const aggOptions = aggList.filter((a: any) => a && typeof a === 'object' && a.value)
                    .map((a: any) => ({ value: a.value, label: a.display_name || a.value }));
                const op = agg === 'min' ? 'min' : agg === 'max' ? 'max' : agg === 'avg' ? 'avg' : 'sum';
                this.metrics.push({ id, label, kind: 'metric', colType: col?.column_type, agg, aggOptions, op });
            } else if (col?.column_type === 'text' || col?.column_type === 'date' || col?.column_type === 'html') {
                this.dims.push({ id, label, kind: 'dim', colType: col?.column_type, op: 'groupConcat' });
            }
        });

        if (this.dims.length === 0 || (this.dims.length + this.metrics.length) < 2) {
            this.message = $localize`:@@dynamicPivotNeedFields:La tabla dinámica necesita al menos una dimensión y una métrica`;
            return false;
        }

        // Every aggregation the field offers can be re-applied over the grouped
        // result rows in view mode; there is no server-aggregation rejection.
        this.rawRows = values.map((row: any[]) => ({
            dimValues: new Map(this.dims.map(d => [d.id, String(row[Number(d.id)] ?? '')])),
            metricValues: new Map(this.metrics.map(m => [m.id, Number(row[Number(m.id)]) || 0])),
        }));
        this.message = '';
        return true;
    }

    private initLayout(): void {
        const saved = extractDynamicPivotConfig(this.inject?.config || {});
        const byId = new Map<string, FieldDef>();
        [...this.dims, ...this.metrics].forEach(f => byId.set(f.id, f));
        const pick = (ids?: string[]) => (ids || []).map(id => byId.get(id)).filter(Boolean) as FieldDef[];

        this.rowFields = pick(saved.rowFields);
        this.colFields = pick(saved.colFields);
        this.valueFields = pick(saved.valueFields);
        const placed = new Set([...this.rowFields, ...this.colFields, ...this.valueFields].map(f => f.id));
        this.palette = [...this.dims, ...this.metrics].filter(f => !placed.has(f.id));

        if (this.rowFields.length === 0 && this.dims.length > 0) {
            this.rowFields = [this.dims[0]];
            this.palette = this.palette.filter(f => f.id !== this.dims[0].id);
        }
        if (this.valueFields.length === 0) {
            this.valueFields = [...this.metrics];
            this.palette = this.palette.filter(f => f.kind !== 'metric');
        }
        // Default expansion state: all levels expanded; saved.expanded lists the
        // collapsed path keys with a '!' prefix (see getConfig).
        this.collapsed = new Set((saved.expanded || [])
            .filter(k => typeof k === 'string' && k.startsWith('!'))
            .map(k => k.slice(1)));

        // Restore runtime operations chosen in view mode (if still derivable).
        if (saved.ops) {
            for (const metric of this.metrics) {
                const op = saved.ops[metric.id];
                if (op && this.allowedOps(metric).includes(op)) metric.op = op;
            }
        }
        this.concatOpts = {};
        for (const [fieldId, opts] of Object.entries(saved.concat || {})) {
            this.concatOpts[fieldId] = { separator: opts?.separator ?? ',', order: opts?.order ?? 'asc', newLine: opts?.newLine ?? false };
        }

        this.layoutReady = true;
        this.rebuild();
    }

    onDragStarted(field: FieldDef): void {
        this.draggingKind = field.kind;
    }

    onDragEnded(): void {
        this.draggingKind = null;
    }

    drop(event: CdkDragDrop<FieldDef[]>, target: 'palette' | 'rows' | 'cols' | 'values'): void {
        const field = event.previousContainer.data[event.previousIndex];
        if (!field) return;
        const allowed = target === 'values' || target === 'palette'
            ? true
            : field.kind === 'dim';
        if (!allowed) return;

        if (event.previousContainer === event.container) {
            moveItemInArray(event.container.data, event.previousIndex, event.currentIndex);
        } else {
            transferArrayItem(event.previousContainer.data, event.container.data, event.previousIndex, event.currentIndex);
        }
        this.rebuild();
    }

    toggle(pathKey: string): void {
        if (this.collapsed.has(pathKey)) this.collapsed.delete(pathKey);
        else this.collapsed.add(pathKey);
        this.rebuild();
    }

    toggleFieldSettings(field: FieldDef, event: Event): void {
        event.stopPropagation();
        this.openFieldId = this.openFieldId === field.id ? null : field.id;
    }

    @HostListener('document:click', ['$event'])
    onDocumentClick(event: Event): void {
        if (this.openFieldId && !(event.target as HTMLElement).closest('.dp-chip-wrap')) {
            this.openFieldId = null;
        }
    }

    @HostListener('document:keydown.escape')
    onEscapeKey(): void {
        this.openFieldId = null;
    }

    /** Field-type icon, same mapping the panel query editor uses for attributes. */
    typeIcon(field: FieldDef): string {
        const icons: Record<string, string> = {
            numeric: 'mdi-numeric',
            date: 'mdi-calendar-text',
            coordinate: 'mdi-map-marker',
            text: 'mdi-alphabetical',
            html: 'mdi-language-html5',
        };
        return icons[field.colType || ''] || '';
    }

    expandAllRows(): void {
        this.collapsed.clear();
        this.rebuild();
    }

    collapseAllRows(): void {
        if (this.rowFields.length === 0) return;
        this.collapsed = new Set(this.distinctInOrder(this.rawRows, this.rowFields[0].id));
        this.rebuild();
    }

    /** Aggregates one metric over a row subset with its runtime operation. */
    private aggregate(rows: typeof this.rawRows, metric: FieldDef): number | null {
        if (rows.length === 0) return null;
        const op = metric.op || (metric.agg === 'min' ? 'min' : metric.agg === 'max' ? 'max' : metric.agg === 'avg' ? 'avg' : 'sum');
        if (op === 'countRows' || op === 'count') return rows.length;
        const vals = rows.map(r => r.metricValues.get(metric.id) ?? 0);
        if (op === 'min') return Math.min(...vals);
        if (op === 'max') return Math.max(...vals);
        if (op === 'avg') return vals.reduce((a, b) => a + b, 0) / vals.length;
        if (op === 'count_distinct') return new Set(vals).size;
        return vals.reduce((a, b) => a + b, 0);   // sum and count re-add the same way
    }

    /**
     * Operations offered for a field in view mode: every aggregation the field
     * itself offers, plus row counting and concatenation. Operations are
     * re-applied over the grouped result rows the query returned.
     */
    allowedOps(metric: FieldDef): string[] {
        if (metric.kind === 'dim') return ['groupConcat'];
        const ops = [...(metric.aggOptions?.length ? metric.aggOptions.map(o => o.value) : [metric.agg || 'sum'])];
        if (!ops.includes('count') && !ops.includes('countRows')) ops.push('countRows');
        if (!ops.includes('groupConcat')) ops.push('groupConcat');
        return ops;
    }

    opLabel(op: string, field?: FieldDef): string {
        // Known aggregations reuse the application's own localized names (aggT*).
        switch (op) {
            case 'sum': return $localize`:@@aggTsum:Suma`;
            case 'avg': return $localize`:@@aggTmean:Media`;
            case 'min': return $localize`:@@aggTmin:Mínimo`;
            case 'max': return $localize`:@@aggTmax:Máximo`;
            case 'count':
            case 'countRows': return $localize`:@@aggTcount:Cuenta Valores`;
            case 'count_distinct': return $localize`:@@aggTcountD:Valores Distintos`;
            case 'groupConcat': return $localize`:@@dynamicPivotOpGroupConcat:Concatenar`;
        }
        // Unknown/custom aggregations keep the name the field already shows elsewhere.
        return field?.aggOptions?.find(o => o.value === op)?.label ?? op;
    }

    onOpChange(metric: FieldDef, op: string): void {
        if (!this.allowedOps(metric).includes(op)) return;
        metric.op = op;
        this.rebuild();
    }

    /** Gets (creating with defaults) the concat settings of a field. */
    concatOpt(fieldId: string): { separator: string; order: string; newLine?: boolean } {
        if (!this.concatOpts[fieldId]) this.concatOpts[fieldId] = { separator: ',', order: 'asc', newLine: false };
        return this.concatOpts[fieldId];
    }

    onConcatSep(field: FieldDef, separator: string): void {
        this.concatOpt(field.id).separator = separator;
        this.rebuild();
    }

    onConcatNewLine(field: FieldDef, checked: boolean): void {
        this.concatOpt(field.id).newLine = checked;
        this.rebuild();
    }

    /** Whether the value column at a flattened position is a concat column. */
    isConcatPosition(index: number): boolean {
        if (!this.valueFields.length) return false;
        const f = this.valueFields[index % this.valueFields.length];
        return f.kind === 'dim' || f.op === 'groupConcat';
    }

    newLineForPosition(index: number): boolean {
        if (!this.valueFields.length) return false;
        const f = this.valueFields[index % this.valueFields.length];
        return !!this.concatOpts[f.id]?.newLine;
    }

    onConcatOrder(field: FieldDef, order: string): void {
        this.concatOpt(field.id).order = order;
        this.rebuild();
    }

    concatOrderLabel(order: string): string {
        switch (order) {
            case 'desc': return $localize`:@@dynamicPivotOrderDesc:Descendente`;
            case 'none': return $localize`:@@dynamicPivotOrderNone:Aparición`;
            default: return $localize`:@@dynamicPivotOrderAsc:Ascendente`;
        }
    }

    /** GROUP_CONCAT-style cell: every value of the field in the group (duplicates included), ordered and joined with the configured separator. */
    private concatCell(rows: typeof this.rawRows, field: FieldDef): string | null {
        if (rows.length === 0) return null;
        const opts = this.concatOpt(field.id);
        const separator = opts.newLine ? '\n' : (opts.separator ?? ',');
        let parts: string[];
        if (field.kind === 'dim') {
            parts = rows.map(r => r.dimValues.get(field.id) ?? '');
            if (opts.order === 'asc') parts.sort((a, b) => a.localeCompare(b, this.appLocale()));
            else if (opts.order === 'desc') parts.sort((a, b) => b.localeCompare(a, this.appLocale()));
        } else {
            const nums = rows.map(r => r.metricValues.get(field.id) ?? 0);
            if (opts.order === 'asc') nums.sort((a, b) => a - b);
            else if (opts.order === 'desc') nums.sort((a, b) => b - a);
            parts = nums.map(n => this.format(n));
        }
        return parts.join(separator);
    }

    /** Distinct values of a dimension in encounter order, optionally sorted. */
    private sortedDistinct(rows: typeof this.rawRows, fieldId: string, mode: string): string[] {
        const values = this.distinctInOrder(rows, fieldId);
        if (mode === 'labelAsc') return [...values].sort((a, b) => a.localeCompare(b, this.appLocale()));
        if (mode === 'labelDesc') return [...values].sort((a, b) => b.localeCompare(a, this.appLocale()));
        if (mode === 'totalDesc' || mode === 'totalAsc') {
            const metric = this.valueFields.find(f => f.kind === 'metric' && f.op !== 'groupConcat');
            if (!metric) return values;
            const totalFor = (v: string) =>
                this.aggregate(rows.filter(r => r.dimValues.get(fieldId) === v), metric) ?? -Infinity;
            return [...values].sort((a, b) => mode === 'totalDesc' ? totalFor(b) - totalFor(a) : totalFor(a) - totalFor(b));
        }
        return values;
    }

    private distinctInOrder(rows: typeof this.rawRows, fieldId: string): string[] {
        const seen: string[] = [];
        for (const r of rows) {
            const v = r.dimValues.get(fieldId) ?? '';
            if (!seen.includes(v)) seen.push(v);
        }
        return seen;
    }

    private rebuild(): void {
        this.headerRows = [];
        this.displayRows = [];
        this.grandValues = [];
        this.grandTotal = null;
        this.showTotalColumn = false;
        if (this.valueFields.length === 0 || this.rowFields.length === 0) return;

        // Denominators for the percent format: each metric summed over all rows.
        this.grandByField = new Map();
        for (const f of this.valueFields) {
            if (f.kind === 'metric') this.grandByField.set(f.id, this.aggregate(this.rawRows, { ...f, op: 'sum' }));
        }

        const firstMetric = this.valueFields.find(f => f.kind === 'metric' && f.op !== 'groupConcat');
        this.showTotalColumn = this.colFields.length > 0 && !!firstMetric && this.stShowRowTotals;
        const rowTotal = (rows: typeof this.rawRows) => firstMetric ? this.aggregate(rows, firstMetric) : null;

        // Column leaves: distinct tuples of the column dimensions, encounter order.
        let leaves: string[][] = [[]];
        for (const dim of this.colFields) {
            const next: string[][] = [];
            for (const prefix of leaves) {
                const subset = this.rawRows.filter(r => prefix.every((v, i) => r.dimValues.get(this.colFields[i].id) === v));
                for (const v of this.sortedDistinct(subset, dim.id, this.stColSort)) next.push([...prefix, v]);
            }
            leaves = next.length ? next : [[]];
        }
        const colLeavesFinal = this.colFields.length ? leaves : [[]];

        // Header: one row per column-dimension level, then the metric row.
        if (this.colFields.length > 0) {
            for (let level = 0; level < this.colFields.length; level++) {
                const groups = new Map<string, number>();
                for (const leaf of colLeavesFinal) {
                    const key = leaf.slice(0, level + 1).join('␟');
                    groups.set(key, (groups.get(key) || 0) + this.valueFields.length);
                }
                const seen = new Set<string>();
                const row: { id: string; label: string; labelHtml: string; colspan: number }[] = [];
                for (const leaf of colLeavesFinal) {
                    const key = leaf.slice(0, level + 1).join('␟');
                    if (seen.has(key)) continue;
                    seen.add(key);
                    // HTML fields render as HTML in headers; other types stay escaped text.
                    const labelHtml = this.colFields[level].colType === 'html' ? leaf[level] : this.escapeHtml(leaf[level]);
                    row.push({ id: key, label: leaf[level], labelHtml, colspan: groups.get(key) || 1 });
                }
                this.headerRows.push(row);
            }
        }
        this.headerRows.push(colLeavesFinal.flatMap(leaf =>
            this.valueFields.map(m => ({ id: leaf.join('␟') + '|' + m.id, label: m.label, labelHtml: this.escapeHtml(m.label), colspan: 1 }))));

        const valuesFor = (subset: typeof this.rawRows): (number | string | null)[] => {
            const out: (number | string | null)[] = [];
            for (const leaf of colLeavesFinal) {
                for (const metric of this.valueFields) {
                    const filtered = this.colFields.length
                        ? subset.filter(r => leaf.every((v, i) => r.dimValues.get(this.colFields[i].id) === v))
                        : subset;
                    out.push(metric.kind === 'dim' || metric.op === 'groupConcat' ? this.concatCell(filtered, metric) : this.aggregate(filtered, metric));
                }
            }
            return out;
        };

        const buildRows = (rows: typeof this.rawRows, level: number, path: string[]): void => {
            if (level >= this.rowFields.length) return;
            const dim = this.rowFields[level];
            const isLastLevel = level === this.rowFields.length - 1;
            for (const value of this.sortedDistinct(rows, dim.id, this.stRowSort)) {
                const subset = rows.filter(r => r.dimValues.get(dim.id) === value);
                const childPath = [...path, value];
                const pathKey = childPath.join('␟');
                const label = childPath.join(' › ');
                // HTML dimensions render as HTML in row headers; other types stay escaped.
                const labelHtml = childPath.map((v, i) =>
                    this.rowFields[i].colType === 'html' ? v : this.escapeHtml(v)).join(' › ');
                this.displayRows.push({
                    label,
                    labelHtml,
                    level,
                    isSubtotal: !isLastLevel,
                    pathKey,
                    expandable: !isLastLevel,
                    values: valuesFor(subset),
                    total: this.colFields.length ? rowTotal(subset) : null,
                });
                if (!isLastLevel && !this.collapsed.has(pathKey)) {
                    buildRows(subset, level + 1, childPath);
                }
            }
        };
        buildRows(this.rawRows, 0, []);

        if (this.stHideEmpty) {
            this.displayRows = this.displayRows.filter(r =>
                r.values.some(v => v !== null && v !== '') || r.total !== null);
        }

        this.grandValues = valuesFor(this.rawRows);
        // No totals row cells for concat fields: a concatenation has no total.
        this.grandValues = this.grandValues.map((v, i) => {
            const f = this.valueFields[i % this.valueFields.length];
            return (f.kind === 'dim' || f.op === 'groupConcat') ? null : v;
        });
        this.grandTotal = this.colFields.length ? rowTotal(this.rawRows) : null;
    }

    format(value: number | string | null): string {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string') return value;
        return value.toLocaleString(this.appLocale(), { maximumFractionDigits: this.stDecimals });
    }

    /** Plain number, or share of the metric grand total in percent format mode. */
    formatCellValue(value: number, field?: FieldDef): string {
        if (this.stValueFormat === 'percent' && field && (field.op === 'sum' || field.op === 'count' || field.op === 'countRows')) {
            const denom = this.grandByField.get(field.id);
            if (denom) {
                const pct = (value / denom) * 100;
                return pct.toLocaleString(this.appLocale(), { minimumFractionDigits: this.stDecimals, maximumFractionDigits: this.stDecimals }) + '%';
            }
        }
        return this.format(value);
    }

    formatTotal(value: number | null): string {
        if (value === null || value === undefined) return '';
        const f = this.valueFields.find(x => x.kind === 'metric' && x.op !== 'groupConcat');
        return this.formatCellValue(value, f);
    }

    cellTitle(value: number | string | null): string | null {
        return typeof value === 'string' && value ? value : null;
    }

    /**
     * HTML for a value cell. Concat separators are inserted raw (they may be
     * markup such as <li>), while the concatenated values are escaped.
     */
    cellHtml(value: number | string | null, index: number): string {
        if (value === null || value === undefined) return '';
        if (typeof value !== 'string') return this.formatCellValue(value, this.valueFields[index % this.valueFields.length]);
        if (!this.isConcatPosition(index)) return this.escapeHtml(value);
        const field = this.valueFields[index % this.valueFields.length];
        const opts = this.concatOpts[field.id];
        const separator = opts?.newLine ? '\n' : (opts?.separator ?? ',');
        if (!separator) return this.escapeHtml(value);
        // Values of HTML fields render as HTML; other types stay escaped text.
        const escapePart = (p: string) => field.colType === 'html' ? p : this.escapeHtml(p);
        return value.split(separator).map(escapePart).join(separator);
    }

    private escapeHtml(text: string): string {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    private appLocale(): string {
        const locale = ($localize as any)?.locale;
        return locale || 'es';
    }
}
