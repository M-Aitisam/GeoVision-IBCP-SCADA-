// packages/dashboard/src/app/admin/settings/settings.test.tsx
//
// The matrix a super_admin edits. The server is the authority
// (require_super_admin on GET and PUT, and it refuses a super_admin column
// outright) — see packages/backend/tests/test_admin_settings.py. These cover
// the editing contracts: that the whole matrix is sent, that super_admin is
// shown as fixed rather than simply omitted, and that Reset restores the
// server's defaults rather than a second copy kept here.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/admin/settings/',
}))

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { role: 'super_admin', username: 'root' },
    isAuthenticated: true,
    loading: false,
    logout: vi.fn(),
  }),
}))

// The shell is not what is under test, and it pulls in the whole sidebar.
vi.mock('@/components/shell/AppShell', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock('../components/AdminNav', () => ({ default: () => null }))

const success = vi.fn()
const error = vi.fn()
vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ success, error, info: vi.fn(), notify: vi.fn() }),
}))

const PAGES = [
  { key: 'dashboard', label: 'Overview', group: 'Situation', kind: 'route', default_min_role: 'viewer' },
  { key: 'predictions', label: 'Forecast', group: 'Analysis', kind: 'route', default_min_role: 'viewer' },
  { key: 'nav.shortcut', label: 'Shortcut', group: 'Menu', kind: 'sidebar', default_min_role: 'viewer' },
  { key: 'admin.users', label: 'Users', group: 'Administration', kind: 'route', default_min_role: 'admin' },
]
const ROLES = ['viewer', 'user', 'operator', 'admin']

const defaults = () => ({
  viewer: { dashboard: true, predictions: true, 'nav.shortcut': true, 'admin.users': false },
  user: { dashboard: true, predictions: true, 'nav.shortcut': true, 'admin.users': false },
  operator: { dashboard: true, predictions: true, 'nav.shortcut': true, 'admin.users': false },
  admin: { dashboard: true, predictions: true, 'nav.shortcut': true, 'admin.users': true },
})

const { rolePages, saveRolePages } = vi.hoisted(() => ({
  rolePages: vi.fn(),
  saveRolePages: vi.fn(),
}))
vi.mock('@/services/api/adminSettingsApi', () => ({
  adminSettingsApi: { rolePages, saveRolePages, myPages: vi.fn() },
}))

vi.mock('@/hooks/usePagePermissions', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/usePagePermissions')>(
    '@/hooks/usePagePermissions'
  )
  return { ...actual, useMyPages: () => ({ keys: null, loading: false }) }
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsPage from './page'

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>
  )
}

const cell = (label: string, role: string) =>
  screen.getByRole('checkbox', { name: `${label} visible to ${role}` })

beforeEach(() => {
  rolePages.mockResolvedValue({
    pages: PAGES,
    roles: ROLES,
    permissions: defaults(),
    defaults: defaults(),
  })
  saveRolePages.mockImplementation(async (permissions) => ({
    pages: PAGES,
    roles: ROLES,
    permissions,
    defaults: defaults(),
  }))
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('the settings matrix', () => {
  it('renders a row per page and a column per configurable role', async () => {
    renderPage()
    await screen.findByText('Forecast')

    for (const page of PAGES) {
      for (const role of ROLES) {
        expect(cell(page.label, role)).toBeInTheDocument()
      }
    }
  })

  it('does not offer pages retired from the UI', async () => {
    rolePages.mockResolvedValue({
      pages: [
        ...PAGES,
        { key: 'admin.model_performance', label: 'ML Intelligence', group: 'Administration', kind: 'route', default_min_role: 'operator' },
        { key: 'nav.satellite', label: 'Satellite', group: 'Data', kind: 'sidebar', default_min_role: 'viewer' },
      ],
      roles: ROLES,
      permissions: defaults(),
      defaults: defaults(),
    })
    renderPage()
    await screen.findByText('Forecast')
    expect(screen.queryByText('ML Intelligence')).not.toBeInTheDocument()
    expect(screen.queryByText('Satellite')).not.toBeInTheDocument()
    expect(screen.getByText(/4 pages × 4 roles/)).toBeInTheDocument()
  })

  it('warns that saving applies immediately, before the controls', async () => {
    renderPage()
    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent(/immediately/i)
  })

  it('marks a sidebar-only row as such, so it is not mistaken for a route guard', async () => {
    renderPage()
    await screen.findByText('Shortcut')
    // A sidebar-only entry opens a view inside another page; hiding one
    // removes the shortcut, it does not guard a route.
    expect(screen.getByText('sidebar only')).toBeInTheDocument()
  })

  it('shows super_admin as checked and not editable', async () => {
    renderPage()
    await screen.findByText('Forecast')

    const fixed = screen.getByRole('checkbox', {
      name: /Forecast is always visible to super_admin/i,
    })
    expect(fixed).toBeChecked()
    expect(fixed).toBeDisabled()
    // Rendered rather than omitted: it has to be visible that the tier is not
    // merely defaulted to everything but cannot be changed.
    expect(screen.queryByRole('checkbox', { name: /Forecast visible to super_admin/ }))
      .not.toBeInTheDocument()
  })

  it('keeps Save disabled until something actually changes', async () => {
    renderPage()
    await screen.findByText('Forecast')

    const save = screen.getByRole('button', { name: /save changes/i })
    expect(save).toBeDisabled()

    await userEvent.click(cell('Forecast', 'operator'))
    expect(save).toBeEnabled()
  })

  it('hides a page from a role and sends the whole matrix', async () => {
    renderPage()
    await screen.findByText('Forecast')

    await userEvent.click(cell('Forecast', 'operator'))
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(saveRolePages).toHaveBeenCalledTimes(1))
    const sent = saveRolePages.mock.calls[0][0]
    expect(sent.operator.predictions).toBe(false)
    // The whole matrix, not a diff: a partial save against a stale view would
    // reinstate whatever this tab last saw.
    expect(Object.keys(sent).sort()).toEqual([...ROLES].sort())
    for (const role of ROLES) {
      expect(Object.keys(sent[role]).sort()).toEqual(PAGES.map((p) => p.key).sort())
    }
    // Nothing else moved.
    expect(sent.admin.predictions).toBe(true)
    expect(sent.operator.dashboard).toBe(true)
    await waitFor(() => expect(success).toHaveBeenCalled())
  })

  it('never offers a super_admin column to edit', async () => {
    renderPage()
    await screen.findByText('Forecast')

    await userEvent.click(cell('Forecast', 'operator'))
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(saveRolePages).toHaveBeenCalled())
    expect(saveRolePages.mock.calls[0][0]).not.toHaveProperty('super_admin')
  })

  it('restores the server defaults with Reset, and disables it when already there', async () => {
    rolePages.mockResolvedValue({
      pages: PAGES,
      roles: ROLES,
      // Arriving with the forecast already withheld from operators.
      permissions: {
        ...defaults(),
        operator: { ...defaults().operator, predictions: false },
      },
      defaults: defaults(),
    })
    renderPage()
    await screen.findByText('Forecast')

    const reset = screen.getByRole('button', { name: /reset to defaults/i })
    expect(reset).toBeEnabled()
    expect(cell('Forecast', 'operator')).not.toBeChecked()

    await userEvent.click(reset)

    expect(cell('Forecast', 'operator')).toBeChecked()
    // Nothing left to restore.
    expect(reset).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(saveRolePages).toHaveBeenCalledWith(defaults()))
  })

  it('reports a failed save instead of pretending it applied', async () => {
    saveRolePages.mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { detail: 'Missing page keys for operator: predictions' } },
    })
    renderPage()
    await screen.findByText('Forecast')

    await userEvent.click(cell('Forecast', 'operator'))
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(error).toHaveBeenCalled())
    expect(success).not.toHaveBeenCalled()
  })

  it('surfaces the reason when the policy cannot be read', async () => {
    rolePages.mockRejectedValue({
      isAxiosError: true,
      response: { status: 403, data: { detail: 'Requires one of these roles: super_admin' } },
    })
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/super_admin/i)
  })
})
