import {
    Component,
    ElementRef,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    SimpleChanges,
} from '@angular/core';
import * as d3 from 'd3';
import { ChartsPalettes } from '@eda/configs/customizable/customizable_merged';
import { VisualizationInject } from '../visualization-plugin.interface';

/**
 * Configuration persisted under output.config.plugin.tagCloud. voidConfig()
 * returns the defaults; the dialog returns a partial that the core merges.
 */
export interface TagCloudConfig {
    palette?: string;           // 'report' | an SDA palette name
    minFontSize?: number;
    maxFontSize?: number;
    rotation?: 'none' | 'random' | 'vertical';
    ordering?: 'weight' | 'name';
    showValue?: boolean;
    fontFamily?: string;        // '' keeps the panel font
    backgroundColor?: string;   // '' keeps the panel default
    decimals?: number;
}

/**
 * Reads the tag cloud config from a saved panel config. The current shape is
 * `plugin.tagCloud`; root-level keys from earlier builds are still accepted.
 */
export function extractTagCloudConfig(saved: any): Partial<TagCloudConfig> {
    const section = saved?.plugin?.tagCloud;
    if (section && typeof section === 'object') return section;
    if (!saved || typeof saved !== 'object') return {};
    const legacy: Partial<TagCloudConfig> = {};
    for (const key of Object.keys(TagCloudComponent.voidConfig())) {
        if (key in saved) (legacy as any)[key] = saved[key];
    }
    return legacy;
}

/**
 * Spiral tag cloud: one word per distinct text value, sized by its numeric
 * weight and placed along an Archimedean spiral with box collision checks
 * (words are measured on canvas, so no extra dependency is needed). Colors
 * cycle through the active palette by weight rank. The query must bring one
 * text column and one numeric column; otherwise an inline message is shown
 * (component-level validation, like the calendar plugin).
 */
@Component({
    standalone: true,
    selector: 'tag-cloud-viz',
    template: `
        <div class="tag-cloud-viz-root" style="width:100%;height:100%;overflow:hidden;box-sizing:border-box;"></div>
    `,
    styles: [`
        tag-cloud-viz { display: block; width: 100%; height: 100%; }
    `],
})
export class TagCloudComponent implements OnInit, OnChanges, OnDestroy {
    @Input() inject: VisualizationInject;

    private resizeObserver?: ResizeObserver;
    private resizeTimer: any;
    private config: TagCloudConfig = {};
    private terms: { label: string; value: number }[] = [];

    constructor(private elRef: ElementRef) { }

    static voidConfig(): TagCloudConfig {
        return {
            palette: 'report',
            minFontSize: 12,
            maxFontSize: 48,
            rotation: 'random',
            ordering: 'weight',
            showValue: false,
            fontFamily: '',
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
    }

    getConfig(): any {
        // The plugin config lives under output.config.plugin.tagCloud, away from
        // the core config keys (assignedColors, paletteName, ...).
        return { plugin: { tagCloud: { ...this.config } } };
    }

    private loadConfig(): void {
        const saved = extractTagCloudConfig(this.inject?.config || {});
        this.config = { ...TagCloudComponent.voidConfig(), ...saved };
    }

    /** Background of the cloud area; empty keeps the panel default. */
    private applyBackgroundColor(): void {
        const root = this.elRef.nativeElement.querySelector('.tag-cloud-viz-root');
        if (root) root.style.background = this.config.backgroundColor || '';
    }

    /** Reads the text+value columns; renders an inline message when invalid. */
    private readData(): boolean {
        const query = this.inject?.query || [];
        const values = this.inject?.data?.values || [];
        const textIndex = query.findIndex((c: any) => c.column_type === 'text');
        const numericIndex = query.findIndex((c: any) => c.column_type === 'numeric');

        const container = this.elRef.nativeElement.querySelector('.tag-cloud-viz-root');
        const fontColor = this.inject?.styles?.fontColor || '#455a64';
        const fontFamily = this.inject?.styles?.fontFamily || 'inherit';

        if (textIndex < 0 || numericIndex < 0) {
            this.renderMessage(container, fontFamily, fontColor,
                $localize`:@@tagCloudNeedColumns:La nube necesita una columna de texto y un valor numérico`);
            return false;
        }

        // Duplicate terms (unaggregated rows) are summed into a single weight.
        const byTerm = new Map<string, number>();
        for (const row of values) {
            const label = String(row[textIndex] ?? '').trim();
            const value = Number(row[numericIndex]);
            if (!label || !isFinite(value)) continue;
            byTerm.set(label, (byTerm.get(label) || 0) + value);
        }
        this.terms = Array.from(byTerm.entries()).map(([label, value]) => ({ label, value }));

        if (this.terms.length === 0) {
            this.renderMessage(container, fontFamily, fontColor,
                $localize`:@@tagCloudNoValidTags:No hay etiquetas válidas para la nube`);
            return false;
        }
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
    }

    private appLocale(): string {
        // The active UI language of the application ($localize.locale is set by
        // localized builds); falls back to the source language.
        const locale = ($localize as any).locale;
        return locale || 'es';
    }

    private paletteColors(): string[] {
        const name = this.config.palette || 'report';
        if (name === 'report') return this.inject?.palette?.length ? this.inject.palette : ['#b4bc32'];
        const found = ChartsPalettes.find(p => p.name === name);
        return found?.paleta?.length ? found.paleta : ['#b4bc32'];
    }

    private hash(text: string): number {
        let h = 0;
        for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
        return Math.abs(h);
    }

    private render(): void {
        const container = this.elRef.nativeElement.querySelector('.tag-cloud-viz-root');
        if (!container) return;
        container.innerHTML = '';

        const cfg = this.config;
        const fontFamily = cfg.fontFamily || this.inject?.styles?.fontFamily || 'inherit';
        const fontColor = this.inject?.styles?.fontColor || '#455a64';
        const hostBox = this.elRef.nativeElement.getBoundingClientRect();
        const width = Math.max(200, hostBox.width || this.inject?.dimensions?.width || 900);
        const height = Math.max(120, hostBox.height || this.inject?.dimensions?.height || 420);
        const pad = 6;

        const values = this.terms.map(t => t.value);
        const min = Math.min(...values);
        const max = Math.max(...values);
        const fontSizeFor = (value: number): number => {
            const lo = cfg.minFontSize ?? 12;
            const hi = cfg.maxFontSize ?? 48;
            if (max === min) return (lo + hi) / 2;
            // Square-root scale: frequencies are usually skewed.
            const useSqrt = min >= 0;
            const norm = useSqrt
                ? (Math.sqrt(Math.max(0, value)) - Math.sqrt(min)) / (Math.sqrt(max) - Math.sqrt(min))
                : (value - min) / (max - min);
            return lo + norm * (hi - lo);
        };

        // Colors cycle through the palette by weight rank (heaviest first).
        const palette = this.paletteColors();
        const colorByTerm = new Map<string, string>();
        [...this.terms].sort((a, b) => b.value - a.value)
            .forEach((term, i) => colorByTerm.set(term.label, palette[i % palette.length]));

        const order = cfg.ordering === 'name'
            ? [...this.terms].sort((a, b) => a.label.localeCompare(b.label, this.appLocale()))
            : [...this.terms].sort((a, b) => b.value - a.value);

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        interface Placed { x: number; y: number; w: number; h: number; term: string; value: number; angle: number; size: number; weight: number; }
        const placed: Placed[] = [];
        const cx = width / 2;
        const cy = height / 2;

        for (const term of order) {
            const size = fontSizeFor(term.value);
            const norm = max === min ? 0.5 : (term.value - min) / (max - min);
            const weight = Math.round(400 + norm * 300);
            const text = cfg.showValue ? `${term.label} (${this.formatValue(term.value)})` : term.label;
            if (ctx) ctx.font = `${weight} ${size}px ${fontFamily}`;
            const measuredW = ctx ? ctx.measureText(text).width : text.length * size * 0.6;
            const measuredH = size;
            const angle = this.rotationFor(term.label);
            const rotated = angle !== 0;
            const w = rotated ? measuredH : measuredW;
            const h = rotated ? measuredW : measuredH;
            const startTheta = (this.hash(term.label) % 360) * Math.PI / 180;

            let spot: Placed | null = null;
            for (let t = 0; t < 2500 && !spot; t++) {
                const theta = startTheta + t * 0.35;
                const radius = 2.1 * theta;
                const x = cx + radius * Math.cos(theta) - w / 2;
                const y = cy + 0.75 * radius * Math.sin(theta) - h / 2;
                if (x < pad || y < pad || x + w > width - pad || y + h > height - pad) continue;
                const collides = placed.some(p =>
                    x - 2 < p.x + p.w && x + w + 2 > p.x && y - 2 < p.y + p.h && y + h + 2 > p.y);
                if (!collides) spot = { x, y, w, h, term: term.label, value: term.value, angle, size, weight };
            }
            if (spot) placed.push(spot);
        }

        const svg = d3.select(container)
            .append('svg')
            .attr('width', width)
            .attr('height', height)
            .style('font-family', fontFamily)
            .style('display', 'block')
            .style('margin', '0 auto');

        for (const p of placed) {
            const cxWord = p.x + p.w / 2;
            const cyWord = p.y + p.h / 2;
            const text = cfg.showValue ? `${p.term} (${this.formatValue(p.value)})` : p.term;
            const el = svg.append('text')
                .attr('x', cxWord)
                .attr('y', cyWord + p.size / 3)
                .attr('text-anchor', 'middle')
                .attr('font-size', p.size)
                .attr('font-weight', p.weight)
                .attr('fill', colorByTerm.get(p.term) || fontColor);
            if (p.angle !== 0) el.attr('transform', `rotate(${p.angle} ${cxWord} ${cyWord})`);
            el.append('title').text(`${p.term} — ${this.formatValue(p.value)}`);
            // Append the label as a text node: d3 .text() would wipe the <title> child.
            el.node().appendChild(document.createTextNode(text));
        }
    }

    private rotationFor(label: string): number {
        const mode = this.config.rotation || 'random';
        if (mode === 'none') return 0;
        if (mode === 'vertical') return -90;
        // Deterministic per term (stable across re-renders): mostly horizontal,
        // some words rotated ±90°, like in classic tag clouds.
        const options = [0, 0, 0, -90, 90];
        return options[this.hash(label) % options.length];
    }

    private formatValue(value: number): string {
        const decimals = Math.max(0, Math.min(4, this.config.decimals ?? 0));
        return value.toLocaleString(this.appLocale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }
}
