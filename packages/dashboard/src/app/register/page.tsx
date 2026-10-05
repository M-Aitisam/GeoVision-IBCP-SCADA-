// packages/dashboard/src/app/register/page.tsx
'use client'

// Registration, in the same frame as sign-in (see AuthShell). Role and team
// are assigned by an administrator after signup, never chosen here.
import { useRef, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import Button from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import AuthShell from '@/components/auth/AuthShell'
import Captcha, { type CaptchaHandle, type CaptchaValue } from '@/components/auth/Captcha'

export default function RegisterPage() {
  const { register } = useAuth()
  const [formData, setFormData] = useState({
    username: '',
    email: '',
    full_name: '',
    password: '',
  })
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [captcha, setCaptcha] = useState<CaptchaValue | null>(null)
  const captchaRef = useRef<CaptchaHandle>(null)

  const update = (key: keyof typeof formData) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setFormData({ ...formData, [key]: e.target.value })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!captcha) {
      setError('Please enter the security code shown in the image.')
      return
    }
    setError('')
    setLoading(true)
    setSuccess(false)

    try {
      const result = await register({
        ...formData,
        captcha_id: captcha.id,
        captcha_answer: captcha.answer,
      })
      // Only claim an email when the backend reports it was actually sent.
      setEmailSent(result.welcomeEmail === 'sent')
      setSuccess(true)
      // AuthContext redirects to the dashboard with the returned session.
    } catch (err: any) {
      setError(err.message || 'Registration failed. Please try again.')
      // Each code allows one attempt and the server has used it.
      captchaRef.current?.reset()
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell
      eyebrow="New account"
      title="Create Account"
      subtitle="Join the IBCP-SCADA platform. New accounts start with standard access; an administrator can grant more."
      footer={
        <>
          Already have an account?{' '}
          <Link href="/login" className="font-medium text-brand hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-2 rounded border border-sev-critical/30 bg-sev-critical-soft px-3 py-2 text-caption text-sev-critical"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div
          role="status"
          className="mb-5 flex items-start gap-2 rounded border border-sev-ok/30 bg-sev-ok-soft px-3 py-2 text-caption text-sev-ok"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Registration successful!
            {emailSent && ` A confirmation email has been sent to ${formData.email}.`} Redirecting...
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Full Name" required>
          {({ id }) => (
            <Input
              id={id}
              type="text"
              value={formData.full_name}
              onChange={update('full_name')}
              autoComplete="name"
              placeholder="Enter your full name"
              className="h-11"
              required
            />
          )}
        </Field>

        <div className="space-y-4">
          <Field label="Username" required>
            {({ id }) => (
              <Input
                id={id}
                type="text"
                value={formData.username}
                onChange={update('username')}
                autoComplete="username"
                placeholder="Choose a username"
                className="h-11"
                required
              />
            )}
          </Field>

          <Field label="Email" required>
            {({ id }) => (
              <Input
                id={id}
                type="email"
                value={formData.email}
                onChange={update('email')}
                autoComplete="email"
                placeholder="Enter your email"
                className="h-11"
                required
              />
            )}
          </Field>
        </div>

        <Field label="Password" required hint="At least 8 characters.">
          {({ id, describedBy }) => (
            <div className="relative">
              <Input
                id={id}
                type={showPassword ? 'text' : 'password'}
                value={formData.password}
                onChange={update('password')}
                autoComplete="new-password"
                placeholder="Create a password (min 8 characters)"
                aria-describedby={describedBy}
                className="h-11 pr-10"
                required
                minLength={8}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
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
          {loading ? 'Creating account...' : 'Create Account'}
          {!loading && (
            <ArrowRight className="h-4 w-4 transition-transform duration-gv group-hover:translate-x-0.5" aria-hidden="true" />
          )}
        </Button>
      </form>
    </AuthShell>
  )
}
