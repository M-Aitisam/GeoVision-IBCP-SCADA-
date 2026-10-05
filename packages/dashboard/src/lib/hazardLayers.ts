// packages/dashboard/src/lib/hazardLayers.ts
//
// What each map layer shows, where its values come from, and whether it has
// anything to show at all. Pure functions: the map, the legend, the popup and
// the details panel all read from the same LayerView, so they cannot disagree.
//
// A layer with no data is reported as unavailable WITH a reason. It never
// falls back to a placeholder value or a neutral colour that would read as
// "normal".
import {
  buildContinuousScale,
  categoricalColour,
  continuousColour,
  paletteFor,
} from '@/components/geovision/mapScales'
import type { ClassBand, HazardRegion, RegionSummary } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'
import {
  DROUGHT_TIERS,
  DAMAGE_LEVELS,
  FLOOD_LEVELS,
  HAZARD_LEVELS,
  RISK_LEVELS,
  SPI_CLASSES,
  STEP_COLOURS,
  severityColour,
  severityLabel,
  spiClass,
} from './severity'

export type HazardLayerKey =
  | 'drought'
  | 'ndvi'
  | 'spi'
  | 'lst'
  | 'rain'
  | 'heat'
  | 'flood'
  | 'damage'
  | 'risk'

export const HAZARD_LAYERS: Array<{ key: HazardLayerKey; label: string; source: string }> = [
  { key: 'drought', label: 'Drought', source: 'Module 9.2 drought score (/features/drought)' },
  { key: 'ndvi', label: 'NDVI', source: 'MODIS MOD13Q1 NDVI, latest composite (/geovision/regions)' },
  { key: 'spi', label: 'SPI', source: 'SPI computed by Module 9.2 from CHIRPS rainfall' },
  { key: 'lst', label: 'LST', source: 'MODIS MOD11A2 daytime land surface temperature, °C' },
  { key: 'rain', label: 'Rainfall', source: 'CHIRPS rainfall summed over the last 3 months (/geovision/regions)' },
  { key: 'heat', label: 'Heat stress', source: 'Heat stress hazard score, latest analytics cycle (/intelligence/hazards)' },
  { key: 'flood', label: 'Flood', source: 'Flood hazard score, latest analytics cycle (/intelligence/hazards)' },
  {
    key: 'damage',
    label: 'Building damage',
    source:
      'Area-level damage index from Sentinel-1 amplitude change over built-up surface (/intelligence/damage). Not a per-building count.',
  },
  { key: 'risk', label: 'Risk', source: 'Multi-hazard risk index, latest analytics cycle' },
]

export interface LayerData {
  drought?: Map<string, DroughtScoreItem>
  regions?: Map<string, RegionSummary>
  ndviBands?: ClassBand[]
  flood?: Map<string, HazardRegion>
  heat?: Map<string, HazardRegion>
  damage?: Map<string, HazardRegion>
  risk?: Map<string, HazardRegion>
}

/**
 * The layer to open on: the first in `order` that has data, so the map lands
 * on real values rather than on an all-grey layer. Falls back to the first key.
 */
export function firstAvailableLayer(
  views: Record<HazardLayerKey, LayerView>,
  order: HazardLayerKey[] = HAZARD_LAYERS.map((l) => l.key)
): HazardLayerKey {
  return order.find((k) => views[k]?.available) ?? order[0]
}

export interface LegendItem {
  label: string
  colour: string
}

export interface LayerView {
  key: HazardLayerKey
  label: string
  source: string
  available: boolean
  /** Why nothing is shown, when `available` is false. */
  unavailableReason: string | null
  /** Number of districts that actually have a value on this layer. */
  valueCount: number
  colourFor: (regionId: string) => string | null
  valueText: (regionId: string) => string
  legend: { title: string; items: LegendItem[] }
}

const NO_DATA_ITEM: LegendItem = { label: 'No data', colour: STEP_COLOURS.unknown }

function fmt(value: number | null | undefined, decimals: number, unit = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'No data'
  return `${value.toFixed(decimals)}${unit ? ` ${unit}` : ''}`
}

const HAZARD_LEGEND_TITLES: Record<'flood' | 'heat' | 'damage' | 'risk', string> = {
  flood: 'Flood hazard level (backend)',
  heat: 'Heat stress level (backend, 0–100, higher = more severe)',
  // The title says "of built-up area" because the index is an area statistic.
  // Labelling it "building damage" alone would invite reading the classes as
  // counts of buildings, which Sentinel-1 GRD cannot support.
  damage: 'Damage class of built-up area (backend, area-level not per-building)',
  risk: 'Risk level (backend)',
}

function hazardView(
  key: 'flood' | 'heat' | 'damage' | 'risk',
  rows: Map<string, HazardRegion> | undefined,
  label: string,
  source: string
): LayerView {
  const all = rows ? Array.from(rows.values()) : []
  const scored = all.filter((r) => r.score !== null && r.score !== undefined)
  const levels: readonly string[] =
    key === 'risk'
      ? RISK_LEVELS
      : key === 'flood'
        ? FLOOD_LEVELS
        : key === 'damage'
          ? DAMAGE_LEVELS
          : HAZARD_LEVELS
  let reason: string | null = null
  if (all.length === 0) {
    reason = `No ${label.toLowerCase()} scores have been computed yet.`
  } else if (scored.length === 0) {
    reason = `${all.length} districts were assessed in the latest cycle, but none had enough input data for a score (INSUFFICIENT_DATA).`
  }
  return {
    key,
    label,
    source,
    available: scored.length > 0,
    unavailableReason: reason,
    valueCount: scored.length,
    colourFor: (id) => {
      const row = rows?.get(id)
      return row && row.score !== null ? severityColour(row.level) : null
    },
    valueText: (id) => {
      const row = rows?.get(id)
      if (!row) return 'Not assessed'
      if (row.score === null) return severityLabel(row.level)
      return `${severityLabel(row.level)} · ${Math.round(row.score)}/100`
    },
    legend: {
      title: HAZARD_LEGEND_TITLES[key],
      items: [...levels.map((l) => ({ label: severityLabel(l), colour: severityColour(l) })), NO_DATA_ITEM],
    },
  }
}

export function buildLayerView(key: HazardLayerKey, data: LayerData): LayerView {
  const meta = HAZARD_LAYERS.find((l) => l.key === key)!

  if (key === 'drought' || key === 'spi') {
    const items = data.drought ? Array.from(data.drought.values()) : []
    if (key === 'drought') {
      return {
        key,
        label: meta.label,
        source: meta.source,
        available: items.length > 0,
        unavailableReason:
          items.length > 0
            ? null
            : 'No drought scores have been computed yet. The Module 9.2 job skips any district whose NDVI, LST or rainfall record cannot support a score, rather than guessing.',
        valueCount: items.length,
        colourFor: (id) => {
          const row = data.drought?.get(id)
          return row ? severityColour(row.severity) : null
        },
        valueText: (id) => {
          const row = data.drought?.get(id)
          return row ? `${row.severity} · ${row.drought_score}/100` : 'No score'
        },
        legend: {
          title: 'Drought tier (score 0–100, higher = healthier)',
          items: [...DROUGHT_TIERS.map((t) => ({ label: t, colour: severityColour(t) })), NO_DATA_ITEM],
        },
      }
    }
    const withSpi = items.filter((r) => r.spi_value !== null && r.spi_value !== undefined)
    return {
      key,
      label: meta.label,
      source: meta.source,
      available: withSpi.length > 0,
      unavailableReason:
        withSpi.length > 0
          ? null
          : 'No SPI values are stored. SPI is produced by the drought job, which needs a complete 30-day rainfall window plus at least 10 prior years for the same window.',
      valueCount: withSpi.length,
      colourFor: (id) => spiClass(data.drought?.get(id)?.spi_value)?.colour ?? null,
      valueText: (id) => fmt(data.drought?.get(id)?.spi_value, 2),
      legend: {
        title: 'SPI class (McKee et al. 1993)',
        items: [...SPI_CLASSES.map((c) => ({ label: c.label, colour: c.colour })), NO_DATA_ITEM],
      },
    }
  }

  if (key === 'ndvi') {
    const bands = data.ndviBands ?? []
    const palette = paletteFor('ndvi')
    const value = (id: string) => data.regions?.get(id)?.metrics.ndvi?.value ?? null
    const count = data.regions
      ? Array.from(data.regions.keys()).filter((id) => value(id) !== null).length
      : 0
    return {
      key,
      label: meta.label,
      source: meta.source,
      available: count > 0,
      unavailableReason: count > 0 ? null : 'No NDVI observations in the last 3 months.',
      valueCount: count,
      colourFor: (id) => {
        const v = value(id)
        return v === null ? null : categoricalColour(v, bands, palette)
      },
      valueText: (id) => fmt(value(id), 3),
      legend: {
        title: 'NDVI band (server classification)',
        items: [
          // Bands arrive highest-first; the palette runs low→high.
          ...bands.map((b, i) => ({
            label: `${b.label} (≥ ${b.min})`,
            colour: palette[Math.max(0, palette.length - 1 - i)] ?? STEP_COLOURS.unknown,
          })),
          NO_DATA_ITEM,
        ],
      },
    }
  }

  if (key === 'lst') {
    const value = (id: string) => data.regions?.get(id)?.metrics.lst_day_c?.value ?? null
    const values = data.regions
      ? Array.from(data.regions.keys()).map(value).filter((v): v is number => v !== null)
      : []
    const scale = buildContinuousScale(values, 'lst_day_c')
    return {
      key,
      label: meta.label,
      source: meta.source,
      available: values.length > 0,
      unavailableReason: values.length > 0 ? null : 'No land surface temperature observations in the last 3 months.',
      valueCount: values.length,
      colourFor: (id) => {
        const v = value(id)
        return v === null ? null : continuousColour(v, scale)
      },
      // Raw temperature, labelled as such. This layer is NOT an anomaly.
      valueText: (id) => fmt(value(id), 1, '°C'),
      legend: {
        title: 'Daytime LST, °C (raw temperature, not anomaly)',
        items: scale
          ? [
              ...scale.ramp.map((colour, i) => ({
                label: `${scale.stops[i].toFixed(1)} – ${scale.stops[i + 1].toFixed(1)}`,
                colour,
              })),
              NO_DATA_ITEM,
            ]
          : [NO_DATA_ITEM],
      },
    }
  }

  if (key === 'rain') {
    const total = (id: string) => data.regions?.get(id)?.rainfall_window_total ?? null
    const value = (id: string) => {
      const t = total(id)
      return t && t.observations > 0 ? t.value : null
    }
    const values = data.regions
      ? Array.from(data.regions.keys()).map(value).filter((v): v is number => v !== null)
      : []
    const scale = buildContinuousScale(values, 'rainfall_mm')
    return {
      key,
      label: meta.label,
      source: meta.source,
      available: values.length > 0,
      unavailableReason: values.length > 0 ? null : 'No CHIRPS rainfall observations in the last 3 months.',
      valueCount: values.length,
      colourFor: (id) => {
        const v = value(id)
        return v === null ? null : continuousColour(v, scale)
      },
      // The observation count is part of the value: a total over 15 stored
      // days is not a total over 90, and the text must not imply it is.
      valueText: (id) => {
        const t = total(id)
        if (!t || t.value === null || t.observations === 0) return 'No data'
        return `${t.value.toFixed(1)} mm (sum of ${t.observations} stored day${t.observations === 1 ? '' : 's'})`
      },
      legend: {
        title: 'Rainfall, mm over the last 3 months (stored CHIRPS days only)',
        items: scale
          ? [
              ...scale.ramp.map((colour, i) => ({
                label: `${scale.stops[i].toFixed(0)} – ${scale.stops[i + 1].toFixed(0)}`,
                colour,
              })),
              NO_DATA_ITEM,
            ]
          : [NO_DATA_ITEM],
      },
    }
  }

  const source =
    key === 'flood'
      ? data.flood
      : key === 'heat'
        ? data.heat
        : key === 'damage'
          ? data.damage
          : data.risk
  return hazardView(key, source, meta.label, meta.source)
}
