// packages/dashboard/src/lib/officer.test.ts
import { describe, expect, it } from 'vitest'
import {
  freshness,
  levelLabel,
  levelTone,
  localNow,
  pickDistrict,
  validateReport,
  type ReportDraft,
} from './officer'
import { FIELD_OFFICER, homeFor, isFieldOfficer, roleSatisfies } from './roles'

const TODAY = new Date('2026-12-03T10:00:00Z')

describe('freshness', () => {
  it('reports age and marks figures older than their limit as outdated', () => {
    expect(freshness('2026-11-30', 10, TODAY)).toEqual({ ageDays: 3, stale: false, label: '3 days ago' })
    const old = freshness('2026-09-30', 10, TODAY)
    expect(old.stale).toBe(true)
    expect(old.label).toBe('outdated · 64 days ago')
  })

  it('treats a missing date as no data, never as current', () => {
    expect(freshness(null, 10, TODAY)).toEqual({ ageDays: null, stale: true, label: 'no data' })
  })

  it('accepts full timestamps', () => {
    expect(freshness('2026-12-03T06:00:00+00:00', 1, TODAY).label).toBe('today')
  })
})

describe('hazard levels', () => {
  it('maps both vocabularies to tones, and missing data to grey', () => {
    expect(levelTone('LOW')).toBe('ok')
    expect(levelTone('MEDIUM')).toBe('watch')
    expect(levelTone('SEVERE')).toBe('high')
    expect(levelTone('CRITICAL')).toBe('critical')
    expect(levelTone('INSUFFICIENT_DATA')).toBe('unknown')
    expect(levelTone(null)).toBe('unknown')
  })

  it('never calls a missing level normal', () => {
    expect(levelLabel(null)).toBe('—')
    expect(levelLabel('INSUFFICIENT_DATA')).toBe('—')
    expect(levelLabel('MODERATE')).toBe('Moderate')
  })
})

describe('pickDistrict', () => {
  it('honours the URL only for an assigned district', () => {
    expect(pickDistrict(['A', 'B'], 'B')).toBe('B')
    expect(pickDistrict(['A', 'B'], 'Z')).toBe('A')
    expect(pickDistrict([], 'A')).toBeNull()
  })
})

const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  region_id: 'A', category: 'flood_observation', title: 'Water on road', description: 'Standing water',
  observed_at: '', location_description: '', latitude: '', longitude: '', severity: '', notes: '', ...over,
})

describe('validateReport', () => {
  it('accepts a complete report', () => {
    expect(validateReport(draft(), ['A'], [], undefined, TODAY)).toEqual({})
  })

  it('refuses an unassigned district and missing fields', () => {
    const e = validateReport(draft({ region_id: 'B', category: '', title: 'x', description: '' }), ['A'])
    expect(Object.keys(e).sort()).toEqual(['category', 'description', 'region_id', 'title'])
  })

  it('refuses a future observation time and half or out-of-range coordinates', () => {
    expect(validateReport(draft({ observed_at: '2027-01-01T10:00' }), ['A'], [], undefined, TODAY).observed_at).toMatch(/future/)
    expect(validateReport(draft({ latitude: '30' }), ['A']).latitude).toMatch(/both/)
    expect(validateReport(draft({ latitude: '95', longitude: '70' }), ['A']).latitude).toMatch(/between/)
  })

  it('checks photo type, size and count', () => {
    const gif = new File(['x'], 'a.gif', { type: 'image/gif' })
    expect(validateReport(draft(), ['A'], [gif]).photos).toMatch(/not a JPEG/)
    const big = new File([new Uint8Array(11)], 'b.jpg', { type: 'image/jpeg' })
    expect(validateReport(draft(), ['A'], [big], { maxBytes: 10, maxCount: 5 }).photos).toMatch(/larger/)
    const jpg = new File(['x'], 'c.jpg', { type: 'image/jpeg' })
    expect(validateReport(draft(), ['A'], [jpg, jpg], { maxBytes: 100, maxCount: 1 }).photos).toMatch(/at most 1/)
  })

  it('formats now for a datetime-local input', () => {
    expect(localNow(TODAY)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  })
})

describe('roles', () => {
  it('sends field officers and administrators to their own dashboards, everyone else to Home', () => {
    expect(homeFor(FIELD_OFFICER)).toBe('/officer')
    expect(homeFor('admin')).toBe('/admin')
    expect(homeFor('operator')).toBe('/admin')
    expect(homeFor('viewer')).toBe('/dashboard')
    expect(homeFor(null)).toBe('/dashboard')
    expect(isFieldOfficer('field_officer')).toBe(true)
  })

  it('lets super_admin through anything admin may reach, and nothing else changes', () => {
    expect(roleSatisfies('super_admin', ['admin'])).toBe(true)
    // The role ladder, as the backend's require_operator admits super_admin.
    expect(roleSatisfies('super_admin', ['operator'])).toBe(true)
    expect(roleSatisfies('admin', ['admin', 'operator'])).toBe(true)
    expect(roleSatisfies('field_officer', ['admin', 'operator'])).toBe(false)
    expect(roleSatisfies(null, ['admin'])).toBe(false)
  })
})
