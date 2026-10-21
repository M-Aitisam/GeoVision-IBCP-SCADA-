// packages/dashboard/src/lib/roles.test.ts
//
// The role ladder. These are visibility rules only — the backend enforces the
// same hierarchy independently in app/core/deps.py — but getting them wrong
// locked a super_admin out of the entire admin panel, so they are worth
// pinning down.
import { describe, expect, it } from 'vitest'

import {
  canManageRoleOf,
  canOperate,
  isAdmin,
  isSuperAdmin,
  roleSatisfies,
} from './roles'

describe('roleSatisfies', () => {
  it('admits a tier above the one a page asks for', () => {
    // The actual regression: roles={['admin']} must admit a super_admin.
    expect(roleSatisfies('super_admin', ['admin'])).toBe(true)
    expect(roleSatisfies('super_admin', ['admin', 'operator'])).toBe(true)
    expect(roleSatisfies('admin', ['operator'])).toBe(true)
  })

  it('refuses a tier below the one a page asks for', () => {
    expect(roleSatisfies('operator', ['admin'])).toBe(false)
    expect(roleSatisfies('viewer', ['operator'])).toBe(false)
    expect(roleSatisfies('user', ['admin'])).toBe(false)
  })

  it('treats an empty or absent requirement as open to any signed-in user', () => {
    expect(roleSatisfies('viewer', undefined)).toBe(true)
    expect(roleSatisfies('viewer', [])).toBe(true)
  })

  it('fails closed on an unrecognised role', () => {
    expect(roleSatisfies('nonsense', ['viewer'])).toBe(false)
    expect(roleSatisfies(null, ['viewer'])).toBe(false)
    expect(roleSatisfies(undefined, ['admin'])).toBe(false)
  })

  it('matches an unrecognised requirement literally, never by rank', () => {
    // A typo in a roles list must not silently admit everyone above it.
    expect(roleSatisfies('super_admin', ['adminn'])).toBe(false)
    expect(roleSatisfies('adminn', ['adminn'])).toBe(true)
  })

  it('is case insensitive, since role casing varies across the API', () => {
    expect(roleSatisfies('SUPER_ADMIN', ['admin'])).toBe(true)
    expect(roleSatisfies('Admin', ['OPERATOR'])).toBe(true)
  })
})

describe('the named helpers', () => {
  it('counts both administrative tiers as admin', () => {
    expect(isAdmin('super_admin')).toBe(true)
    expect(isAdmin('admin')).toBe(true)
    expect(isAdmin('operator')).toBe(false)
  })

  it('counts both administrative tiers as operators', () => {
    expect(canOperate('super_admin')).toBe(true)
    expect(canOperate('admin')).toBe(true)
    expect(canOperate('operator')).toBe(true)
    expect(canOperate('user')).toBe(false)
  })

  it('reserves isSuperAdmin to the seeded tier', () => {
    expect(isSuperAdmin('super_admin')).toBe(true)
    expect(isSuperAdmin('admin')).toBe(false)
  })
})

describe('canManageRoleOf', () => {
  it('lets a super_admin manage anyone, including another administrator', () => {
    expect(canManageRoleOf('super_admin', 'admin')).toBe(true)
    expect(canManageRoleOf('super_admin', 'super_admin')).toBe(true)
    expect(canManageRoleOf('super_admin', 'viewer')).toBe(true)
  })

  it('stops a plain admin at the administrative tier', () => {
    // Mirrors assign_role: only a super_admin touches another administrator.
    expect(canManageRoleOf('admin', 'admin')).toBe(false)
    expect(canManageRoleOf('admin', 'super_admin')).toBe(false)
    expect(canManageRoleOf('admin', 'operator')).toBe(true)
    expect(canManageRoleOf('admin', 'viewer')).toBe(true)
  })

  it('gives a non-administrator no management rights at all', () => {
    expect(canManageRoleOf('operator', 'viewer')).toBe(false)
    expect(canManageRoleOf(null, 'viewer')).toBe(false)
  })
})
