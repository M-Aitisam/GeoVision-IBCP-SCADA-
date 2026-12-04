// packages/dashboard/src/lib/map3d.ts
//
// Pure numbers behind the 3D district map, kept apart from MapLibre so they
// can be tested without WebGL.
//
// Column height is a DATA encoding of the active layer: it is never elevation
// and the legend says so. Real relief comes only from the terrain tiles.

/** Public AWS Open Data terrain tiles (Terrarium-encoded PNG, no key, CORS open). */
export const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
/** Vertical exaggeration applied to measured terrain; stated in the legend. */
export const TERRAIN_EXAGGERATION = 1.5

/** Tallest column at country zoom, metres (the 3D map scales heights down as it zooms in). */
export const MAX_COLUMN_M = 120_000
/** Shortest column for a district WITH a value, so a low value is not mistaken for none. */
export const MIN_COLUMN_M = 2_500
/** Height of the flat slab drawn for districts with no value. */
export const NO_VALUE_SLAB_M = 300

/**
 * Column height in metres for a value, against a fixed domain (0–100 scores)
 * or the range of values shown. Districts with no value get a flat slab.
 */
export function columnHeight(value: number | null | undefined, domain: [number, number] | null): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return NO_VALUE_SLAB_M
  const middle = Math.round(MIN_COLUMN_M + (MAX_COLUMN_M - MIN_COLUMN_M) / 2)
  if (!domain) return middle
  const [lo, hi] = domain
  if (hi - lo < 1e-9) return middle
  const t = Math.min(1, Math.max(0, (value - lo) / (hi - lo)))
  return Math.round(MIN_COLUMN_M + t * (MAX_COLUMN_M - MIN_COLUMN_M))
}

/** The domain to scale heights over: the layer's own, else the values present. */
export function heightDomain(
  fixed: [number, number] | null,
  values: Array<number | null>
): [number, number] | null {
  if (fixed) return fixed
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (finite.length === 0) return null
  return [Math.min(...finite), Math.max(...finite)]
}
