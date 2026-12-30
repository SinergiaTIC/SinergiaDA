import { Component, Input, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { DialogModule } from 'primeng/dialog';
import { DropdownModule } from 'primeng/dropdown';
import { ColorPickerModule } from 'primeng/colorpicker';
import { InputSwitchModule } from 'primeng/inputswitch';
import { TooltipModule } from 'primeng/tooltip';
import { TabViewModule } from 'primeng/tabview';
import { DragDropModule, CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { EdaDialog2Component, EdaDialogCloseEvent } from '@eda/shared/components/shared-components.index';
import { StyleProviderService } from '@eda/services/service.index';
import { DashboardPrivacy } from '@eda/models/dashboard-models/eda-tabs-panel';

interface PanelOptionsRow {
    id: string;
    title: string;
    color: string;
}

interface DashboardOption {
    id: string;
    title: string;
    tags: string[];
    privacy: DashboardPrivacy;
}

@Component({
    standalone: true,
    selector: 'app-edit-tabs-dialog',
    templateUrl: './edit-tabs-dialog.component.html',
    styleUrls: ['./edit-tabs-dialog.component.css'],
    imports: [
        FormsModule,
        CommonModule,
        DialogModule,
        EdaDialog2Component,
        DropdownModule,
        ColorPickerModule,
        InputSwitchModule,
        TooltipModule,
        TabViewModule,
        DragDropModule
    ]
})
export class EditTabsDialogComponent implements OnInit {
    @Input() controller: any;

    public header = $localize`:@@TabsPanelEditOptions:Editar opciones del panel`;
    public panelColorLabel = $localize`:@@ChangePaneColor:Color del panel`;
    public buttonColorLabel = $localize`:@@tabButtonColor:Color del botón`;
    public noTabsLabel = $localize`:@@tabsPanelNoTabs:No hay pestañas configuradas`;
    public paletteTooltip = $localize`:@@tabPaletteTooltip:Si se aplica una paleta, todos los botones adoptan su primer color. Si además se activa «Mostrar colores diferentes», cada botón adquiere un color distinto de la paleta, asignado por orden.`;

    public allPalettes: any = this.stylesProviderService.ChartsPalettes;
    public selectedPalette: { name: string; paleta: string[] } | null = null;

    /** Panel background: shown when true, transparent when false. */
    public showPanelBackground: boolean = true;
    public panelColor: string = '#ffffff';

    /** When false (default) every button wears the palette's first colour; when true the palette is distributed by position. */
    public showDifferentColors: boolean = false;
    public showIcon: boolean = true;
    public verticalText: boolean = false;

    /** Single colour applied to every button; kept as the fallback for buttons without an assigned colour. */
    public uniformColor: string = '#94a3b8';
    private hasUniformColor: boolean = false;

    /** Same font list as the report style editor. */
    public fonts: Array<any> = [
        { label: 'Montserrat', value: 'Montserrat' },
        { label: 'Questrial', value: 'Questrial' },
        { label: 'League Spartan', value: 'League Spartan' },
        { label: 'Raleway', value: 'Raleway' },
        { label: 'Bangers', value: 'Bangers' },
        { label: 'Serif', value: 'Serif' },
        { label: 'Sans-serif', value: 'Sans-serif' },
        { label: 'Monospace', value: 'Monospace' },
        { label: 'Cursive', value: 'Cursive' },
        { label: 'Papyrus', value: 'Papyrus' },
        { label: 'Courier New', value: 'Courier New' }
    ].sort((a, b) => a.label.localeCompare(b.label));

    public fontFamily: string = 'Montserrat';
    public fontSize: number = 14;
    public bold: boolean = false;

    /** Opens on the options tab (index 1); the tabs tab is index 0. */
    public activeTabIndex: number = 1;

    // Tab configuration state (pending selection, applied together with the options on save)
    public allDashboards: DashboardOption[] = [];
    public availableTagOptions: any[] = [];
    public filterTag: string = null;
    public filterPrivacy: DashboardPrivacy | 'all' = 'open';
    public selectedDashboardIds: string[] = [];
    public isOpeningNewTab: boolean = false;

    public privacyOptions = [
        { label: 'Todos', value: 'all' as const },
        { label: 'Público', value: 'open' as DashboardPrivacy },
        { label: 'Común', value: 'common' as DashboardPrivacy },
        { label: 'Privado', value: 'private' as DashboardPrivacy },
        { label: 'Grupo', value: 'group' as DashboardPrivacy }
    ];

    /** Assigned colour per dashboard id; drives the options rows and the preview for the pending selection. */
    private rowColors: { [dashboardId: string]: string } = {};

    constructor(private stylesProviderService: StyleProviderService) {}

    ngOnInit(): void {
        this.rowColors = { ...(this.controller.params.tabColors || {}) };
        this.allDashboards = this.controller.params.allDashboards || [];
        const tags = (this.controller.params.availableTags || []).map(tag => ({
            label: tag,
            value: tag
        }));
        this.availableTagOptions = [{ label: 'Todos', value: 'all' }, ...tags];
        this.selectedDashboardIds = [...(this.controller.params.selectedDashboardIds || [])];
        this.isOpeningNewTab = this.controller.params.isOpeningNewTab || false;
        // Only an explicitly saved palette name selects a palette; customised colours leave the dropdown empty, like in the chart dialogs.
        this.selectedPalette = this.stylesProviderService.getPaletteByName(this.controller.params.paletteName) || null;
        this.showPanelBackground = this.controller.params.backgroundTransparent !== true;
        this.panelColor = this.controller.params.backgroundColor || '#ffffff';
        this.showDifferentColors = this.controller.params.showDifferentColors === true;
        this.showIcon = this.controller.params.showIcon !== false;
        this.verticalText = this.controller.params.verticalText === true;
        this.fontFamily = this.controller.params.fontFamily || 'Montserrat';
        this.fontSize = this.controller.params.fontSize ?? 14;
        this.bold = this.controller.params.bold === true;
        this.hasUniformColor = !!this.controller.params.uniformColor;
        this.uniformColor = this.controller.params.uniformColor || this.baseColorAt(0) || '#94a3b8';
    }

    /** Dashboards matching the current filters and not already selected. */
    public get availableDashboards(): DashboardOption[] {
        if (!this.filterTag && !this.filterPrivacy) return [];

        return this.allDashboards.filter(db => {
            if (this.selectedDashboardIds.includes(db.id)) return false;

            if (this.filterTag) {
                if (this.filterTag === 'all') return true;
                return db.tags.includes(this.filterTag);
            }
            if (this.filterPrivacy === 'all') {
                return true;
            }
            return db.privacy === this.filterPrivacy;
        });
    }

    /** Pending selection, in order, resolved against all dashboards. */
    public get selectedDashboards(): DashboardOption[] {
        return this.selectedDashboardIds
            .map(id => this.allDashboards.find(db => db.id === id))
            .filter(db => !!db);
    }

    /** Colour rows for the pending selection, so the options tab follows the tabs tab live. */
    public get rows(): PanelOptionsRow[] {
        return this.selectedDashboards.map((tab, index) => ({
            id: tab.id,
            title: tab.title,
            color: this.rowColors[tab.id] || this.baseColorAt(index) || '#94a3b8'
        }));
    }

    public onPrivacyChange(): void {
        if (this.filterPrivacy) {
            this.filterTag = null;
        }
    }

    public onTagChange(): void {
        if (this.filterTag) {
            this.filterPrivacy = null;
        }
    }

    public addDashboard(db: DashboardOption): void {
        if (!this.selectedDashboardIds.includes(db.id)) {
            this.selectedDashboardIds.push(db.id);
        }
    }

    public removeDashboard(db: DashboardOption): void {
        this.selectedDashboardIds = this.selectedDashboardIds.filter(id => id !== db.id);
    }

    public drop(event: CdkDragDrop<string[]>): void {
        moveItemInArray(this.selectedDashboardIds, event.previousIndex, event.currentIndex);
    }

    public getPrivacyLabel(privacy: DashboardPrivacy): string {
        return this.privacyOptions.find(o => o.value === privacy)?.label || privacy;
    }

    public onRowColorChange(id: string, color: string): void {
        if (color) {
            this.rowColors[id] = color;
        }
    }

    /** Colour at the given position of a palette, cycling when there are more buttons than colours. */
    private paletteColorAt(palette: any, index: number): string | undefined {
        const colors = palette?.['paleta'];
        return colors?.length ? colors[index % colors.length] : undefined;
    }

    /** Base colour for the button at the given position: the palette's first colour, or its position colour when different colours are shown. */
    private baseColorAt(index: number): string | undefined {
        const palette = this.selectedPalette || this.stylesProviderService.getCurrentChartPalette();
        return this.showDifferentColors ? this.paletteColorAt(palette, index) : palette?.['paleta']?.[0];
    }

    /** Reapplies the palette to every button honouring the different-colours setting; individual colours can be tweaked afterwards. */
    private applyPaletteToRows(): void {
        this.hasUniformColor = false;
        this.selectedDashboards.forEach((tab, index) => {
            const color = this.baseColorAt(index);
            if (color) {
                this.rowColors[tab.id] = color;
            }
        });
    }

    /** Applies the selected palette to every button, like the chart dialogs. */
    public onPaletteSelected(): void {
        if (!this.selectedPalette) return;
        this.applyPaletteToRows();
    }

    /** Toggling different colours redistributes (or unifies) the palette across the buttons. */
    public onShowDifferentColorsChange(): void {
        this.applyPaletteToRows();
    }

    /** Applies the chosen colour to every button at once; individual buttons can be tweaked afterwards. */
    public onUniformColorChange(): void {
        if (!this.uniformColor) return;
        this.hasUniformColor = true;
        for (const tab of this.selectedDashboards) {
            this.rowColors[tab.id] = this.uniformColor;
        }
    }

    /** Preview panel background: the chosen colour, or transparent over the preview backdrop. */
    public get previewPanelBackground(): string {
        return this.showPanelBackground ? this.panelColor : 'transparent';
    }

    /** Hover colour for the preview, mirroring the tabs panel computation. */
    public previewHover(color: string): string {
        return this.lighten(color, 0.3);
    }

    /** Contrasting label colour for the preview, mirroring the tabs panel computation. */
    public previewTextColor(color: string): string {
        return this.readableTextOn(color, this.previewHover(color));
    }

    /** Returns the given hex colour mixed towards white by the given amount (0-1). */
    private lighten(hex: string, amount: number): string {
        const value = (hex || '').replace('#', '');
        const full = value.length === 3 ? value.split('').map(c => c + c).join('') : value;
        if (full.length !== 6) return hex;
        const channels = [0, 2, 4].map(i => {
            const raw = parseInt(full.slice(i, i + 2), 16);
            return Math.round(raw + (255 - raw) * amount).toString(16).padStart(2, '0');
        });
        return `#${channels.join('')}`;
    }

    /** Returns white or black text, whichever keeps the most contrast on BOTH backgrounds. */
    private readableTextOn(bg: string, bgHover: string): string {
        const normalLuminance = this.relativeLuminance(bg);
        const hoverLuminance = this.relativeLuminance(bgHover);
        if (normalLuminance === undefined || hoverLuminance === undefined) return '#ffffff';
        const whiteContrast = 1.05 / (hoverLuminance + 0.05);
        const blackContrast = (normalLuminance + 0.05) / 0.05;
        return whiteContrast >= blackContrast ? '#ffffff' : '#000000';
    }

    /** WCAG relative luminance of a hex colour, or undefined when it is not parseable. */
    private relativeLuminance(hex: string): number | undefined {
        const value = (hex || '').replace('#', '');
        const full = value.length === 3 ? value.split('').map(c => c + c).join('') : value;
        if (full.length !== 6) return undefined;
        const channels = [0, 2, 4].map(i => {
            const raw = parseInt(full.slice(i, i + 2), 16) / 255;
            return raw <= 0.03928 ? raw / 12.92 : Math.pow((raw + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }

    public onClose(event: EdaDialogCloseEvent, response?: any): void {
        return this.controller.close(event, response);
    }

    public saveConfig(): void {
        const tabColors: { [dashboardId: string]: string } = {};
        for (const row of this.rows) {
            if (row.color) {
                tabColors[row.id] = row.color;
            }
        }
        this.onClose(EdaDialogCloseEvent.UPDATE, {
            selectedDashboardIds: this.selectedDashboardIds,
            isOpeningNewTab: this.isOpeningNewTab,
            tabColors,
            paletteName: this.selectedPalette?.name,
            backgroundColor: this.panelColor,
            backgroundTransparent: !this.showPanelBackground,
            showDifferentColors: this.showDifferentColors,
            showIcon: this.showIcon,
            verticalText: this.verticalText,
            fontFamily: this.fontFamily,
            fontSize: Number(this.fontSize),
            bold: this.bold,
            uniformColor: this.hasUniformColor ? this.uniformColor : undefined
        });
    }

    public closeConfig(): void {
        this.onClose(EdaDialogCloseEvent.NONE);
    }
}
