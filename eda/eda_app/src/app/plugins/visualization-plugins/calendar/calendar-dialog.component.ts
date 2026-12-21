import { Component, Input, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ColorPickerModule } from 'primeng/colorpicker';
import { DropdownModule } from 'primeng/dropdown';
import { InputSwitchModule } from 'primeng/inputswitch';
import { InputTextModule } from 'primeng/inputtext';
import { EdaDialog2Component, EdaDialogCloseEvent } from '@eda/shared/components/shared-components.index';
import { ChartsPalettes } from '@eda/configs/customizable/customizable_merged';
import { CalendarComponent, CalendarConfig, extractCalendarConfig } from './calendar.component';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Config dialog for the calendar visualization plugin, opened through the
 * generic plugin dialog host. Same layout as the KPI combined properties
 * dialog: live preview on the left, collapsible settings sections on the
 * right. Every change rebinds the preview immediately. Apply returns the
 * config as a partial that the core merges into the persisted panel config.
 */
@Component({
    standalone: true,
    selector: 'calendar-viz-dialog',
    templateUrl: './calendar-dialog.component.html',
    styleUrls: ['./calendar-dialog.component.css'],
    imports: [
        CommonModule,
        FormsModule,
        EdaDialog2Component,
        CalendarComponent,
        ColorPickerModule,
        DropdownModule,
        InputSwitchModule,
        InputTextModule,
    ],
})
export class CalendarDialogComponent implements OnInit, OnDestroy {
    @Input() controller: any;

    public title = $localize`:@@calendarDialogTitle:Propiedades del calendario`;
    public form: CalendarConfig = CalendarComponent.voidConfig();

    public paletteOptions: any[] = [
        { label: $localize`:@@calendarSchemeReport:Paleta del informe`, value: 'report' },
        ...ChartsPalettes.map(p => ({ label: p.name, value: p.name })),
        { label: $localize`:@@calendarCustomPalette:Personalizada`, value: 'custom' },
    ];
    public weekStartOptions: any[] = [
        { label: $localize`:@@calendarMonday:Lunes`, value: 'mon' },
        { label: $localize`:@@calendarSunday:Domingo`, value: 'sun' },
    ];
    public yearLayoutOptions: any[] = [
        { label: $localize`:@@calendarYearRows:Un año por línea`, value: 'rows' },
        { label: $localize`:@@calendarYearColumns:Años en columnas`, value: 'columns' },
    ];

    public expanded = { colors: true, layout: true, labels: false, scale: false };
    private previewSource: { palette: string[]; styles: any };
    public previewInject: VisualizationInject;

    ngOnInit(): void {
        const saved = extractCalendarConfig(this.controller?.params?.panelChart?.config?.getConfig?.() || {});
        this.form = { ...CalendarComponent.voidConfig(), ...saved };
        delete (this.form as any).scheme;
        const source = this.controller?.params?.instance?.inject;
        this.previewSource = {
            palette: source?.palette || [],
            styles: source?.styles || { fontFamily: 'inherit', fontSize: 12, fontColor: '#455a64' },
        };
        this.syncPreview();
    }

    ngOnDestroy(): void { /* preview is destroyed with the dialog component */ }

    /** Band slider is percent (0-100); the config stores a 0-1 fraction. */
    get bandPercent(): number {
        return Math.round((this.form.band ?? 0.5) * 100);
    }

    set bandPercent(value: number) {
        this.form.band = Math.max(0, Math.min(100, value)) / 100;
        this.syncPreview();
    }

    /** Any control change rebinds the preview inject, so the preview repaints immediately. */
    public syncPreview(): void {
        const props = this.controller?.params?.panelChart;
        const colors = this.resolveColors();
        this.previewInject = {
            data: props?.data,
            query: props?.query,
            config: { ...this.form, startColor: colors.start, endColor: colors.end },
            chartType: props?.chartType,
            edaChart: props?.edaChart,
            palette: this.previewSource.palette,
            styles: this.previewSource.styles,
            dimensions: { width: 900, height: 600 },
            linkedDashboardProps: props?.linkedDashboardProps,
        };
    }

    /** Applying a palette takes its first and second colors directly. */
    public onPaletteSelected(): void {
        if (this.form.palette === 'custom' || !this.form.palette) return;
        const colors = this.form.palette === 'report'
            ? (this.previewSource.palette || [])
            : ((ChartsPalettes.find(p => p.name === this.form.palette) || {}).paleta || []);
        if (colors.length >= 2) {
            this.form.startColor = colors[0];
            this.form.endColor = colors[1];
        }
        this.syncPreview();
    }

    /** Manual pickers switch the select to the custom option but keep both colors. */
    public onColorChanged(): void {
        if (this.form.startColor && this.form.endColor) this.form.palette = 'custom';
        this.syncPreview();
    }

    public toggleSection(section: keyof typeof this.expanded): void {
        this.expanded[section] = !this.expanded[section];
    }

    public resetColorsSection(): void {
        this.form.palette = 'report';
        this.form.startColor = null;
        this.form.endColor = null;
        this.form.backgroundColor = '';
        const colors = this.resolveColors();
        this.form.startColor = colors.start;
        this.form.endColor = colors.end;
        this.syncPreview();
    }

    private resolveColors(): { start: string; end: string } {
        if (this.form.startColor && this.form.endColor) {
            return { start: this.form.startColor, end: this.form.endColor };
        }
        const colors = this.form.palette === 'report'
            ? (this.previewSource.palette || [])
            : ((ChartsPalettes.find(p => p.name === this.form.palette) || {}).paleta || []);
        if (colors.length >= 2) return { start: colors[0], end: colors[1] };
        return { start: '#f7f7f2', end: '#b4bc32' };
    }

    apply(): void {
        // Persist the resolved colors so the panel keeps them even if the
        // report palette changes later.
        const colors = this.resolveColors();
        // The core merges this partial into output.config; nesting under
        // plugin.calendar keeps the plugin keys away from core config keys.
        this.controller?.close(EdaDialogCloseEvent.UPDATE, { plugin: { calendar: { ...this.form, startColor: colors.start, endColor: colors.end } } });
    }

    close(): void {
        this.controller?.close(EdaDialogCloseEvent.NONE);
    }
}
