import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatPlace, parsePin, placeName, regionAt } from './reportLocation'

// Two squares side by side; B has a hole in the middle.
const square = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
]
const features = [
  { geometry: { type: 'Polygon', coordinates: [square(68, 28, 69, 29)] }, properties: { region_id: 'A' } },
  {
    geometry: { type: 'MultiPolygon', coordinates: [[square(69, 28, 70, 29), square(69.4, 28.4, 69.6, 28.6)]] },
    properties: { region_id: 'B' },
  },
  { geometry: null, properties: { region_id: 'C' } },
]

describe('regionAt', () => {
  it('finds the district containing the point (lat, lng order)', () => {
    expect(regionAt(features, 28.5, 68.5)).toBe('A')
    expect(regionAt(features, 28.2, 69.8)).toBe('B')
  })
  it('treats holes and outside points as no district', () => {
    expect(regionAt(features, 28.5, 69.5)).toBeNull()
    expect(regionAt(features, 30, 68.5)).toBeNull()
  })
})

describe('parsePin', () => {
  it('accepts valid coordinates', () => {
    expect(parsePin('28.37', ' 68.30 ')).toEqual({ lat: 28.37, lng: 68.3 })
  })
  it('rejects blanks, text and out-of-range values', () => {
    expect(parsePin('', '68')).toBeNull()
    expect(parsePin('abc', '68')).toBeNull()
    expect(parsePin('95', '68')).toBeNull()
    expect(parsePin('28', '190')).toBeNull()
  })
})

describe('formatPlace', () => {
  // Shapes as returned for Pakistan on 2026-12-10.
  it('gives village, tehsil, district and province, without the division', () => {
    expect(
      formatPlace({
        village: 'Qaidi Shaakh',
        municipality: 'Jhat Pat Tehsil',
        county: 'Jafarabad District',
        state_district: 'Nasirabad Division',
        state: 'Balochistan',
      })
    ).toBe('Qaidi Shaakh, Jhat Pat Tehsil, Jafarabad District, Balochistan')
  })
  it('gives area and town in cities, without repeats', () => {
    expect(
      formatPlace({
        suburb: 'Model Cooperative Housing Society',
        city: 'Okara',
        subdistrict: 'Okara Tehsil',
        county: 'Okara District',
        state: 'Punjab',
      })
    ).toBe('Model Cooperative Housing Society, Okara, Okara Tehsil, Okara District, Punjab')
    expect(formatPlace({ city: 'Okara', county: 'okara', state: 'Punjab' })).toBe('Okara, Punjab')
  })
  it('returns null when nothing is known', () => {
    expect(formatPlace({})).toBeNull()
    expect(formatPlace(undefined)).toBeNull()
  })
})

describe('placeName', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('asks for English names of the given point and caches the answer', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ address: { town: 'Dera Allah Yar', state: 'Balochistan' } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await placeName(28.37, 68.3)).toBe('Dera Allah Yar, Balochistan')
    expect(await placeName(28.37001, 68.30001)).toBe('Dera Allah Yar, Balochistan')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('lat=28.370000')
    expect(url).toContain('lon=68.300000')
    expect(url).toContain('accept-language=en')
  })

  it('throws when the service fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }))
    await expect(placeName(10, 10)).rejects.toThrow('503')
  })
})
