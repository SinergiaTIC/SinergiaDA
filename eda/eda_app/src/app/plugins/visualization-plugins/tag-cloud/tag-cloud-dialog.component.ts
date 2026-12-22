import { Component, Input, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ColorPickerModule } from 'primeng/colorpicker';
import { DropdownModule } from 'primeng/dropdown';
import { InputSwitchModule } from 'primeng/inputswitch';
import { InputTextModule } from 'primeng/inputtext';
import { EdaDialog2Component, EdaDialogCloseEvent } from '@eda/shared/components/shared-components.index';
import { ChartsPalettes } from '@eda/configs/customizable/customizable_merged';
import { TagCloudComponent, TagCloudConfig, extractTagCloudConfig } from './tag-cloud.component';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Config dialog for the tag cloud visualization plugin, opened through the
 * generic plugin dialog host. Same layout as the KPI combined properties
 * dialog: live preview on the left, collapsible settings sections on the
 * right. Every change rebinds the preview immediately. Apply returns the
 * config under plugin.tagCloud, which the core merges into the panel config.
 */
@Component({
    standalone: true,
    selector: 'tag-cloud-viz-dialog',
    templateUrl: './tag-cloud-dialog.component.html',
    styleUrls: ['./tag-cloud-dialog.component.css'],
    imports: [
        CommonModule,
        FormsModule,
        EdaDialog2Component,
        TagCloudComponent,
        ColorPickerModule,
        DropdownModule,
        InputSwitchModule,
        InputTextModule,
    ],
})
export class TagCloudDialogComponent implements OnInit, OnDestroy {
    @Input() controller: any;

    public title = $localize`:@@tagCloudDialogTitle:Propiedades de la nube de etiquetas`;
    public form: TagCloudConfig = TagCloudComponent.voidConfig();

    public paletteOptions: any[] = [
        { label: $localize`:@@calendarSchemeReport:Paleta del informe`, value: 'report' },
        ...ChartsPalettes.map(p => ({ label: p.name, value: p.name })),
    ];
    public rotationOptions: any[] = [
        { label: $localize`:@@tagCloudRotationNone:Sin rotación`, value: 'none' },
        { label: $localize`:@@tagCloudRotationRandom:Aleatoria`, value: 'random' },
        { label: $localize`:@@tagCloudRotationVertical:Vertical`, value: 'vertical' },
    ];
    public orderingOptions: any[] = [
        { label: $localize`:@@tagCloudOrderingWeight:Por peso`, value: 'weight' },
        { label: $localize`:@@tagCloudOrderingName:Alfabético`, value: 'name' },
    ];
    public fontOptions: any[] = [
        { label: $localize`:@@tagCloudPanelFont:Fuente del panel`, value: '' },
        { label: 'Questrial', value: 'Questrial, sans-serif' },
        { label: 'Montserrat', value: 'Montserrat, sans-serif' },
        { label: 'League Spartan', value: 'League Spartan, sans-serif' },
        { label: 'Arial', value: 'Arial, sans-serif' },
        { label: 'Georgia', value: 'Georgia, serif' },
        { label: 'Verdana', value: 'Verdana, sans-serif' },
        { label: 'Courier New', value: 'Courier New, monospace' },
    ];

    public expanded = { colors: true, text: true, layout: false };
    private previewSource: { palette: string[]; styles: any };
    public previewInject: VisualizationInject;

    ngOnInit(): void {
        const saved = extractTagCloudConfig(this.controller?.params?.panelChart?.config?.getConfig?.() || {});
        this.form = { ...TagCloudComponent.voidConfig(), ...saved };
        const source = this.controller?.params?.instance?.inject;
        this.previewSource = {
            palette: source?.palette || [],
            styles: source?.styles || { fontFamily: 'inherit', fontSize: 12, fontColor: '#455a64' },
        };
        this.syncPreview();
    }

    ngOnDestroy(): void { /* preview is destroyed with the dialog component */ }

    /** Any control change rebinds the preview inject, so the preview repaints immediately. */
    public syncPreview(): void {
        const props = this.controller?.params?.panelChart;
        this.previewInject = {
            data: props?.data,
            query: props?.query,
            config: { plugin: { tagCloud: { ...this.form } } },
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
        this.form.palette = 'report';
        this.form.backgroundColor = '';
        this.syncPreview();
    }

    apply(): void {
        // The core merges this partial into output.config; nesting under
        // plugin.tagCloud keeps the plugin keys away from core config keys.
        this.controller?.close(EdaDialogCloseEvent.UPDATE, { plugin: { tagCloud: { ...this.form } } });
    }

    close(): void {
        this.controller?.close(EdaDialogCloseEvent.NONE);
    }
}
