import { describe, expect, it } from 'vitest'
import {
  GPS_FAIR_M, GPS_GOOD_M, MARKER_STYLE, bearingDeg, compass, formatArea, formatDistance, geoUri, geolocationError,
  googleMapsDirections, gpsQuality, haversineM, markerKind, osmDirections, parseCoordinates, ringAreaHa, targetOf,
  type LngLat,
} from './fieldops'

describe('area', () => {
  it('matches the backend formula for a 0.01° square at the equator (~123.9 ha)', () => {
    const ring: LngLat[] = [[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]]
    expect(ringAreaHa(ring)).toBeCloseTo(123.9, 0)
  })
  it('matches PostGIS for the Lahore test field to within 1% (PostGIS: 12.65 ha)', () => {
    const ring: LngLat[] = [[74.43, 31.4], [74.434, 31.4], [74.434, 31.403], [74.43, 31.403]]
    expect(Math.abs(ringAreaHa(ring) - 12.65) / 12.65).toBeLessThan(0.01)
  })
  it('is zero below three corners and independent of winding', () => {
    expect(ringAreaHa([[0, 0], [1, 1]])).toBe(0)
    const cw: LngLat[] = [[0, 0], [0, 0.01], [0.01, 0.01], [0.01, 0]]
    expect(ringAreaHa(cw)).toBeCloseTo(ringAreaHa([...cw].reverse()), 6)
  })
  it('formats hectares and acres', () => {
    expect(formatArea(12.65)).toBe('12.7 ha (31.3 acres)')
    expect(formatArea(null)).toBe('—')
  })
})

describe('distance and direction', () => {
  it('Lahore to Karachi is about 1,030 km, roughly south-west', () => {
    const d = haversineM(31.5497, 74.3436, 24.8607, 67.0104)
    expect(d / 1000).toBeGreaterThan(1000)
    expect(d / 1000).toBeLessThan(1060)
    expect(compass(bearingDeg(31.5497, 74.3436, 24.8607, 67.0104))).toBe('SW')
  })
  it('formats metres and kilometres', () => {
    expect(formatDistance(420.4)).toBe('420 m')
    expect(formatDistance(1530)).toBe('1.53 km')
    expect(formatDistance(25_400)).toBe('25.4 km')
    expect(formatDistance(undefined)).toBe('—')
  })
})

describe('GPS', () => {
  it('never calls a poor or unknown fix good', () => {
    expect(gpsQuality(GPS_GOOD_M)).toBe('good')
    expect(gpsQuality(GPS_GOOD_M + 1)).toBe('fair')
    expect(gpsQuality(GPS_FAIR_M + 1)).toBe('poor')
    expect(gpsQuality(null)).toBe('unknown')
    expect(gpsQuality(Number.NaN)).toBe('unknown')
  })
  it('explains permission denied, unavailable and timeout differently', () => {
    const msgs = [1, 2, 3, undefined].map(geolocationError)
    expect(new Set(msgs).size).toBe(4)
    expect(msgs[0]).toMatch(/denied/)
  })
})

describe('coordinates', () => {
  it.each([
    ['31.5497, 74.3436', { lat: 31.5497, lon: 74.3436 }],
    ['31.5497 74.3436', { lat: 31.5497, lon: 74.3436 }],
    ['  -12.5;130.1 ', { lat: -12.5, lon: 130.1 }],
  ])('parses %s', (input, want) => expect(parseCoordinates(input)).toEqual(want))
  it.each(['', '31.5', '91, 10', '10, 181', 'a, b', '1, 2, 3'])('refuses %s', (input) => expect(parseCoordinates(input)).toBeNull())
})

describe('markers', () => {
  it('shows completion and pending before origin', () => {
    expect(markerKind({ status: 'verified', source: 'ai' })).toBe('completed')
    expect(markerKind({ status: 'pending_approval', source: 'officer' })).toBe('pending')
    expect(markerKind({ status: 'submitted', source: 'admin' })).toBe('pending')
    expect(markerKind({ status: 'cancelled', source: 'admin' })).toBe('closed')
    expect(markerKind({ status: 'assigned', source: 'ai' })).toBe('ai')
    expect(markerKind({ status: 'in_progress', source: 'officer' })).toBe('officer')
    expect(markerKind({ status: 'accepted', source: 'admin' })).toBe('admin')
  })
  it('gives every marker kind a distinct colour and shape (colour is never the only cue)', () => {
    const styles = Object.values(MARKER_STYLE)
    expect(new Set(styles.map((s) => s.colour)).size).toBe(styles.length)
    expect(new Set(styles.map((s) => s.shape)).size).toBe(styles.length)
  })
})

describe('navigation', () => {
  it('builds provider links to the exact point', () => {
    expect(googleMapsDirections(31.5, 74.3)).toContain('destination=31.500000,74.300000')
    expect(osmDirections(31.5, 74.3, { lat: 31.4, lon: 74.2 })).toContain('route=31.400000%2C74.200000%3B31.500000%2C74.300000')
    expect(geoUri(31.5, 74.3, 'Field A')).toBe('geo:31.500000,74.300000?q=31.500000,74.300000(Field%20A)')
  })
  it('falls back to the district point, marked inexact, when a task has no location', () => {
    expect(targetOf({ latitude: 1, longitude: 2 })).toEqual({ lat: 1, lon: 2, exact: true })
    expect(targetOf({ latitude: null, longitude: null, district_lat: 3, district_lon: 4 })).toEqual({ lat: 3, lon: 4, exact: false })
    expect(targetOf({ latitude: null, longitude: null })).toBeNull()
  })
})
