// packages/dashboard/src/app/change-password/changePassword.test.tsx
//
// The way out for an account whose password an administrator reset.
//
// This page is the whole of that way out: get_current_user answers 403 on
// every route but /auth/me, /auth/change-password and /auth/logout while
// must_change_password is set, so if the form or the redirect is broken the
// account is simply stuck — it can sign in and reach nothing.
//
// The server-side half (the 403 gate, the projection carrying the flag) is
// covered by packages/backend/tests/test_api_auth.py; these are the UI
// contracts.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const replace = vi.fn()
const push = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => pathname,
}))

let pathname = '/change-password/'
let currentUser: { role: string; must_change_password?: boolean } | null = null
const refreshUser = vi.fn()

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: currentUser,
    isAuthenticated: currentUser !== null,
    loading: false,
    refreshUser,
  }),
}))

// Hoisted: vi.mock's factory runs before the module body, so a plain const
// here is still uninitialised by the time the factory closes over it.
const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/utils/axios', async () => {
  const actual = await vi.importActual<typeof import('@/utils/axios')>('@/utils/axios')
  return { ...actual, default: { post } }
})

// ProtectedRoute consults the configured page policy. /change-password is not
// governed by it (pageKeyForPath returns null), but the hook still runs, and it
// needs no React Query provider here.
vi.mock('@/hooks/usePagePermissions', () => ({
  useMyPages: () => ({ keys: null, loading: false }),
}))

const success = vi.fn()
const error = vi.fn()
vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ success, error, info: vi.fn(), notify: vi.fn() }),
}))

import ChangePasswordPage from './page'
import PasswordChangeGate from '@/components/shared/PasswordChangeGate'

const GOOD = 'A-New-Password1'
const OLD = 'Reset-Temp-Password1'

beforeEach(() => {
  pathname = '/change-password/'
  currentUser = { role: 'operator', must_change_password: true }
  post.mockResolvedValue({ data: { message: 'Password changed' } })
  refreshUser.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.clearAllMocks()
})

async function fill(current: string, next: string, confirm = next) {
  await userEvent.type(screen.getByLabelText(/current password/i), current)
  await userEvent.type(screen.getByLabelText(/^new password/i), next)
  await userEvent.type(screen.getByLabelText(/confirm new password/i), confirm)
}

const submit = () =>
  userEvent.click(screen.getByRole('button', { name: /^change password$/i }))

describe('the change-password page', () => {
  it('renders the form for a gated account', () => {
    render(<ChangePasswordPage />)

    expect(screen.getByRole('heading', { name: /set a new password/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/current password/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^new password/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/confirm new password/i)).toBeInTheDocument()
    // The only explanation the person gets for why nothing else loads.
    expect(screen.getByRole('alert')).toHaveTextContent(/reset by an administrator|stays unavailable/i)
  })

  it('sends the change and lands a gated account on the dashboard', async () => {
    render(<ChangePasswordPage />)
    await fill(OLD, GOOD)
    await submit()

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/auth/change-password', {
        current_password: OLD,
        new_password: GOOD,
      })
    )
    // Refreshed before navigating: the gate reads must_change_password from the
    // context, so a stale `true` would bounce the account straight back here.
    await waitFor(() => expect(refreshUser).toHaveBeenCalled())
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'))
    expect(success).toHaveBeenCalled()
  })

  it('shows an incorrect current password inline on that field, not as a toast', async () => {
    post.mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { detail: 'Current password is incorrect' } },
    })
    render(<ChangePasswordPage />)
    await fill(OLD, GOOD)
    await submit()

    const field = await screen.findByLabelText(/current password/i)
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByText(/current password is incorrect/i)).toBeInTheDocument()
    expect(error).not.toHaveBeenCalled()
  })

  it.each([
    ['too short', 'Ab1'],
    ['no digits or case mix', 'passwordpassword'],
  ])('rejects a %s new password before any round trip', async (_label, weak) => {
    render(<ChangePasswordPage />)
    await fill(OLD, weak)
    await submit()

    expect(post).not.toHaveBeenCalled()
    expect(screen.getByLabelText(/^new password/i)).toHaveAttribute('aria-invalid', 'true')
  })

  it('will not submit when the confirmation does not match', async () => {
    render(<ChangePasswordPage />)
    await fill(OLD, GOOD, 'A-Different-Password1')
    await submit()

    expect(post).not.toHaveBeenCalled()
    expect(screen.getByText(/do not match/i)).toBeInTheDocument()
  })

  it('lets a non-gated account change its password voluntarily and stay put', async () => {
    currentUser = { role: 'admin', must_change_password: false }
    render(<ChangePasswordPage />)

    // No forced-reset banner, and the title is the ordinary one.
    expect(screen.getByRole('heading', { name: /^change password$/i })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await fill('My-Old-Password1', GOOD)
    await submit()

    await waitFor(() => expect(post).toHaveBeenCalled())
    await waitFor(() => expect(success).toHaveBeenCalled())
    // Voluntary change: no redirect away from the page.
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })
})

describe('PasswordChangeGate', () => {
  const renderGate = () =>
    render(
      <PasswordChangeGate>
        <p>page content</p>
      </PasswordChangeGate>
    )

  it('sends a gated account on /dashboard to /change-password', async () => {
    pathname = '/dashboard/'
    currentUser = { role: 'operator', must_change_password: true }
    renderGate()

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/change-password/'))
  })

  it('does not redirect a gated account that is already on the page', async () => {
    pathname = '/change-password/'
    currentUser = { role: 'operator', must_change_password: true }
    renderGate()

    // Redirecting here would loop forever.
    await waitFor(() => expect(screen.getByText('page content')).toBeInTheDocument())
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not redirect a non-gated account away from /change-password', async () => {
    pathname = '/change-password/'
    currentUser = { role: 'admin', must_change_password: false }
    renderGate()

    await waitFor(() => expect(screen.getByText('page content')).toBeInTheDocument())
    expect(replace).not.toHaveBeenCalled()
  })

  it.each(['/dashboard/', '/geovision/', '/admin/users/', '/predictions/'])(
    'leaves a non-gated account alone on %s',
    async (path) => {
      pathname = path
      currentUser = { role: 'admin', must_change_password: false }
      renderGate()

      await waitFor(() => expect(screen.getByText('page content')).toBeInTheDocument())
      expect(replace).not.toHaveBeenCalled()
    }
  )

  it('leaves a signed-out visitor alone, so /login still renders', async () => {
    pathname = '/login/'
    currentUser = null
    renderGate()

    await waitFor(() => expect(screen.getByText('page content')).toBeInTheDocument())
    expect(replace).not.toHaveBeenCalled()
  })
})
