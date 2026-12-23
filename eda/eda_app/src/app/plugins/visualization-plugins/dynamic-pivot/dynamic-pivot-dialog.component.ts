import { Component, Input, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ColorPickerModule } from 'primeng/colorpicker';
import { DropdownModule } from 'primeng/dropdown';
import { InputSwitchModule } from 'primeng/inputswitch';
import { InputTextModule } from 'primeng/inputtext';
import { EdaDialog2Component, EdaDialogCloseEvent } from '@eda/shared/components/shared-components.index';
import { DEFAULT_PANEL_COLOR } from '@eda/configs/customizable/customizable_merged';
import { StyleProviderService } from '@eda/services/service.index';
import { take } from 'rxjs';
import { DynamicPivotComponent, DynamicPivotConfig, extractDynamicPivotConfig } from './dynamic-pivot.component';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Properties dialog for the dynamic pivot visualization plugin, opened
 * through the generic plugin dialog host. Same layout as the KPI combined
 * properties dialog: live preview on the left, collapsible settings sections
 * on the right. Every change rebinds the preview immediately. Apply returns
 * the full pivot config (layout included) under plugin.dynamicPivot.
 */
@Component({
    standalone: true,
    selector: 'dynamic-pivot-viz-dialog',
    templateUrl: './dynamic-pivot-dialog.component.html',
    styleUrls: ['./dynamic-pivot-dialog.component.css'],
    imports: [
        CommonModule,
        FormsModule,
        EdaDialog2Component,
        DynamicPivotComponent,
        ColorPickerModule,
        DropdownModule,
        InputSwitchModule,
        InputTextModule,
    ],
})
export class DynamicPivotDialogComponent implements OnInit, OnDestroy {
    @Input() controller: any;

    public title = $localize`:@@dynamicPivotDialogTitle:Propiedades de la tabla dinámica`;
    public form: DynamicPivotConfig = DynamicPivotComponent.voidConfig();

    public fontOptions: any[] = [
        { label: $localize`:@@dynamicPivotPanelFont:Fuente del panel`, value: '' },
        { label: 'Questrial', value: 'Questrial, sans-serif' },
        { label: 'Montserrat', value: 'Montserrat, sans-serif' },
        { label: 'League Spartan', value: 'League Spartan, sans-serif' },
        { label: 'Arial', value: 'Arial, sans-serif' },
        { label: 'Georgia', value: 'Georgia, serif' },
        { label: 'Verdana', value: 'Verdana, sans-serif' },
        { label: 'Courier New', value: 'Courier New, monospace' },
    ];

    public valueFormatOptions: any[] = [
        { label: $localize`:@@dynamicPivotFormatNumber:Número`, value: 'number' },
        { label: $localize`:@@dynamicPivotFormatPercent:Porcentaje del total`, value: 'percent' },
    ];
    public alignOptions: any[] = [
        { label: $localize`:@@dynamicPivotAlignRight:Derecha`, value: 'right' },
        { label: $localize`:@@dynamicPivotAlignCenter:Centro`, value: 'center' },
        { label: $localize`:@@dynamicPivotAlignLeft:Izquierda`, value: 'left' },
    ];
    public densityOptions: any[] = [
        { label: $localize`:@@dynamicPivotDensityNormal:Normal`, value: 'normal' },
        { label: $localize`:@@dynamicPivotDensityCompact:Compacta`, value: 'compact' },
    ];
    public sortOptions: any[] = [
        { label: $localize`:@@dynamicPivotSortNone:Ninguna`, value: 'none' },
        { label: $localize`:@@dynamicPivotOrderAsc:Ascendente`, value: 'labelAsc' },
        { label: $localize`:@@dynamicPivotOrderDesc:Descendente`, value: 'labelDesc' },
        { label: $localize`:@@dynamicPivotSortTotalDesc:Por total (mayor primero)`, value: 'totalDesc' },
        { label: $localize`:@@dynamicPivotSortTotalAsc:Por total (menor primero)`, value: 'totalAsc' },
    ];

    public expanded = { colors: true, text: true, options: false, sorting: false };
    private previewSource: { palette: string[]; styles: any };
    public previewInject: VisualizationInject;

    constructor(private styleProvider: StyleProviderService) { }

    ngOnInit(): void {
        const saved = extractDynamicPivotConfig(this.controller?.params?.panelChart?.config?.getConfig?.() || {});
        this.form = { ...DynamicPivotComponent.voidConfig(), ...saved };
        // Show the effectively applied colors (empty means "keep the default",
        // which the color picker would render as red).
        let panelBackground = DEFAULT_PANEL_COLOR || '#ffffff';
        this.styleProvider.panelColor.pipe(take(1)).subscribe(color => { if (color) panelBackground = color; });
        if (!this.form.backgroundColor) this.form.backgroundColor = panelBackground;
        if (!this.form.headerColor) this.form.headerColor = '#f1f5f9';
        if (!this.form.subtotalColor) this.form.subtotalColor = '#f1f5f9';
        if (!this.form.totalColor) this.form.totalColor = '#e8eef5';
        if (!this.form.borderColor) this.form.borderColor = '#e2e8f0';
        const source = this.controller?.params?.instance?.inject;
        this.previewSource = {
            palette: source?.palette || [],
            styles: source?.styles || { fontFamily: 'inherit', fontSize: 12, fontColor: '#455a64' },
        };
        if (!this.form.fontColor) this.form.fontColor = this.previewSource.styles?.fontColor || '#455a64';
        this.syncPreview();
    }

    ngOnDestroy(): void { /* preview is destroyed with the dialog component */ }

    /** Any control change rebinds the preview inject, so the preview repaints immediately. */
    public syncPreview(): void {
        const props = this.controller?.params?.panelChart;
        this.previewInject = {
            data: props?.data,
            query: props?.query,
            config: { plugin: { dynamicPivot: { ...this.form } } },
            chartType: props?.chartType,
            edaChart: props?.edaChart,
            palette: this.previewSource.palette,
            styles: this.previewSource.styles,
            dimensions: { width: 900, height: 600 },
            linkedDashboardProps: props?.linkedDashboardProps,
        };
    }

    public toggleSection(section: keyof typeof this.expanded): void {
        this.expanded[section] = !this.expanded[section];
    }

    public resetColorsSection(): void {
        this.form.backgroundColor = '';
        this.form.headerColor = '';
        this.form.subtotalColor = '';
        this.form.totalColor = '';
        this.form.borderColor = '';
        this.syncPreview();
    }

    apply(): void {
        // The core merges this partial into output.config; nesting under
        // plugin.dynamicPivot keeps the plugin keys away from core config keys.
        this.controller?.close(EdaDialogCloseEvent.UPDATE, { plugin: { dynamicPivot: { ...this.form } } });
    }

    close(): void {
        this.controller?.close(EdaDialogCloseEvent.NONE);
    }
}
