import { describe, expect, it } from 'vitest'

import { PORTALS, portalByKey, roleFitsPortal } from './portals'

describe('portals', () => {
  it('offers exactly Admin, Operator and Field Officer', () => {
    expect(PORTALS.map((p) => p.title)).toEqual(['Admin', 'Operator', 'Field Officer'])
  })

  it('matches each role to its own portal only', () => {
    expect(roleFitsPortal('admin', 'admin')).toBe(true)
    expect(roleFitsPortal('super_admin', 'admin')).toBe(true)
    expect(roleFitsPortal('operator', 'operator')).toBe(true)
    expect(roleFitsPortal('field_officer', 'field_officer')).toBe(true)
    expect(roleFitsPortal('operator', 'admin')).toBe(false)
    expect(roleFitsPortal('field_officer', 'operator')).toBe(false)
    expect(roleFitsPortal('admin', 'field_officer')).toBe(false)
  })

  it('has no portal for viewer accounts', () => {
    for (const p of PORTALS) {
      expect(roleFitsPortal('viewer', p.key)).toBe(false)
      expect(roleFitsPortal('user', p.key)).toBe(false)
    }
  })

  it('ignores an unknown portal key', () => {
    expect(portalByKey('viewer')).toBeNull()
    expect(roleFitsPortal('viewer', null)).toBe(true)
  })
})
