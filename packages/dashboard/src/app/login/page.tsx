// packages/dashboard/src/app/login/page.tsx
'use client'

// Sign-in, in the landing page's visual language (see AuthShell): credentials
// on the left, the acquisition field and system context on the right.
//
// The auth flow itself is unchanged: the same useAuth().login and the same
// backend Google OAuth redirect, both carrying the security code the backend
// verifies for every role.
import { useRef, useState } from 'react'
import { ArrowRight, Eye, EyeOff } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import Button from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import AuthShell from '@/components/auth/AuthShell'
import Captcha, { type CaptchaHandle, type CaptchaValue } from '@/components/auth/Captcha'

import { API_URL } from '@/utils/axios'

export default function LoginPage() {
  const { login } = useAuth()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [captcha, setCaptcha] = useState<CaptchaValue | null>(null)
  const captchaRef = useRef<CaptchaHandle>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!captcha) {
      setError('Please enter the security code shown in the image.')
      return
    }
    setError('')
    setLoading(true)

    try {
      await login(username, password, captcha)
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Login failed')
      // Each code allows one attempt and the server has used it, so a retry
      // needs a new code.
      captchaRef.current?.reset()
    } finally {
      setLoading(false)
    }
  }

  const handleGoogleLogin = () => {
    if (!captcha) {
      setError('Please enter the security code shown in the image.')
      return
    }
    const query = new URLSearchParams({ captcha_id: captcha.id, captcha_answer: captcha.answer })
    window.location.href = `${API_URL}/auth/google?${query}`
  }

  // There is no self-signup: POST /auth/register is closed
  // (ALLOW_SELF_REGISTRATION=False) and Google sign-in refuses any address an
  // administrator has not provisioned. The old "Register now" link in the
  // footer led to a form whose submit always ended in a 403.
  return (
    <AuthShell
      eyebrow="Console access"
      title="Sign in"
      subtitle="Welcome back. Sign in to the GeoVision operational console."
      footer={
        <>
          Accounts are issued by an administrator. Contact your system
          administrator to request access.
        </>
      }
    >
      {error && (
        // role="alert" so the failure is announced, not only recoloured.
        <div
          role="alert"
          className="mb-5 rounded border border-sev-critical/30 bg-sev-critical-soft px-3 py-2 text-caption text-sev-critical"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Username" required>
          {({ id }) => (
            <Input
              id={id}
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="operator"
              className="h-11"
              required
            />
          )}
        </Field>

        <Field label="Password" required>
          {({ id }) => (
            <div className="relative">
              <Input
                id={id}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="••••••••"
                className="h-11 pr-10"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                // Labelled: an unlabelled icon button is an unnamed control
                // to a screen reader.
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-sm p-1 text-content-subtle transition-colors hover:text-content"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          )}
        </Field>

        <Captcha ref={captchaRef} onChange={setCaptcha} inputClassName="h-11" />

        <Button
          type="submit"
          loading={loading}
          disabled={!captcha}
          size="lg"
          className="group w-full"
        >
          {loading ? 'Signing in' : 'Sign in'}
          {!loading && (
            <ArrowRight className="h-4 w-4 transition-transform duration-gv group-hover:translate-x-0.5" aria-hidden="true" />
          )}
        </Button>
      </form>

      <div className="relative my-5">
        <div className="absolute inset-0 flex items-center" aria-hidden="true">
          <div className="w-full border-t border-line" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-surface px-3 text-micro font-semibold uppercase tracking-widest text-content-subtle">
            or
          </span>
        </div>
      </div>

      <Button
        type="button"
        variant="secondary"
        size="lg"
        onClick={handleGoogleLogin}
        // Always clickable: without a code, the click explains what is needed
        // instead of the button sitting greyed out.
        disabled={loading}
        className="w-full"
      >
        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.47c-.28 1.5-1.13 2.77-2.4 3.62v3h3.88c2.27-2.09 3.57-5.17 3.57-8.81z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.96-1.07 7.95-2.92l-3.88-3c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.27v3.09C3.25 21.3 7.31 24 12 24z"
          />
          <path
            fill="#FBBC05"
            d="M5.27 14.27a7.2 7.2 0 0 1 0-4.54v-3.1H1.27a12 12 0 0 0 0 10.74z"
          />
          <path
            fill="#EA4335"
            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.7 1.27 6.63l3.99 3.1C6.22 6.86 8.87 4.75 12 4.75z"
          />
        </svg>
        Continue with Google
      </Button>
    </AuthShell>
  )
}
