import {
    Component,
    ElementRef,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    SimpleChanges,
    ViewEncapsulation,
} from '@angular/core';
import {
    FormStyle,
    getLocaleDayNames,
    getLocaleMonthNames,
    TranslationWidth,
} from '@angular/common';
import * as d3 from 'd3';
import { ChartsPalettes } from '@eda/configs/customizable/customizable_merged';
import { ChartUtilsService } from '@eda/services/service.index';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Configuration persisted in panel.content.query.output.config. voidConfig()
 * returns the defaults; the dialog returns a partial that the core merges.
 */
export interface CalendarConfig {
    palette?: string;           // 'report' | 'custom' | an SDA palette name
    startColor?: string;        // color for the minimum value (palette[0] when a palette is applied)
    endColor?: string;          // color for the maximum value (palette[1] when a palette is applied)
    yearLayout?: 'rows' | 'columns'; // rows = one year per line (default), columns = years side by side
    monthGap?: boolean;         // true = month-aligned columns with a separator column (default);
                                // false = continuous weeks across the year (GitHub style)
    yearLabelSize?: number;
    monthLabelSize?: number;
    weekdayLabelSize?: number;
    cellSize?: number | null;   // null = auto-fit to the panel width
    gap?: number;
    band?: number;              // 0..1 cell rounding
    radius?: boolean;           // circle cells
    weekStart?: 'mon' | 'sun';
    showWeekday?: boolean;
    showMonth?: boolean;
    showDayNumber?: boolean;
    labelColor?: string;        // '' keeps the panel font color
    showLegend?: boolean;
    logScale?: boolean;
    emptyColor?: string | null; // days without data; null hides them
    backgroundColor?: string;   // calendar area background; '' keeps the panel default
    decimals?: number;
}

/**
 * Reads the calendar config from a saved panel config. The current shape is
 * `plugin.calendar`; saves from earlier builds kept the calendar keys at the
 * root, which are still accepted as a fallback.
 */
export function extractCalendarConfig(saved: any): Partial<CalendarConfig> {
    const section = saved?.plugin?.calendar;
    if (section && typeof section === 'object') return section;
    if (!saved || typeof saved !== 'object') return {};
    const legacy: Partial<CalendarConfig> = {};
    for (const key of Object.keys(CalendarComponent.voidConfig())) {
        if (key in saved) (legacy as any)[key] = saved[key];
    }
    return legacy;
}

/**
 * D3 heatmap calendar (reference: observablehq.com/@d3/calendar/2): one cell
 * per day, weekday rows, month-aligned columns. Years stack one per line by
 * default (or side by side). Colors ramp from the minimum color to the maximum
 * color; applying an SDA palette takes its first two colors directly. The date
 * column must be aggregated by day (format 'day', values YYYY-MM-DD in every
 * query builder); when it is not, an inline message is shown instead of the
 * calendar (user decision: validation is component-level, not declarative).
 */
@Component({
    standalone: true,
    selector: 'calendar-viz',
    template: `
        <div class="calendar-viz-root" style="width:100%;height:100%;overflow:auto;box-sizing:border-box;"></div>
    `,
    styles: [`
        calendar-viz { display: block; width: 100%; height: 100%; }
    `],
    encapsulation: ViewEncapsulation.Emulated,
})
export class CalendarComponent implements OnInit, OnChanges, OnDestroy {
    @Input() inject: VisualizationInject;

    private root: any;
    private resizeObserver?: ResizeObserver;
    private resizeTimer: any;
    private config: CalendarConfig = {};
    private rows: { date: Date; value: number }[] = [];
    private min = 0;
    private max = 0;

    constructor(private elRef: ElementRef, private chartUtils: ChartUtilsService) { }

    static voidConfig(): CalendarConfig {
        return {
            palette: 'report',
            startColor: null,
            endColor: null,
            yearLayout: 'rows',
            monthGap: true,
            yearLabelSize: 10,
            monthLabelSize: 9,
            weekdayLabelSize: 10,
            cellSize: null,
            gap: 2,
            band: 0.5,
            radius: false,
            weekStart: 'mon',
            showWeekday: true,
            showMonth: true,
            showDayNumber: false,
            labelColor: '',
            showLegend: true,
            logScale: false,
            emptyColor: '#eeeeee',
            backgroundColor: '',
            decimals: 0,
        };
    }

    ngOnInit(): void {
        this.loadConfig();
        this.applyBackgroundColor();
        if (this.readData()) this.render();
        this.resizeObserver = new ResizeObserver(() => {
            clearTimeout(this.resizeTimer);
            this.resizeTimer = setTimeout(() => this.render(), 120);
        });
        this.resizeObserver.observe(this.elRef.nativeElement);
    }

    /** Live preview support: the config dialog rebinds inject on every change. */
    ngOnChanges(changes: SimpleChanges): void {
        const changed = changes['inject'];
        if (changed && !changed.firstChange) {
            this.loadConfig();
            this.applyBackgroundColor();
            if (this.readData()) this.render();
        }
    }

    ngOnDestroy(): void {
        clearTimeout(this.resizeTimer);
        if (this.resizeObserver) this.resizeObserver.disconnect();
        if (this.root) this.root.selectAll('*').remove();
    }

    getConfig(): any {
        // The plugin config lives under output.config.plugin.calendar, away from
        // the core config keys (assignedColors, paletteName, ...).
        return { plugin: { calendar: { ...this.config } } };
    }

    private loadConfig(): void {
        const saved = extractCalendarConfig(this.inject?.config || {});
        this.config = { ...CalendarComponent.voidConfig(), ...saved };
        delete (this.config as any).scheme;   // legacy field from earlier builds
        this.applyPaletteColors();
    }

    /** Background of the calendar area; empty keeps the panel default. */
    private applyBackgroundColor(): void {
        const root = this.elRef.nativeElement.querySelector('.calendar-viz-root');
        if (root) root.style.background = this.config.backgroundColor || '';
    }

    /**
     * Applying a palette takes its first and second colors directly: the first
     * color is the minimum value color, the second one the maximum. Explicit
     * start/end colors (custom pickers) win over the palette preset.
     */
    private applyPaletteColors(): void {
        if (this.config.startColor && this.config.endColor) return;
        const colors = this.paletteColors();
        if (colors.length >= 2) {
            if (!this.config.startColor) this.config.startColor = colors[0];
            if (!this.config.endColor) this.config.endColor = colors[1];
        } else if (colors.length === 1) {
            const single = d3.color(colors[0]);
            if (!this.config.startColor) this.config.startColor = single.brighter(2.2).toString();
            if (!this.config.endColor) this.config.endColor = colors[0];
        }
        if (!this.config.startColor) this.config.startColor = '#f7f7f2';
        if (!this.config.endColor) this.config.endColor = '#b4bc32';
    }

    private paletteColors(): string[] {
        const name = this.config.palette || 'report';
        if (name === 'report') return this.inject?.palette || [];
        const found = ChartsPalettes.find(p => p.name === name);
        return found ? found.paleta : [];
    }

    /** Reads the date+value columns; renders an inline message when invalid. */
    private readData(): boolean {
        const query = this.inject?.query || [];
        const values = this.inject?.data?.values || [];
        const dateIndex = query.findIndex((c: any) => c.column_type === 'date');
        const numericIndex = query.findIndex((c: any) => c.column_type === 'numeric');

        const container = this.elRef.nativeElement.querySelector('.calendar-viz-root');
        const fontColor = this.inject?.styles?.fontColor || '#455a64';
        const fontFamily = this.inject?.styles?.fontFamily || 'inherit';

        if (dateIndex < 0 || numericIndex < 0) {
            this.renderMessage(container, fontFamily, fontColor,
                $localize`:@@calendarNeedColumns:El calendario necesita una columna de fecha y un valor numérico`);
            return false;
        }

        // Alternative: the day-format check lives here (component-level) instead of
        // being a declarative data requirement, as agreed for this pilot.
        if (query[dateIndex]?.format !== 'day') {
            this.renderMessage(container, fontFamily, fontColor,
                $localize`:@@calendarNeedDayDate:El calendario necesita la fecha agregada por día`);
            return false;
        }

        const parse = d3.timeParse('%Y-%m-%d');
        this.rows = values
            .map((row: any[]) => ({ date: parse(String(row[dateIndex] ?? '').slice(0, 10)), value: Number(row[numericIndex]) }))
            .filter(r => r.date instanceof Date && !isNaN(r.date.getTime()) && isFinite(r.value));

        if (this.rows.length === 0) {
            this.renderMessage(container, fontFamily, fontColor,
                $localize`:@@calendarNoValidDates:No hay fechas válidas para el calendario`);
            return false;
        }

        this.min = d3.min(this.rows, r => r.value);
        this.max = d3.max(this.rows, r => r.value);
        return true;
    }

    private renderMessage(container: any, fontFamily: string, fontColor: string, message: string): void {
        if (!container) return;
        container.innerHTML = '';
        const div = document.createElement('div');
        div.style.cssText = 'height:100%;display:flex;align-items:center;justify-content:center;text-align:center;padding:12px;';
        div.style.fontFamily = fontFamily;
        div.style.color = fontColor;
        div.textContent = message;
        container.appendChild(div);
        this.root = null;
    }

    private appLocale(): string {
        // The active UI language of the application ($localize.locale is set by
        // localized builds); falls back to the source language.
        const locale = ($localize as any).locale;
        return locale || 'es';
    }

    private colorScale(): (t: number) => string {
        const stops = this.chartUtils
            .generateRGBColorGradientScaleD3(64, [this.config.startColor, this.config.endColor])
            .map(s => s.color);
        return (t: number) => stops[Math.max(0, Math.min(63, Math.round(t * 63)))];
    }

    /** Normalized 0..1 position of a value on the color ramp (linear or log). */
    private tFor(value: number): number {
        if (this.config.logScale && this.min > 0 && this.max > this.min) {
            return (Math.log10(value) - Math.log10(this.min)) / (Math.log10(this.max) - Math.log10(this.min));
        }
        return (value - this.min) / ((this.max - this.min) || 1);
    }

    private render(): void {
        const container = this.elRef.nativeElement.querySelector('.calendar-viz-root');
        if (!container) return;
        container.innerHTML = '';

        const cfg = this.config;
        const gap = Math.max(0, cfg.gap ?? 2);
        const weekStartIdx = cfg.weekStart === 'sun' ? 0 : 1;
        const locale = this.appLocale();
        const dayNames = getLocaleDayNames(locale, FormStyle.Format, TranslationWidth.Abbreviated) as string[];
        const monthNames = getLocaleMonthNames(locale, FormStyle.Standalone, TranslationWidth.Abbreviated) as string[];
        const fontColor = this.inject?.styles?.fontColor || '#455a64';
        const labelColor = this.config.labelColor || fontColor;
        const fontFamily = this.inject?.styles?.fontFamily || 'inherit';
        const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
        const colorScale = this.colorScale();

        // Group rows by year and lay out month-aligned columns per year.
        const valueByDay = new Map<string, number>();
        for (const row of this.rows) {
            const key = d3.timeFormat('%Y-%m-%d')(row.date);
            valueByDay.set(key, row.value);
        }
        const years = Array.from(new Set(this.rows.map(r => r.date.getFullYear()))).sort((a, b) => a - b);

        const weekdayOf = (d: Date) => (d.getDay() - weekStartIdx + 7) % 7;
        const monthGapEnabled = cfg.monthGap !== false;
        const cellsByYear = years.map(year => {
            const monthCells: { col: number; row: number; date: Date; value: number; month: number }[][] =
                Array.from({ length: 12 }, () => []);
            const emptyByMonth: { col: number; row: number; date: Date; month: number }[][] =
                Array.from({ length: 12 }, () => []);
            const monthColStart = new Array(12).fill(0);
            let totalCols = 0;
            if (monthGapEnabled) {
                // Month-aligned columns, each followed by one empty separator column:
                // months that close their week exactly never touch the next one.
                let colCursor = 0;
                for (const month of d3.range(0, 12)) {
                    const first = new Date(year, month, 1);
                    const daysInMonth = new Date(year, month + 1, 0).getDate();
                    for (let day = 1; day <= daysInMonth; day++) {
                        const date = new Date(year, month, day);
                        const col = Math.floor((day - 1 + weekdayOf(first)) / 7);
                        const row = weekdayOf(date);
                        const value = valueByDay.get(d3.timeFormat('%Y-%m-%d')(date));
                        if (value !== undefined) {
                            monthCells[month].push({ col, row, date, value, month });
                        } else if (cfg.emptyColor) {
                            emptyByMonth[month].push({ col, row, date, month });
                        }
                    }
                    monthColStart[month] = colCursor;
                    // Every month reserves its natural week width (plus one separator
                    // column), so a year line always spans a full year.
                    const weeks = Math.ceil((daysInMonth + weekdayOf(first)) / 7);
                    colCursor += weeks + (month < 11 ? 1 : 0);
                }
                totalCols = colCursor;
            } else {
                // Continuous weeks across the year (GitHub style): months are not
                // aligned to columns and they touch each other.
                const firstDow = weekdayOf(new Date(year, 0, 1));
                for (const month of d3.range(0, 12)) {
                    const first = new Date(year, month, 1);
                    const daysInMonth = new Date(year, month + 1, 0).getDate();
                    const dayOfYear = Math.round((first.getTime() - new Date(year, 0, 1).getTime()) / 86400000);
                    monthColStart[month] = Math.floor((dayOfYear + firstDow) / 7);
                    for (let day = 1; day <= daysInMonth; day++) {
                        const date = new Date(year, month, day);
                        const col = Math.floor((dayOfYear + day - 1 + firstDow) / 7);
                        const row = weekdayOf(date);
                        const value = valueByDay.get(d3.timeFormat('%Y-%m-%d')(date));
                        if (value !== undefined) {
                            monthCells[month].push({ col, row, date, value, month });
                        } else if (cfg.emptyColor) {
                            emptyByMonth[month].push({ col, row, date, month });
                        }
                    }
                }
                const yearDays = Math.round((new Date(year, 11, 31).getTime() - new Date(year, 0, 1).getTime()) / 86400000) + 1;
                totalCols = Math.ceil((yearDays + firstDow) / 7);
            }
            return { year, monthCells, emptyByMonth, monthColStart, totalCols };
        });

        // Cell size: user override or width-first auto-fit (the calendar fills the
        // panel width; extra height from many years scrolls inside the container).
        const hostBox = this.elRef.nativeElement.getBoundingClientRect();
        const observedWidth = hostBox.width || this.inject?.dimensions?.width || 600;
        const weekdayLabelSize = Math.max(6, cfg.weekdayLabelSize ?? 10);
        const monthLabelSize = Math.max(6, cfg.monthLabelSize ?? 9);
        const yearLabelSize = Math.max(6, cfg.yearLabelSize ?? 10);
        const weekdayLabelWidth = cfg.showWeekday
            ? Math.max(12, Math.round(weekdayLabelSize * (observedWidth > 420 ? 2.6 : 1.6)))
            : 4;
        const rowsLayout = (cfg.yearLayout ?? 'rows') !== 'columns';
        // Per-block bands: the year label lives INSIDE its own block (top row) so it
        // can never overlap the month labels of the previous year line.
        const yearLabelRow = yearLabelSize + 4;
        const availableWidth = Math.max(40, observedWidth - weekdayLabelWidth - 8);
        const maxCols = d3.max(cellsByYear, y => y.totalCols) || 1;
        const blockGapX = Math.max(gap, 3);
        const blockGapY = 10;
        let fitWidth: number;
        if (rowsLayout) {
            fitWidth = availableWidth / maxCols;
        } else {
            fitWidth = (availableWidth - blockGapX * (years.length - 1)) / (years.length * maxCols);
        }
        const autoCell = Math.max(2, Math.floor(fitWidth) - gap);
        const cell = Math.max(2, cfg.cellSize ?? autoCell);
        const cellStep = cell + gap;
        // Month labels: horizontal when there is room per column, rotated (drawn
        // downwards, below the grid) otherwise. In continuous-weeks mode (GitHub
        // style) month starts are ~4 columns apart, so labels are always horizontal.
        const horizontalMonthLabels = cellStep >= 11 || !monthGapEnabled;
        const blockMonthBand = cfg.showMonth
            ? (horizontalMonthLabels ? monthLabelSize + 5 : Math.round(monthLabelSize * 2.4) + 4)
            : 4;
        const blockHeight = yearLabelRow + 7 * cellStep + blockMonthBand;

        let svgWidth: number, svgHeight: number;
        if (rowsLayout) {
            svgWidth = weekdayLabelWidth + maxCols * cellStep + 8;
            svgHeight = yearLabelRow + years.length * blockHeight + (years.length - 1) * blockGapY + 4;
        } else {
            svgWidth = weekdayLabelWidth + cellsByYear.reduce((sum, y) => sum + y.totalCols * cellStep + blockGapX, -blockGapX) + 8;
            svgHeight = yearLabelRow + blockHeight + 4;
        }

        const svg = d3.select(container)
            .append('svg')
            .attr('width', svgWidth)
            .attr('height', svgHeight)
            .style('font-family', fontFamily)
            // Always centered in the panel: equal space left and right.
            .style('display', 'block')
            .style('margin', '0 auto');
        this.root = svg;

        // Legend (top-right): gradient of the value domain with min/max labels.
        if (cfg.showLegend && this.max !== this.min) {
            const defs = svg.append('defs');
            const gradientStops = d3.range(0, 1.01, 0.1)
                .map(t => `<stop offset="${t * 100}%" stop-color="${colorScale(t)}"/>`).join('');
            defs.html(`<linearGradient id="calendarLegendGradient">${gradientStops}</linearGradient>`);
            const legendGroup = svg.append('g').attr('transform', `translate(${svgWidth - 8 - 130}, 2)`);
            legendGroup.append('rect').attr('width', 90).attr('height', 10).attr('rx', 2)
                .attr('fill', 'url(#calendarLegendGradient)');
            legendGroup.append('text').attr('x', 94).attr('y', 9).attr('font-size', 9).attr('fill', labelColor)
                .text(this.formatValue(this.min));
            legendGroup.append('text').attr('x', 0).attr('y', -2).attr('font-size', 9).attr('fill', labelColor)
                .attr('text-anchor', 'end').attr('transform', 'translate(-6, 11)')
                .text(this.formatValue(this.max));
        }

        // Shared weekday labels column (left) — only for the columns layout; the
        // rows layout draws its own labels next to every year line.
        if (cfg.showWeekday && cellStep >= 6 && !rowsLayout) {
            d3.range(0, 7).forEach(j => {
                const dayIdx = (j + weekStartIdx) % 7;
                svg.append('text')
                    .attr('x', weekdayLabelWidth - 2)
                    .attr('y', yearLabelRow + j * cellStep + cell / 2 + 3)
                    .attr('text-anchor', 'end')
                    .attr('font-size', Math.min(weekdayLabelSize, cellStep - 1))
                    .attr('fill', labelColor)
                    .text(dayNames[dayIdx].slice(0, cellStep >= 10 ? 3 : 1));
            });
        }

        // One block per year: vertically stacked lines (default) or side by side.
        for (let i = 0; i < cellsByYear.length; i++) {
            const yearBlock = cellsByYear[i];
            const blockY = rowsLayout ? yearLabelRow + i * (blockHeight + blockGapY) : yearLabelRow;
            const blockGroup = svg.append('g').attr('transform', `translate(${weekdayLabelWidth}, ${blockY})`);

            if (cfg.showWeekday && cellStep >= 6 && rowsLayout) {
                d3.range(0, 7).forEach(j => {
                    const dayIdx = (j + weekStartIdx) % 7;
                    blockGroup.append('text')
                        .attr('x', -2)
                        .attr('y', yearLabelRow + j * cellStep + cell / 2 + 3)
                        .attr('text-anchor', 'end')
                        .attr('font-size', Math.min(weekdayLabelSize, cellStep - 1))
                        .attr('fill', labelColor)
                        .text(dayNames[dayIdx].slice(0, cellStep >= 10 ? 3 : 1));
                });
            }

            // Year label: inside its own block, on the top row.
            blockGroup.append('text')
                .attr('x', 0)
                .attr('y', yearLabelSize + 1)
                .attr('font-size', yearLabelSize)
                .attr('font-weight', '600')
                .attr('fill', labelColor)
                .text(yearBlock.year);

            const cellShapes = blockGroup.append('g');
            for (const month of d3.range(0, 12)) {
                for (const empty of yearBlock.emptyByMonth[month]) {
                    const x = yearBlock.monthColStart[empty.month] * cellStep + empty.col * cellStep;
                    cellShapes.append('rect')
                        .attr('x', x).attr('y', yearLabelRow + empty.row * cellStep)
                        .attr('width', cell).attr('height', cell)
                        .attr('rx', cfg.radius ? cell / 2 : (cfg.band ?? 0.5) * cell)
                        .attr('ry', cfg.radius ? cell / 2 : (cfg.band ?? 0.5) * cell)
                        .attr('fill', cfg.emptyColor);
                }
                for (const c of yearBlock.monthCells[month]) {
                    const x = yearBlock.monthColStart[c.month] * cellStep + c.col * cellStep;
                    const y = yearLabelRow + c.row * cellStep;
                    const rx = cfg.radius ? cell / 2 : (cfg.band ?? 0.5) * cell;
                    const shape = cellShapes.append('rect')
                        .attr('x', x).attr('y', y)
                        .attr('width', cell).attr('height', cell)
                        .attr('rx', rx).attr('ry', rx)
                        .attr('fill', colorScale(this.tFor(c.value)));
                    shape.append('title').text(`${dateFormat.format(c.date)} — ${this.formatValue(c.value)}`);
                    if (cfg.showDayNumber && cell >= 11) {
                        blockGroup.append('text')
                            .attr('x', x + cell / 2)
                            .attr('y', y + cell / 2 + 3)
                            .attr('text-anchor', 'middle')
                            .attr('font-size', Math.min(8, cell - 4))
                            .attr('fill', this.readableTextColor(colorScale(this.tFor(c.value))))
                            .attr('pointer-events', 'none')
                            .text(c.date.getDate());
                    }
                }
            }

            // Month labels along the bottom of the block (x axis, at each month's
            // first column); rotated labels are drawn downwards, out of the grid.
            if (cfg.showMonth) {
                for (const month of d3.range(0, 12)) {
                    const x = yearBlock.monthColStart[month] * cellStep;
                    const label = monthNames[month];
                    if (horizontalMonthLabels) {
                        blockGroup.append('text')
                            .attr('x', x + cell / 2)
                            .attr('y', yearLabelRow + 7 * cellStep + monthLabelSize + 2)
                            .attr('text-anchor', 'start')
                            .attr('font-size', monthLabelSize)
                            .attr('fill', labelColor)
                            .text(label);
                    } else {
                        blockGroup.append('text')
                            .attr('transform', `translate(${x + cell / 2 + 3}, ${yearLabelRow + 7 * cellStep + 2}) rotate(90)`)
                            .attr('text-anchor', 'start')
                            .attr('font-size', monthLabelSize)
                            .attr('fill', labelColor)
                            .text(label);
                    }
                }
            }
        }
    }

    private formatValue(value: number): string {
        const decimals = Math.max(0, Math.min(4, this.config.decimals ?? 0));
        return value.toLocaleString(this.appLocale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }

    private readableTextColor(background: string): string {
        const color = d3.rgb(background);
        const luminance = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
        return luminance > 140 ? '#455a64' : '#ffffff';
    }
}
