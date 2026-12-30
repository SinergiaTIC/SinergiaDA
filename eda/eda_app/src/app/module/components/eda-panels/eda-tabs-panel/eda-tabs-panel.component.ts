import { Component, OnInit, OnDestroy, AfterViewInit, Input, Output, EventEmitter, ViewChild, ElementRef } from "@angular/core";
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { lastValueFrom, Subscription } from 'rxjs';
import * as _ from 'lodash';

import { InjectEdaPanel, EdaTabsPanel } from '@eda/models/model.index';
import { DashboardPrivacy } from '@eda/models/dashboard-models/eda-tabs-panel';
import { DashboardService } from '@eda/services/api/dashboard.service';
import { StyleProviderService } from '@eda/services/service.index';
import { EdaContextMenu, EdaContextMenuItem, EdaDialogCloseEvent, EdaDialogController } from '@eda/shared/components/shared-components.index';
import { EdaContextMenuComponent } from '@eda/shared/components/shared-components.index';
import { EditTabsDialogComponent } from './edit-tabs/edit-tabs-dialog.component';
import { SHOW_LOCK_IN_PANEL_HEADER } from '@eda/configs/customizable/customizable_merged';

interface DashboardTab {
    id: string;
    title: string;
    tags: string[];
    privacy: DashboardPrivacy;
}

@Component({
    standalone: true,
    selector: 'eda-tabs-panel',
    templateUrl: './eda-tabs-panel.component.html',
    styleUrls: ['./eda-tabs-panel.component.css'],
    imports: [CommonModule, FormsModule, EdaContextMenuComponent, EditTabsDialogComponent]
})
export class EdaTabsPanelComponent implements OnInit, AfterViewInit, OnDestroy {
    @Input() id: string;
    @Input() panel: EdaTabsPanel;
    @Input() inject: InjectEdaPanel;
    @Input() globalFilters: any[] = [];
    @Input() panelContent: any = {};
    @Input() panelText: any = {};
    @Input() panelTabAlign: any = {};
    @Output() remove: EventEmitter<any> = new EventEmitter();
    @ViewChild('tabsContainer') tabsContainerRef: ElementRef;

    private resizeObserver?: ResizeObserver;

    contextMenu: EdaContextMenu;
    panelOptionsController: EdaDialogController;

    allDashboards: DashboardTab[] = [];
    filteredDashboards: DashboardTab[] = [];
    availableTags: string[] = [];
    isLoading: boolean = true;

    /** Effective button colours per linked dashboard id: background, lighter hover and a contrasting label colour. */
    buttonColors: { [dashboardId: string]: { bg: string; hover: string; text: string } } = {};

    private paletteSubscription?: Subscription;
    private paletteInitialized: boolean = false;

    display: any = {
        editMode: true
    };

    readonly showLockInHeader = SHOW_LOCK_IN_PANEL_HEADER;

    constructor(
        private dashboardService: DashboardService,
        private router: Router,
        private styleProviderService: StyleProviderService
    ) {}

    ngOnInit(): void {
        this.initContextMenu();
        this.setEditMode();
        this.loadDashboards();
        // The first emission is the default palette, not a user change: saved colours must survive it.
        // Later emissions mean the report style was applied: panels without their own palette restart
        // from the new report palette, while panels with a saved palette keep it.
        this.paletteSubscription = this.styleProviderService.pagePalette.subscribe(palette => {
            if (!this.paletteInitialized) {
                this.paletteInitialized = true;
                this.refreshButtonColors();
                return;
            }
            if (!this.panel.paletteName) {
                this.panel.tabColors = {};
                delete this.panel.uniformColor;
            }
            this.refreshButtonColors(palette);
        });
        this.refreshButtonColors();
    }

    ngAfterViewInit(): void {
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.updateFontSize());
            this.resizeObserver.observe(this.tabsContainerRef.nativeElement);
        }
    }

    ngOnDestroy(): void {
        this.resizeObserver?.disconnect();
        this.paletteSubscription?.unsubscribe();
    }

    /** Panel background: transparent when configured so, otherwise the custom colour or the default white. */
    public get panelBackgroundColor(): string {
        return this.panel.backgroundTransparent ? 'transparent' : (this.panel.backgroundColor || '#ffffff');
    }

    /** Whether the buttons show the external-link icon. */
    public get showIcon(): boolean {
        return this.panel.showIcon !== false;
    }

    /** Whether the button labels are laid out vertically. */
    public get verticalText(): boolean {
        return this.panel.verticalText === true;
    }

    /** Font family worn by every button: the panel setting wins, otherwise the report panel-title font. */
    public get buttonFontFamily(): string {
        return this.panel.fontFamily || this.panelText?.['font-family'] || 'inherit';
    }

    /** Font weight worn by every button: the current medium weight until the bold setting is first saved. */
    public get buttonFontWeight(): string {
        return this.panel.bold === undefined ? '500' : (this.panel.bold ? '700' : '400');
    }

    /** Palette for the buttons: the panel's own saved palette wins; without one, the report palette is used. */
    private resolvePanelPalette(runtimePalette?: any): any {
        return this.styleProviderService.getPaletteByName(this.panel.paletteName)
            || (runtimePalette?.['paleta']?.length ? runtimePalette : undefined)
            || this.styleProviderService.getCurrentChartPalette();
    }

    /** Colour at the given position of a palette, cycling when there are more buttons than colours. */
    private paletteColorAt(palette: any, index: number): string | undefined {
        const colors = palette?.['paleta'];
        return colors?.length ? colors[index % colors.length] : undefined;
    }

    /** Computes the button colours of every tab: the assigned colour wins when set; otherwise the
     *  palette's first colour is used for every button, unless different colours are shown, in which
     *  case the palette is distributed across the buttons by position. The hover is the effective
     *  colour lightened by 30 % and the label keeps its contrast on both backgrounds. */
    private refreshButtonColors(palette?: any): void {
        this.buttonColors = {};
        const resolvedPalette = this.resolvePanelPalette(palette);
        this.filteredDashboards.forEach((dashboard, index) => {
            const bg = this.panel.tabColors?.[dashboard.id]
                || this.panel.uniformColor
                || (this.panel.showDifferentColors
                    ? this.paletteColorAt(resolvedPalette, index)
                    : resolvedPalette?.['paleta']?.[0]);
            if (!bg) return;
            const hoverBg = this.lighten(bg, 0.3);
            // The label must keep its contrast on the normal background and on the lightened hover.
            this.buttonColors[dashboard.id] = { bg, hover: hoverBg, text: this.readableTextOn(bg, hoverBg) };
        });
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
        // White's worst case is the lightened hover background; black's is the normal one.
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

    private async loadDashboards(): Promise<void> {
        try {
            this.isLoading = true;
            const response = await lastValueFrom(this.dashboardService.getDashboards());

            const mapDashboards = (list: any[], privacy: DashboardPrivacy): DashboardTab[] =>
                (list || []).map(db => ({
                    id: db._id,
                    title: db.config?.title,
                    tags: this.normalizeTags(db.config?.tag),
                    privacy
                }));

            this.allDashboards = [
                ...mapDashboards(response.open, 'open'),
                ...mapDashboards(response.common, 'common'),
                ...mapDashboards(response.private, 'private'),
                ...mapDashboards(response.group, 'group')
            ];

            this.availableTags = this.extractUniqueTags(this.allDashboards);
            this.filterDashboards();
        } catch (error) {
            console.error('Error loading dashboards:', error);
        } finally {
            this.isLoading = false;
        }
    }

    private normalizeTags(tag: any): string[] {
        if (!tag) return [];
        if (Array.isArray(tag)) {
            return tag.map(t => typeof t === 'string' ? t : (t.value || t.label || '')).filter(t => t);
        }
        return typeof tag === 'string' ? [tag] : [];
    }

    private extractUniqueTags(dashboards: DashboardTab[]): string[] {
        const allTags = dashboards.flatMap(db => db.tags);
        return [...new Set(allTags)].sort();
    }

    private filterDashboards(): void {
        const selectedIds = this.panel.selectedDashboardIds || [];
        this.filteredDashboards = selectedIds
            .map(id => this.allDashboards.find(db => db.id === id))
            .filter(db => !!db);
        this.refreshButtonColors();
        setTimeout(() => this.updateFontSize(), 0);
    }

    private updateFontSize(): void {
        const el = this.tabsContainerRef?.nativeElement;
        if (!el || !this.filteredDashboards.length) return;

        const w = el.clientWidth;
        const h = el.clientHeight;
        if (!w || !h) return;

        const buttons = (el as HTMLElement).querySelectorAll<HTMLElement>('.tab-button');
        const rowH = buttons.length > 0 ? buttons[0].clientHeight : h;
        if (!rowH) return;

        const isLandscape = w >= h;
        let fontSize: number;
        let paddingV: string;
        let whiteSpace: string;

        if (isLandscape) {
            const canWrap = rowH >= 50;
            const padV = canWrap ? (rowH < 70 ? 4 : 10) : 2;
            paddingV = `${padV}px`;
            whiteSpace = canWrap ? 'normal' : 'nowrap';
            fontSize = canWrap
                ? Math.max(9, (rowH - padV * 2) / (1.4 * 2))
                : Math.max(9, (rowH - padV * 2) / 1.4);
        } else {
            const padV = rowH < 60 ? 4 : 10;
            paddingV = `${padV}px`;
            whiteSpace = 'normal';
            fontSize = Math.max(9, (rowH - padV * 2) / (1.3 * 2.5));
        }

        // A configured size caps the automatically fitted size, so small panels keep fitting.
        fontSize = Math.max(9, Math.min(this.panel.fontSize ?? 14, fontSize));

        el.style.setProperty('--tab-font-size', `${Math.round(fontSize * 10) / 10}px`);
        el.style.setProperty('--tab-padding-v', paddingV);
        el.style.setProperty('--tab-white-space', whiteSpace);
    }

    public openDashboard(dashboard: DashboardTab): void {
        const urlTree = this.router.createUrlTree(['/dashboard', dashboard.id]);
        let relativeUrl = this.router.serializeUrl(urlTree);

        // If there are global filters with selected values, we add them as query parameters.
        const activeFilters = (this.globalFilters || []).filter(f => f.selectedItems && f.selectedItems.length > 0);

        if (activeFilters.length > 0) {
            const params = activeFilters.map(f => {
                const table = f.selectedTable?.table_name || f.table?.value;
                const column = f.selectedColumn?.column_name || f.column?.value?.column_name;
                const values = f.selectedItems.join('|');
                return `${table}.${column}=${values}`;
            });
            relativeUrl += '?' + params.join('&');
        }

        if (!this.panel.openInNewTab) {
            window.open('#' + relativeUrl, '_blank');
        } else {
            window.open('#' + relativeUrl, '_self');
        }
    }

    public setEditMode(): void {
        const user = localStorage.getItem('user');
        const userName = JSON.parse(user).name;
        this.display.editMode = (userName !== 'edaanonim' && !this.inject?.isObserver);
    }

    public initContextMenu(): void {
        this.contextMenu = new EdaContextMenu({
            header: $localize`:@@panelOptions0:OPCIONES DEL PANEL`,
            contextMenuItems: [
                this._buildPanelOptionsItem(),
                ...(this.showLockInHeader ? [] : [this._buildToggleLockItem()]),
                new EdaContextMenuItem({
                    label: $localize`:@@panelOptions4:Eliminar panel`,
                    icon: 'fa fa-trash',
                    command: () => {
                        this.contextMenu.hideContextMenu();
                        this.removePanel();
                    }
                })
            ]
        });
    }

    private _buildPanelOptionsItem(): EdaContextMenuItem {
        return new EdaContextMenuItem({
            label: $localize`:@@TabsPanelEditOptions:Editar opciones del panel`,
            icon: 'pi pi-palette',
            command: () => {
                this.contextMenu.hideContextMenu();
                this.panelOptionsController = new EdaDialogController({
                    params: {
                        allDashboards: this.allDashboards,
                        selectedDashboardIds: [...(this.panel.selectedDashboardIds || [])],
                        availableTags: this.availableTags,
                        isOpeningNewTab: this.panel.openInNewTab || false,
                        tabColors: { ...(this.panel.tabColors || {}) },
                        paletteName: this.panel.paletteName,
                        backgroundColor: this.panel.backgroundColor,
                        backgroundTransparent: this.panel.backgroundTransparent === true,
                        showDifferentColors: this.panel.showDifferentColors === true,
                        showIcon: this.panel.showIcon !== false,
                        verticalText: this.panel.verticalText === true,
                        fontFamily: this.panel.fontFamily || this.panelText?.['font-family'],
                        fontSize: this.panel.fontSize,
                        bold: this.panel.bold === true,
                        uniformColor: this.panel.uniformColor
                    },
                    close: (event, response) => {
                        if (!_.isEqual(event, EdaDialogCloseEvent.NONE) && response) {
                            this.panel.selectedDashboardIds = response.selectedDashboardIds;
                            this.panel.openInNewTab = response.isOpeningNewTab;
                            this.panel.tabColors = response.tabColors;
                            if (response.paletteName) {
                                this.panel.paletteName = response.paletteName;
                            } else {
                                delete this.panel.paletteName;
                            }
                            this.panel.backgroundColor = response.backgroundColor;
                            this.panel.backgroundTransparent = response.backgroundTransparent;
                            this.panel.showDifferentColors = response.showDifferentColors;
                            this.panel.showIcon = response.showIcon;
                            this.panel.verticalText = response.verticalText;
                            this.panel.fontFamily = response.fontFamily;
                            this.panel.fontSize = response.fontSize;
                            this.panel.bold = response.bold;
                            if (response.uniformColor) {
                                this.panel.uniformColor = response.uniformColor;
                            } else {
                                delete this.panel.uniformColor;
                            }
                            this.filterDashboards();
                            this.dashboardService.setNotSaved(true);
                        }
                        this.panelOptionsController = null;
                    }
                });
            }
        });
    }

    public isPanelLocked(): boolean {
        return (this.panel as any).dragEnabled === false;
    }

    public togglePanelLock(): void {
        const locked = this.isPanelLocked();
        (this.panel as any).dragEnabled = locked;
        (this.panel as any).resizeEnabled = locked;
        this.inject.gridsterOptions?.api?.optionsChanged();
        this.dashboardService.setNotSaved(true);
    }

    /** Tooltip for the header lock icon: the action the next click performs. */
    public get lockToggleTitle(): string {
        return this.isPanelLocked()
            ? $localize`:@@panelOptionsUnlock:Desbloquear panel`
            : $localize`:@@panelOptionsLock:Bloquear panel`;
    }

    private _buildToggleLockItem(): EdaContextMenuItem {
        const item = new EdaContextMenuItem({
            label: this.isPanelLocked() ? $localize`:@@panelOptionsUnlock:Desbloquear panel` : $localize`:@@panelOptionsLock:Bloquear panel`,
            icon: this.isPanelLocked() ? 'pi pi-lock' : 'pi pi-lock-open',
            command: () => {
                this.togglePanelLock();
                item.label = this.isPanelLocked() ? $localize`:@@panelOptionsUnlock:Desbloquear panel` : $localize`:@@panelOptionsLock:Bloquear panel`;
                item.icon = this.isPanelLocked() ? 'pi pi-lock' : 'pi pi-lock-open';
            }
        });
        return item;
    }

    public openContextMenu(event: MouseEvent): void {
        const lockIdx = this.contextMenu.contextMenuItems.findIndex(i =>
            i.label === $localize`:@@panelOptionsLock:Bloquear panel` ||
            i.label === $localize`:@@panelOptionsUnlock:Desbloquear panel`
        );
        if (lockIdx !== -1) {
            this.contextMenu.contextMenuItems[lockIdx] = this._buildToggleLockItem();
        }
        this.contextMenu.showContextMenu(event);
    }

    public removePanel(): void {
        this.remove.emit(this.panel.id);
    }
}
