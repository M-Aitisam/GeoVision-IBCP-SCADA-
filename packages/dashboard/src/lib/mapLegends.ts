// packages/dashboard/src/lib/mapLegends.ts
//
// What the map legend says for each thing drawn on the map. Pure functions:
// the legend is built from the same LayerView the map colours with, so the
// legend cannot describe a different layer, or different classes, than the
// map shows.
//
// A layer with nothing to show gets a legend that says so and why, and no
// colour swatches: a colour key for an empty layer would read as a claim.
import { HEAT_STOPS } from './mapPoints'
import { STEP_COLOURS } from './severity'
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

/**
 * Legend for a district layer (the 2D and 3D district maps).
 *
 * Classification only: each colour and its name. Score ranges, how a score is
 * computed and coverage counts are left off: the people reading the map need
 * the class, not the method. (The ranges stay on the LayerView for the code
 * and tests that need them.)
 */
export function legendForView(view: LayerView, { loading = false }: { loading?: boolean } = {}): MapLegendSpec {
  const title = view.legend.title
  const heading = view.legend.heading
  const base = {
    id: `layer:${view.key}`,
    heading,
    // "Drought" over "Drought level" says the same thing twice.
    subtitle: title && !title.toLowerCase().startsWith(heading.toLowerCase()) ? title : undefined,
    kind: view.legend.kind,
  }
  if (loading) return { ...base, status: 'loading', items: [] }
  if (!view.available) {
    return { ...base, status: 'unavailable', items: [], reason: view.unavailableReason }
  }
  return {
    ...base,
    status: 'ok',
    items: view.legend.items.map(({ label, colour }) => ({ label, colour })),
  }
}

/** Module 9.3 flood extent: one class only, so one colour only. */
export function floodExtentLegend({
  colour,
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
    heading: 'Flooded area',
    subtitle: period ? `Detected ${period}` : undefined,
    status: 'ok',
    kind: 'categorical',
    items: [
      // The radar threshold (thresholdDb) is not shown: it explains how the
      // area was detected, not what the reader should know about it.
      { label: 'Newly flooded land', colour },
      { label: 'Not drawn: no new water detected, or no data', colour: 'transparent' },
    ],
    // The extent is a single class; there is no depth or intensity to grade.
    note: 'Land that is newly under water. Rivers and lakes are not drawn. Shows where water is, not how deep.',
  }
}

/** Legend for the numbered markers and the heatmap. */
export function pointsLegend({ alerts, reports, markers, heat }: { alerts: number; reports: number; markers: boolean; heat: boolean }): MapLegendSpec | null {
  const n = alerts + reports
  if (n === 0 || (!markers && !heat)) return null
  const what = [alerts && `${alerts} active alert${alerts === 1 ? '' : 's'}`, reports && `${reports} field report${reports === 1 ? '' : 's'}`].filter(Boolean).join(', ')
  return {
    id: 'points',
    heading: 'Alerts and reports',
    subtitle: what,
    status: 'ok',
    kind: 'categorical',
    items: markers
      ? [
          { label: 'Low', colour: STEP_COLOURS[0] },
          { label: 'Watch', colour: STEP_COLOURS[1] },
          { label: 'Moderate', colour: STEP_COLOURS[2] },
          { label: 'High', colour: STEP_COLOURS[3] },
          { label: 'Critical', colour: STEP_COLOURS[4] },
        ]
      : [
          { label: 'Few', colour: HEAT_STOPS[0][1] },
          { label: 'Many', colour: HEAT_STOPS[HEAT_STOPS.length - 1][1] },
        ],
    note: markers ? 'A number is how many are at that place.' : undefined,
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
      label: `Terrain: measured elevation (height exaggerated ×${terrain.exaggeration})`,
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
