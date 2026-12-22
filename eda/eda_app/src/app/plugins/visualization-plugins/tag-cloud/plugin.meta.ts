/**
 * Meta-data for the visualization plugin "tag-cloud".
 *
 * Spiral tag cloud contributed as a visualization plugin. Fields follow the
 * visualization-plugins builder contract (scripts/plugin-types/visualization-plugins.js).
 */
export const meta = {
    type: 'tagCloud',
    label: 'Nube de etiquetas',
    labels: { es: 'Nube de etiquetas', ca: 'Núvol d’etiquetes', en: 'Tag cloud' },
    icon: 'cloud',
    description: 'La nube necesita un texto y un valor numérico',
    descriptions: {
        es: 'La nube necesita un texto y un valor numérico',
        ca: 'El núvol necessita un text i un valor numèric',
        en: 'The cloud needs a text and a numeric value',
    },
    dataRequirements: { minColumns: 2, maxColumns: 2, otherMin: 1, numericMin: 1 },
    componentFile: './tag-cloud.component',
    componentExport: 'TagCloudComponent',
    dialogFile: './tag-cloud-dialog.component',
    dialogExport: 'TagCloudDialogComponent',
    clickFilters: false,
};
