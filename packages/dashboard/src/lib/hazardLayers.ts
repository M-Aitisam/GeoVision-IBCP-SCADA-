// packages/dashboard/src/lib/hazardLayers.ts
//
// What each map layer shows, where its values come from, and whether it has
// anything to show at all. Pure functions: the 2D map, the 3D map, the legend,
// the popup and the details panel all read from the same LayerView, so they
// cannot disagree.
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
import type { ClassBand, HazardRegion, RegionSummary, RiskBand } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'
import {
  bandRangeLabels,
  DROUGHT_TIER_BANDS,
  DAMAGE_LEVELS,
  FLOOD_NEW_WATER_BANDS,
  HAZARD_SCORE_BANDS,
  RISK_SCORE_BANDS,
  SPI_CLASSES,
  STEP_COLOURS,
  severityColour,
  severityLabel,
  spiClass,
} from './severity'

export type HazardLayerKey =
  | 'drought'
  | 'ndvi'
  | 'ndwi'
  | 'spi'
  | 'lst'
  | 'rain'
  | 'heat'
  | 'crop'
  | 'flood'
  | 'damage'
  | 'risk'

export const HAZARD_LAYERS: Array<{ key: HazardLayerKey; label: string; source: string }> = [
  { key: 'drought', label: 'Drought', source: 'Module 9.2 drought score (/features/drought)' },
  { key: 'ndvi', label: 'NDVI', source: 'MODIS MOD13Q1 NDVI, latest composite (/geovision/regions)' },
  {
    key: 'ndwi',
    label: 'NDWI',
    source: 'Normalised difference water index. Not produced by the ingestion pipeline.',
  },
  { key: 'spi', label: 'SPI', source: 'SPI computed by Module 9.2 from CHIRPS rainfall' },
  { key: 'lst', label: 'LST', source: 'MODIS MOD11A2 daytime land surface temperature, °C' },
  { key: 'rain', label: 'Rainfall', source: 'CHIRPS rainfall summed over the last 3 months (/geovision/regions)' },
  { key: 'heat', label: 'Heat stress', source: 'Heat stress hazard score, latest analytics cycle (/intelligence/hazards)' },
  {
    key: 'crop',
    label: 'Crop stress',
    source:
      'Agricultural (crop) stress hazard score from NDVI, EVI, rainfall and LST anomalies, latest analytics cycle (/intelligence/hazards)',
  },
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
  crop?: Map<string, HazardRegion>
  damage?: Map<string, HazardRegion>
  risk?: Map<string, HazardRegion>
  /** Risk bands as /intelligence/hazards served them, when it did. */
  riskBands?: RiskBand[]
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
  /** The value range this colour stands for, in the layer's units. */
  range?: string
}

export interface LayerLegend {
  /** Descriptive title: classification, units and direction. */
  title: string
  /** Short heading for the map legend card, e.g. "NDVI — Vegetation health". */
  heading: string
  /** Discrete classes, or buckets of a continuous ramp. */
  kind: 'categorical' | 'gradient'
  items: LegendItem[]
  /** One line on how the classes were decided, where it is not obvious. */
  note?: string
}

/**
 * What a 3D column's height stands for. Heights are a data encoding drawn on
 * top of the map, never terrain: the 3D view says so next to the legend.
 */
export interface LayerHeight {
  /** A number per district, or null when the district has no value. */
  valueFor: (regionId: string) => number | null
  /** Fixed scale for bounded scores (0–100); null = stretch over the values shown. */
  domain: [number, number] | null
  /** e.g. "Height: risk score 0–100 (taller = higher risk)". */
  label: string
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
  legend: LayerLegend
  height: LayerHeight
}

const NO_DATA_ITEM: LegendItem = { label: 'No data', colour: STEP_COLOURS.unknown }

const NO_HEIGHT: LayerHeight = { valueFor: () => null, domain: null, label: 'No values to raise' }

function fmt(value: number | null | undefined, decimals: number, unit = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'No data'
  return `${value.toFixed(decimals)}${unit ? ` ${unit}` : ''}`
}

const HAZARD_LEGEND_TITLES: Record<'flood' | 'heat' | 'crop' | 'damage' | 'risk', string> = {
  flood: 'Flood hazard level (backend)',
  heat: 'Heat stress level (backend, 0–100, higher = more severe)',
  crop: 'Crop stress level (backend, 0–100, higher = more severe)',
  // The title says "of built-up area" because the index is an area statistic.
  // Labelling it "building damage" alone would invite reading the classes as
  // counts of buildings, which Sentinel-1 GRD cannot support.
  damage: 'Damage class of built-up area (backend, area-level not per-building)',
  risk: 'Risk level (backend)',
}

const HAZARD_HEADINGS: Record<'flood' | 'heat' | 'crop' | 'damage' | 'risk', string> = {
  flood: 'Flood — hazard level',
  heat: 'Heat stress',
  crop: 'Agricultural stress — crop condition',
  damage: 'Building damage — built-up area',
  risk: 'Combined multi-hazard risk',
}

/** Legend rows for levels given lowest first, each with its range text. */
function bandItems(
  bands: Array<{ level: string; min: number }>,
  format: (v: number) => string,
  unit = ''
): LegendItem[] {
  const ranges = bandRangeLabels(
    bands.map((b) => b.min),
    format
  )
  // Most severe first, so the legend reads top-down like a warning scale.
  return bands
    .map((b, i) => ({
      label: severityLabel(b.level),
      colour: severityColour(b.level),
      range: `${ranges[i]}${unit}`,
    }))
    .reverse()
}

/** Risk legend rows from the served bands, or the mirrored fallback. */
function riskItems(served: RiskBand[] | undefined): LegendItem[] {
  if (served && served.length > 0) {
    return served
      .slice()
      .sort((a, b) => b.min_score - a.min_score)
      .map((b) => ({
        label: severityLabel(b.level),
        colour: severityColour(b.level),
        range: `${b.min_score}–${b.max_score}`,
      }))
  }
  return bandItems(RISK_SCORE_BANDS, String)
}

function hazardView(
  key: 'flood' | 'heat' | 'crop' | 'damage' | 'risk',
  rows: Map<string, HazardRegion> | undefined,
  label: string,
  source: string,
  riskBands?: RiskBand[]
): LayerView {
  const all = rows ? Array.from(rows.values()) : []
  const scored = all.filter((r) => r.score !== null && r.score !== undefined)
  let reason: string | null = null
  if (all.length === 0) {
    reason = `No ${label.toLowerCase()} scores have been computed yet.`
  } else if (scored.length === 0) {
    reason = `${all.length} districts were assessed in the latest cycle, but none had enough input data for a score (INSUFFICIENT_DATA).`
  }

  let items: LegendItem[]
  let note: string | undefined
  if (key === 'risk') {
    items = riskItems(riskBands)
    note = 'Score 0–100 fused from the hazards that were assessed; an unassessed hazard is left out, never scored as zero.'
  } else if (key === 'flood') {
    items = bandItems(FLOOD_NEW_WATER_BANDS, (v) => `${Math.round(v * 100)}%`, ' new water')
    note = 'Level from new surface water (Sentinel-1) as a share of the district, against its own seasonal baseline.'
  } else if (key === 'damage') {
    items = DAMAGE_LEVELS.map((l) => ({ label: severityLabel(l), colour: severityColour(l) })).reverse()
  } else {
    items = bandItems(HAZARD_SCORE_BANDS, String)
    note = 'Score 0–100, higher = more severe; lower bound of each band inclusive.'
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
      heading: HAZARD_HEADINGS[key],
      kind: 'categorical',
      items: [...items, NO_DATA_ITEM],
      note,
    },
    height: {
      valueFor: (id) => {
        const score = rows?.get(id)?.score
        return score === null || score === undefined ? null : score
      },
      domain: [0, 100],
      label: `Height: ${label.toLowerCase()} score 0–100 (taller = more severe)`,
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
          heading: 'Drought — Module 9.2 score',
          kind: 'categorical',
          items: [
            ...DROUGHT_TIER_BANDS.map((b) => ({
              label: b.tier,
              colour: severityColour(b.tier),
              range: `${b.min}–${b.max}`,
            })),
            NO_DATA_ITEM,
          ],
          note: 'Weekly score from NDVI (40%), SPI (40%) and LST anomaly (20%). A tier changes only after two consecutive weeks agree.',
        },
        height: {
          // Inverted so that taller means drier, the direction a hazard map is read in.
          valueFor: (id) => {
            const row = data.drought?.get(id)
            return row ? 100 - row.drought_score : null
          },
          domain: [0, 100],
          label: 'Height: 100 − drought score (taller = drier)',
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
        heading: 'SPI — Standardised precipitation index',
        kind: 'categorical',
        // SPI class labels already carry their ranges, e.g. "Very wet (1.5 to 2.0)".
        items: [
          ...SPI_CLASSES.map((c) => {
            const match = /^(.*) \((.*)\)$/.exec(c.label)
            return match ? { label: match[1], colour: c.colour, range: match[2] } : { label: c.label, colour: c.colour }
          }),
          NO_DATA_ITEM,
        ],
        note: '30-day CHIRPS rainfall against the same window in at least 10 earlier years.',
      },
      height: {
        valueFor: (id) => {
          const spi = data.drought?.get(id)?.spi_value
          return spi === null || spi === undefined ? null : -spi
        },
        domain: null,
        label: 'Height: −SPI, stretched over the values shown (taller = drier)',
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
    // Bands arrive highest-first; their ranges are built lowest-first.
    const ranges = bandRangeLabels(
      bands.map((b) => b.min).reverse(),
      (v) => v.toFixed(2)
    ).reverse()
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
        heading: 'NDVI — Vegetation health',
        kind: 'categorical',
        items: [
          // The palette runs low→high; bands run high→low.
          ...bands.map((b, i) => ({
            label: b.label,
            colour: palette[Math.max(0, palette.length - 1 - i)] ?? STEP_COLOURS.unknown,
            range: ranges[i],
          })),
          NO_DATA_ITEM,
        ],
        note: 'MODIS 16-day composite, district mean. Index −1 to 1; bare soil and water sit below 0.15.',
      },
      height: { valueFor: value, domain: null, label: 'Height: NDVI, stretched over the values shown (taller = greener)' },
    }
  }

  if (key === 'ndwi') {
    // Nothing in the pipeline computes NDWI. The layer exists so the question
    // "where is the water index?" gets an answer on the map instead of silence.
    return {
      key,
      label: meta.label,
      source: meta.source,
      available: false,
      unavailableReason:
        'NDWI is not computed or stored by the ingestion pipeline (no Sentinel-2 green/NIR water index), so there is nothing to map. Surface water is shown by the Flood layer from Sentinel-1 radar instead.',
      valueCount: 0,
      colourFor: () => null,
      valueText: () => 'Not available',
      legend: {
        title: 'NDWI (not available)',
        heading: 'NDWI — Water index',
        kind: 'categorical',
        items: [NO_DATA_ITEM],
      },
      height: NO_HEIGHT,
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
        heading: 'Land surface temperature — day',
        kind: 'gradient',
        items: scale
          ? [
              ...scale.ramp.map((colour, i) => ({
                label: `${scale.stops[i].toFixed(1)} – ${scale.stops[i + 1].toFixed(1)} °C`,
                colour,
              })),
              NO_DATA_ITEM,
            ]
          : [NO_DATA_ITEM],
        note: 'Ramp stretched over the districts shown: there is no climate-independent "hot" threshold.',
      },
      height: { valueFor: value, domain: null, label: 'Height: daytime LST, stretched over the values shown (taller = hotter)' },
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
        heading: 'Rainfall — last 3 months',
        kind: 'gradient',
        items: scale
          ? [
              ...scale.ramp.map((colour, i) => ({
                label: `${scale.stops[i].toFixed(0)} – ${scale.stops[i + 1].toFixed(0)} mm`,
                colour,
              })),
              NO_DATA_ITEM,
            ]
          : [NO_DATA_ITEM],
        note: 'Ramp stretched over the districts shown.',
      },
      height: { valueFor: value, domain: null, label: 'Height: rainfall total, stretched over the values shown (taller = wetter)' },
    }
  }

  const source =
    key === 'flood'
      ? data.flood
      : key === 'heat'
        ? data.heat
        : key === 'crop'
          ? data.crop
          : key === 'damage'
            ? data.damage
            : data.risk
  return hazardView(key, source, meta.label, meta.source, data.riskBands)
}
