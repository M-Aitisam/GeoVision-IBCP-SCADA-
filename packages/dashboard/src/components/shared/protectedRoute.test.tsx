// packages/dashboard/src/components/shared/protectedRoute.test.tsx
//
// The gate that decides whether a signed-in account may render a page.
//
// It is a UX guard, not a security boundary — the API re-checks every request
// — but it was doing literal `roles.includes(user.role)`, so a super_admin
// typing /admin/users directly got the "Access restricted" panel on the one
// account that outranks everybody.
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const replace = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
}))

let currentUser: { role: string } | null = { role: 'admin' }
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: currentUser,
    isAuthenticated: currentUser !== null,
    loading: false,
  }),
}))

import ProtectedRoute from './ProtectedRoute'

function renderAs(role: string, roles?: string[]) {
  currentUser = { role }
  return render(
    <ProtectedRoute roles={roles}>
      <p>protected content</p>
    </ProtectedRoute>
  )
}

const allowed = () => screen.queryByText('protected content') !== null

describe('ProtectedRoute role gate', () => {
  it('admits a super_admin to a page marked admin-only', () => {
    renderAs('super_admin', ['admin'])
    expect(allowed()).toBe(true)
  })

  it('admits a super_admin to a page marked admin-or-operator', () => {
    renderAs('super_admin', ['admin', 'operator'])
    expect(allowed()).toBe(true)
  })

  it('still admits a plain admin to an admin-only page', () => {
    renderAs('admin', ['admin'])
    expect(allowed()).toBe(true)
  })

  it('admits an admin to an operator page, as require_operator does', () => {
    renderAs('admin', ['operator'])
    expect(allowed()).toBe(true)
  })

  it.each(['operator', 'user', 'viewer'])('refuses %s on an admin-only page', (role) => {
    renderAs(role, ['admin'])
    expect(allowed()).toBe(false)
    expect(screen.getByText('Access restricted')).toBeInTheDocument()
  })

  it('admits any signed-in role when no roles are given', () => {
    renderAs('viewer')
    expect(allowed()).toBe(true)
  })

  it('names the role the visitor actually holds, so the message is actionable', () => {
    renderAs('operator', ['admin'])
    expect(screen.getByText('operator')).toBeInTheDocument()
  })
})
