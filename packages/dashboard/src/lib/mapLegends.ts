// packages/dashboard/src/lib/mapLegends.ts
//
// What the map legend says for each thing drawn on the map. Pure functions:
// the legend is built from the same LayerView the map colours with, so the
// legend cannot describe a different layer, or different classes, than the
// map shows.
//
// A layer with nothing to show gets a legend that says so and why, and no
// colour swatches: a colour key for an empty layer would read as a claim.
import type { LayerHeight, LayerView, LegendItem } from './hazardLayers'

export type { LegendItem }

export interface MapLegendSpec {
  /** Stable key: one card per active layer. */
  id: string
  heading: string
  subtitle?: string
  status: 'ok' | 'loading' | 'unavailable'
  kind: 'categorical' | 'gradient' | 'note'
  items: LegendItem[]
  /** How the classes were decided, or what the colours do NOT mean. */
  note?: string
  /** Coverage and source line. */
  footer?: string
  /** Why the layer has nothing to show (status 'unavailable'). */
  reason?: string | null
}

/** Legend for a district layer (the 2D and 3D district maps). */
export function legendForView(view: LayerView, { loading = false }: { loading?: boolean } = {}): MapLegendSpec {
  const base = {
    id: `layer:${view.key}`,
    heading: view.legend.heading,
    subtitle: view.legend.title,
    kind: view.legend.kind,
  }
  if (loading) return { ...base, status: 'loading', items: [] }
  if (!view.available) {
    return { ...base, status: 'unavailable', items: [], reason: view.unavailableReason, footer: view.source }
  }
  return {
    ...base,
    status: 'ok',
    items: view.legend.items,
    note: view.legend.note,
    footer: `${view.valueCount} district${view.valueCount === 1 ? '' : 's'} with data · ${view.source}`,
  }
}

/** Module 9.3 flood extent: one class only, so one colour only. */
export function floodExtentLegend({
  colour,
  thresholdDb,
  dates,
}: {
  colour: string
  thresholdDb?: number | null
  dates: string[]
}): MapLegendSpec {
  const sorted = dates.slice().sort()
  const period =
    sorted.length === 0
      ? undefined
      : sorted[0] === sorted[sorted.length - 1]
        ? sorted[0]
        : `${sorted[0]} to ${sorted[sorted.length - 1]}`
  return {
    id: 'overlay:flood-extent',
    heading: 'Flood extent — Sentinel-1',
    subtitle: period ? `Detected ${period}` : undefined,
    status: 'ok',
    kind: 'categorical',
    items: [
      {
        label: 'Newly inundated area',
        colour,
        range:
          thresholdDb !== null && thresholdDb !== undefined
            ? `VV < ${thresholdDb} dB`
            : undefined,
      },
      { label: 'Not drawn: no new water detected, or not assessed', colour: 'transparent' },
    ],
    // The extent is a single class; there is no depth or intensity to grade.
    note: 'Pre-flood vs during-flood radar change. Permanent water (rivers, reservoirs) is not drawn. One class only: the radar gives extent, not depth.',
  }
}

/** Building footprints of the damage overlay, per class actually drawn. */
export function buildingFootprintLegend(
  classes: Array<{ key: string; label: string; colour: string }>,
  count: number
): MapLegendSpec {
  return {
    id: 'overlay:buildings',
    heading: 'Building footprints',
    subtitle: `${count.toLocaleString()} building${count === 1 ? '' : 's'} drawn`,
    status: 'ok',
    kind: 'categorical',
    items: classes.map((c) => ({ label: c.label, colour: c.colour })),
    note: 'Classified from Sentinel-1 pre/post-event backscatter change over each footprint.',
  }
}

/**
 * The 3D encodings in use. Columns are data; terrain is measured elevation.
 * They are listed separately so neither is mistaken for the other.
 */
export function reliefLegend({
  columns,
  terrain,
}: {
  columns: LayerHeight | null
  terrain: { exaggeration: number } | null
}): MapLegendSpec | null {
  if (!columns && !terrain) return null
  const items: LegendItem[] = []
  if (columns) {
    items.push({ label: columns.label, colour: 'transparent' })
  }
  if (terrain) {
    items.push({
      label: `Terrain: measured elevation (SRTM-based AWS Terrain Tiles), vertical exaggeration ×${terrain.exaggeration}`,
      colour: 'transparent',
    })
  }
  return {
    id: 'relief',
    heading: '3D view',
    status: 'ok',
    kind: 'note',
    items,
    note: columns
      ? 'Column height is a data encoding of the active layer, not ground elevation. Districts without a value stay flat and grey.'
      : undefined,
  }
}
