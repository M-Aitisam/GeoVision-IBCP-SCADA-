// packages/dashboard/src/app/login/auth.test.tsx
//
// Sign-in page: wording, and that neither the form nor the Google button can
// be submitted before the security code has been entered. The backend
// re-verifies every token, so these are UX contracts; the security contract is
// covered by packages/backend/tests/test_api_auth.py.
//
// The register-page suite was removed with the page itself: self-signup is
// closed (ALLOW_SELF_REGISTRATION=False), so the form it covered could only
// ever end in a 403.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { forwardRef, useImperativeHandle } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const login = vi.fn()
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ login }),
}))

// Stand-in widget: a button that "types" a full code, plus a reset that clears
// it exactly as the real one does (the real component is tested on its own).
const resetSpy = vi.fn()
vi.mock('@/components/auth/Captcha', () => ({
  default: forwardRef(function FakeCaptcha(
    { onChange }: { onChange: (v: { id: string; answer: string } | null) => void },
    ref
  ) {
    useImperativeHandle(ref, () => ({
      reset: () => {
        resetSpy()
        onChange(null)
      },
    }))
    return (
      <button type="button" onClick={() => onChange({ id: 'c1', answer: 'K7QW3N' })}>
        Solve CAPTCHA
      </button>
    )
  }),
}))

import LoginPage from './page'
import { PortalMismatchError, PORTALS } from '@/lib/portals'

beforeEach(() => {
  // Most cases are the form itself, reached through a chosen portal.
  window.location.search = '?portal=operator'
})

afterEach(() => {
  vi.clearAllMocks()
  window.location.href = 'http://localhost/'
  window.location.search = ''
  sessionStorage.clear()
})

describe('portal choice', () => {
  it('offers exactly Admin, Operator and Field Officer when no portal was chosen', () => {
    window.location.search = ''
    render(<LoginPage />)
    expect(screen.getByRole('heading', { name: 'Choose your portal' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Admin login' })).toHaveAttribute('href', '/login?portal=admin')
    expect(screen.getByRole('link', { name: 'Operator login' })).toHaveAttribute('href', '/login?portal=operator')
    expect(screen.getByRole('link', { name: 'Field Officer login' })).toHaveAttribute('href', '/login?portal=field_officer')
    expect(screen.getAllByRole('link', { name: / login$/ })).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
  })

  it('names the chosen portal and links back to the choice', () => {
    render(<LoginPage />)
    expect(screen.getByText('Operator portal')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /choose a different portal/i })).toHaveAttribute('href', '/login')
  })

  it('shows the portal mismatch message when the account has another role', async () => {
    login.mockRejectedValue(new PortalMismatchError(PORTALS[1]))
    render(<LoginPage />)
    await userEvent.type(screen.getByLabelText(/username/i), 'officer1')
    await userEvent.type(screen.getByLabelText(/^password/i), 'a-good-password')
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot sign in to the Operator portal/)
  })

  it('remembers the portal across the Google redirect', async () => {
    render(<LoginPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    expect(sessionStorage.getItem('gv-portal')).toBe('operator')
  })
})

describe('login page', () => {
  it('points at the administrator instead of offering self-signup', () => {
    render(<LoginPage />)
    // The old "Register now" link led to a form whose submit always 403'd.
    expect(screen.queryByRole('link', { name: /register/i })).not.toBeInTheDocument()
    expect(screen.getByText(/issued by an administrator/i)).toBeInTheDocument()
  })

  it('keeps Sign in disabled until the CAPTCHA is solved', async () => {
    render(<LoginPage />)
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  })

  it('keeps Google clickable but will not leave the page without the security code', async () => {
    render(<LoginPage />)
    const google = screen.getByRole('button', { name: /continue with google/i })
    expect(google).toBeEnabled()

    await userEvent.click(google)
    expect(await screen.findByRole('alert')).toHaveTextContent(/security code/i)
    expect(window.location.href).toBe('http://localhost/')
  })

  it('sends the CAPTCHA token with the credentials', async () => {
    login.mockResolvedValue(undefined)
    render(<LoginPage />)
    await userEvent.type(screen.getByLabelText(/username/i), 'operator1')
    await userEvent.type(screen.getByLabelText(/^password/i), 'a-good-password')
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(login).toHaveBeenCalledWith('operator1', 'a-good-password', { id: 'c1', answer: 'K7QW3N' }, 'operator')
  })

  it('demands a fresh CAPTCHA after a failed attempt', async () => {
    login.mockRejectedValue({ response: { data: { detail: 'Incorrect username or password' } } })
    render(<LoginPage />)
    await userEvent.type(screen.getByLabelText(/username/i), 'operator1')
    await userEvent.type(screen.getByLabelText(/^password/i), 'wrong-password')
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect username or password')
    expect(resetSpy).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled()
  })

  it('passes the security code to the Google sign-in redirect', async () => {
    render(<LoginPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    expect(window.location.href).toMatch(/\/auth\/google\?captcha_id=c1&captcha_answer=K7QW3N$/)
  })
})
