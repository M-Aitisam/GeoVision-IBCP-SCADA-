// packages/dashboard/src/app/login/auth.test.tsx
//
// Sign-in and register pages: wording, and that neither form (nor the Google
// button) can be submitted before the security code has been entered. The
// backend re-verifies every token, so these are UX contracts; the security
// contract is covered by packages/backend/tests/test_api_auth.py.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { forwardRef, useImperativeHandle } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const login = vi.fn()
const register = vi.fn()
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ login, register }),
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
import RegisterPage from '../register/page'

afterEach(() => {
  vi.clearAllMocks()
  window.location.href = 'http://localhost/'
})

describe('login page', () => {
  it('offers "Register now", not "Request access"', () => {
    render(<LoginPage />)
    const link = screen.getByRole('link', { name: 'Register now' })
    expect(link).toHaveAttribute('href', '/register')
    expect(screen.queryByText(/request access/i)).not.toBeInTheDocument()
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
    expect(login).toHaveBeenCalledWith('operator1', 'a-good-password', { id: 'c1', answer: 'K7QW3N' })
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

describe('register page', () => {
  async function fill() {
    await userEvent.type(screen.getByPlaceholderText(/full name/i), 'New Person')
    await userEvent.type(screen.getByPlaceholderText(/choose a username/i), 'newperson')
    await userEvent.type(screen.getByPlaceholderText(/enter your email/i), 'new@example.com')
    await userEvent.type(screen.getByPlaceholderText(/create a password/i), 'a-good-password')
  }

  it('cannot be submitted before the CAPTCHA is solved', async () => {
    render(<RegisterPage />)
    await fill()
    expect(screen.getByRole('button', { name: 'Create Account' })).toBeDisabled()
    expect(register).not.toHaveBeenCalled()
  })

  it('registers with the security code and reports a sent email', async () => {
    register.mockResolvedValue({ welcomeEmail: 'sent' })
    render(<RegisterPage />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create Account' }))

    expect(register).toHaveBeenCalledWith({
      full_name: 'New Person',
      username: 'newperson',
      email: 'new@example.com',
      password: 'a-good-password',
      captcha_id: 'c1',
      captcha_answer: 'K7QW3N',
    })
    expect(
      await screen.findByText(/confirmation email has been sent to new@example.com/i)
    ).toBeInTheDocument()
  })

  it('does not claim an email that was not sent', async () => {
    register.mockResolvedValue({ welcomeEmail: 'skipped' })
    render(<RegisterPage />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create Account' }))

    await waitFor(() => expect(screen.getByText(/registration successful/i)).toBeInTheDocument())
    expect(screen.queryByText(/email has been sent/i)).not.toBeInTheDocument()
  })
})
