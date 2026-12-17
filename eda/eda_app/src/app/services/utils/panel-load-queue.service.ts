import { Injectable } from "@angular/core";
import { PANEL_LOAD_QUEUE_ENABLED, PANEL_LAZY_VIEWPORT_LOAD_AFTER } from '@eda/configs/customizable/customizable_merged';

const VIEWPORT_MARGIN = '200px';
const DEFAULT_MAX_CONCURRENT = 4;

/**
 * Limits how many panels run their initial query at the same time, so the panels
 * at the top of a report are requested (and rendered) first. Panels can also wait
 * until they are near the viewport before entering the queue.
 */
@Injectable()
export class PanelLoadQueueService {
    private maxConcurrent = DEFAULT_MAX_CONCURRENT;
    private active = 0;
    private generation = 0;
    private waiting: { position: number; grant: (release: (() => void) | null) => void }[] = [];
    private viewportWaiters: { observer: IntersectionObserver; resolve: (visible: boolean) => void }[] = [];
    private loadAllRequested = false;

    /** Sets how many queries may run at once (the datasource poolLimit); falls back to the default when invalid. */
    setMaxConcurrent(limit: number | string | null | undefined): void {
        const value = Number(limit);
        this.maxConcurrent = Number.isFinite(value) && value >= 1 ? Math.floor(value) : DEFAULT_MAX_CONCURRENT;
        this.dispatch();
    }

    /** Resolves to a release callback once a slot is free, or to null if the queue was reset meanwhile. */
    acquire(y: number, x: number): Promise<(() => void) | null> {
        if (!PANEL_LOAD_QUEUE_ENABLED) return Promise.resolve(() => {});
        return new Promise(resolve => {
            this.waiting.push({ position: (y ?? 0) * 1000 + (x ?? 0), grant: resolve });
            this.dispatch();
        });
    }

    /**
     * Resolves to true once the panel may load: right away for the first panels of the report
     * (rank = number of query panels above or to the left of it), otherwise once it is near the
     * viewport. Resolves to false if the queue was reset meanwhile.
     */
    waitUntilVisible(element: Element, rank: number): Promise<boolean> {
        const eager = PANEL_LAZY_VIEWPORT_LOAD_AFTER <= 0 || rank < PANEL_LAZY_VIEWPORT_LOAD_AFTER;
        if (this.loadAllRequested || eager || typeof IntersectionObserver === 'undefined') return Promise.resolve(true);
        return new Promise(resolve => {
            const waiter = { observer: null as IntersectionObserver, resolve };
            waiter.observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) this.finishViewportWait(waiter, true);
            }, { rootMargin: VIEWPORT_MARGIN });
            this.viewportWaiters.push(waiter);
            waiter.observer.observe(element);
        });
    }

    /** Lets every panel load now, without waiting for the viewport (used before exporting). */
    loadAll(): void {
        this.loadAllRequested = true;
        [...this.viewportWaiters].forEach(waiter => this.finishViewportWait(waiter, true));
    }

    /** Drops pending requests and forgets running ones (used when leaving or switching reports). */
    reset(): void {
        this.generation++;
        this.active = 0;
        this.maxConcurrent = DEFAULT_MAX_CONCURRENT;
        this.loadAllRequested = false;
        const pending = this.waiting;
        this.waiting = [];
        pending.forEach(item => item.grant(null));

        const viewportPending = this.viewportWaiters;
        this.viewportWaiters = [];
        viewportPending.forEach(waiter => {
            waiter.observer.disconnect();
            waiter.resolve(false);
        });
    }

    private finishViewportWait(waiter: { observer: IntersectionObserver; resolve: (visible: boolean) => void }, visible: boolean): void {
        waiter.observer.disconnect();
        this.viewportWaiters = this.viewportWaiters.filter(w => w !== waiter);
        waiter.resolve(visible);
    }

    private dispatch(): void {
        this.waiting.sort((a, b) => a.position - b.position);
        while (this.active < this.maxConcurrent && this.waiting.length > 0) {
            const next = this.waiting.shift();
            const generation = this.generation;
            let released = false;
            this.active++;
            next.grant(() => {
                if (released || generation !== this.generation) return;
                released = true;
                this.active--;
                this.dispatch();
            });
        }
    }
}
