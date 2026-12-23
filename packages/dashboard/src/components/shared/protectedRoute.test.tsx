// packages/dashboard/src/components/shared/protectedRoute.test.tsx
//
// The gate that decides whether a signed-in account may render a page.
//
// It is a UX guard, not a security boundary — the API re-checks every request
// — but it was doing literal `roles.includes(user.role)`, so a super_admin
// typing /admin/users directly got the "Access restricted" panel on the one
// account that outranks everybody.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const replace = vi.fn()
let pathname = '/admin/users/'
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => pathname,
}))

let currentUser: { role: string } | null = { role: 'admin' }
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: currentUser,
    isAuthenticated: currentUser !== null,
    loading: false,
  }),
}))

// The configured page policy, as /admin/settings/my-pages reports it. null is
// "not yet known", which permits.
let allowedPages: string[] | null = null
vi.mock('@/hooks/usePagePermissions', () => ({
  useMyPages: () => ({ keys: allowedPages, loading: false }),
}))

import ProtectedRoute from './ProtectedRoute'
import { visibleSections } from '@/components/shell/navigation'

function renderAs(role: string, roles?: string[]) {
  currentUser = { role }
  return render(
    <ProtectedRoute roles={roles}>
      <p>protected content</p>
    </ProtectedRoute>
  )
}

const allowed = () => screen.queryByText('protected content') !== null

afterEach(() => {
  vi.clearAllMocks()
  pathname = '/admin/users/'
  allowedPages = null
})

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

// The second gate, independent of the role ladder: what a super_admin
// configured on /admin/settings. The role ladder says what a tier may reach in
// principle; this says what this deployment permits. Both must pass.
describe('ProtectedRoute page policy', () => {
  it('sends an operator to the dashboard when the page is withheld from them', async () => {
    pathname = '/forecast/'
    // Every key the operator holds except 'predictions' (/forecast).
    allowedPages = ['dashboard', 'geovision', 'geovision.alerts']
    renderAs('operator')

    // A redirect rather than the "Access restricted" panel: the page is not
    // part of this role's console, and naming the roles that may see it would
    // disclose the policy to the one account it was applied to.
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'))
    expect(allowed()).toBe(false)
  })

  it('still admits a super_admin to a page withheld from everyone', async () => {
    pathname = '/forecast/'
    allowedPages = []
    renderAs('super_admin')

    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  it('admits the role once the page is permitted again', () => {
    pathname = '/forecast/'
    allowedPages = ['predictions']
    renderAs('operator')

    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  it('permits everything while the policy is still being fetched', () => {
    // Hiding a page the account is entitled to on every slow load would be a
    // worse failure than showing one for a moment that the API refuses anyway.
    pathname = '/forecast/'
    allowedPages = null
    renderAs('operator')

    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not govern /admin/settings, so a save cannot hide the way back', () => {
    pathname = '/admin/settings/'
    allowedPages = []
    renderAs('super_admin', ['super_admin'])

    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  // Retired technical pages send everyone away, the super_admin included,
  // whatever the policy says.
  it.each([
    ['/admin/model-performance/training/', '/dashboard'],
    ['/admin/data-quality/', '/dashboard'],
    ['/flood/', '/dashboard'],
    ['/admin/', '/admin/field-reports'],
  ])('redirects the retired page %s to %s, even for a super_admin', async (path, to) => {
    pathname = path
    allowedPages = null
    renderAs('super_admin', ['admin', 'operator'])

    await waitFor(() => expect(replace).toHaveBeenCalledWith(to))
    expect(allowed()).toBe(false)
  })

  it('refuses to redirect away from a withheld /dashboard, which would loop', () => {
    pathname = '/dashboard/'
    allowedPages = []
    renderAs('operator')

    // /dashboard is the redirect target, so hiding it has to be a legible
    // dead end rather than an endless bounce between it and itself.
    expect(replace).not.toHaveBeenCalled()
    expect(allowed()).toBe(false)
    expect(screen.getByText('Access restricted')).toBeInTheDocument()
    expect(screen.getByText(/withheld this page/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /back to dashboard/i })).not.toBeInTheDocument()
  })
})

// Field officers have their own console under /officer. Anywhere else they are
// redirected there; the API refuses their token on those routes regardless.
describe('ProtectedRoute field officer routing', () => {
  it('sends a field officer away from pages not built for them', async () => {
    pathname = '/geovision/'
    renderAs('field_officer')

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/officer'))
    expect(allowed()).toBe(false)
  })

  it('lets a field officer into officer pages', () => {
    pathname = '/officer/'
    renderAs('field_officer', ['field_officer'])

    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  it('keeps other roles out of officer pages', () => {
    pathname = '/officer/'
    renderAs('viewer', ['field_officer'])

    expect(allowed()).toBe(false)
    expect(screen.getByText('Access restricted')).toBeInTheDocument()
  })

  it('shows super_admin the administration menu, including field report review', () => {
    const items = visibleSections('super_admin').flatMap((s) => s.items.map((i) => i.href))
    expect(items).toContain('/admin/users')
    expect(items).toContain('/admin/field-reports')
    const viewer = visibleSections('viewer').flatMap((s) => s.items.map((i) => i.href))
    expect(viewer).not.toContain('/admin/field-reports')
  })
})

describe('the change-password page for a field officer', () => {
  // A reset officer was sent to /officer by this guard and straight back to
  // /change-password by PasswordChangeGate: an endless loading loop.
  it('renders the page instead of redirecting to /officer', () => {
    pathname = '/change-password/'
    currentUser = { role: 'field_officer' }
    render(
      <ProtectedRoute everyRole>
        <p>protected content</p>
      </ProtectedRoute>
    )
    expect(allowed()).toBe(true)
    expect(replace).not.toHaveBeenCalled()
  })

  it('still sends an officer off a page not built for them', async () => {
    pathname = '/dashboard/'
    renderAs('field_officer')
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/officer'))
  })
})
