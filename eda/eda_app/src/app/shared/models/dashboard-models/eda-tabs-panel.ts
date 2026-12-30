import { EdaPanel } from '@eda/models/dashboard-models/eda-panel.model';

export type DashboardPrivacy = 'open' | 'common' | 'private' | 'group';

export class EdaTabsPanel extends EdaPanel {
    selectedDashboardIds: string[];
    openInNewTab: boolean = false;
    /** Assigned button background colour per linked dashboard id (from the applied palette, or customised for that button). Missing keys fall back to the palette. */
    tabColors: { [dashboardId: string]: string };
    /** Name of the palette applied to the buttons; when unset the report palette is used. */
    paletteName?: string;
    /** Panel background colour; when unset the default white background is kept. Transparency is controlled by the inherited backgroundTransparent flag. */
    backgroundColor?: string;
    /** When true each button wears a different palette colour by position; when false (default) every button wears the palette's first colour. */
    showDifferentColors: boolean = false;
    /** Whether the buttons show the external-link icon; shown by default. */
    showIcon: boolean = true;
    /** When true the button label is laid out vertically, for buttons taller than wide. */
    verticalText: boolean = false;
    /** Button font family applied to every button; when unset the report panel-title font is used. */
    fontFamily?: string;
    /** Button font size in px applied to every button as a cap over the automatically fitted size. */
    fontSize?: number;
    /** Whether every button label is bold. */
    bold?: boolean;
    /** Single colour applied to every button; used for buttons without an assigned colour. */
    uniformColor?: string;

    constructor(init?: Partial<EdaTabsPanel>) {
        super(init);
        Object.assign(this, init);
    }
}
