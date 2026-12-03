// packages/dashboard/src/components/shared/ProtectedRoute.test.tsx
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ user: null as null | { role: string }, isAuthenticated: true, loading: false }))
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

import ProtectedRoute from './ProtectedRoute'
import { visibleSections } from '@/components/shell/navigation'

beforeEach(() => vi.clearAllMocks())

describe('role routing', () => {
  it('sends a field officer away from pages not built for them', () => {
    auth.user = { role: 'field_officer' }
    render(<ProtectedRoute><p>national map</p></ProtectedRoute>)
    expect(screen.queryByText('national map')).not.toBeInTheDocument()
    expect(router.replace).toHaveBeenCalledWith('/officer')
  })

  it('lets a field officer into officer pages', () => {
    auth.user = { role: 'field_officer' }
    render(<ProtectedRoute roles={['field_officer']}><p>my district</p></ProtectedRoute>)
    expect(screen.getByText('my district')).toBeInTheDocument()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('keeps other roles out of officer pages', () => {
    auth.user = { role: 'viewer' }
    render(<ProtectedRoute roles={['field_officer']}><p>my district</p></ProtectedRoute>)
    expect(screen.getByText('Access restricted')).toBeInTheDocument()
  })

  it('lets super_admin into admin pages', () => {
    auth.user = { role: 'super_admin' }
    render(<ProtectedRoute roles={['admin']}><p>users</p></ProtectedRoute>)
    expect(screen.getByText('users')).toBeInTheDocument()
  })

  it('shows super_admin the administration menu, including field report review', () => {
    const items = visibleSections('super_admin').flatMap((s) => s.items.map((i) => i.href))
    expect(items).toContain('/admin/users')
    expect(items).toContain('/admin/field-reports')
    const viewer = visibleSections('viewer').flatMap((s) => s.items.map((i) => i.href))
    expect(viewer).not.toContain('/admin/field-reports')
  })
})
