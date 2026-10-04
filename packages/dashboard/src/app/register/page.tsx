// packages/dashboard/src/app/register/page.tsx
'use client'

import { useRef, useState } from 'react'
import { useAuth } from '@/context/AuthContext'
import Link from 'next/link'
import { UserPlus, Eye, EyeOff, AlertCircle } from 'lucide-react'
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
    // Light mode keeps its original gradient and white card. In dark mode the
    // card was still bg-white while its text follows the theme (near-white),
    // making the heading, labels and typed input unreadable; the dark variants
    // put it on the theme's own canvas and surface instead.
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-canvas dark:to-canvas px-4 py-8">
      <div className="bg-white dark:bg-surface dark:border dark:border-line rounded-2xl shadow-xl p-8 w-full max-w-md">
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-gradient-to-br from-green-600 to-emerald-600 rounded-2xl flex items-center justify-center mx-auto shadow-lg shadow-green-500/25">
            <UserPlus className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-content mt-4">Create Account</h1>
          <p className="text-content-muted text-sm">Join IBCP-SCADA platform</p>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
            <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
            <span className="text-red-600 text-sm">{error}</span>
          </div>
        )}

        {success && (
          <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded-lg">
            <span className="text-green-600 text-sm">
              ✅ Registration successful!
              {emailSent && ` A confirmation email has been sent to ${formData.email}.`}{' '}
              Redirecting...
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-content-muted mb-1">
              Full Name *
            </label>
            <input
              type="text"
              value={formData.full_name}
              onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
              className="w-full px-4 py-2 border border-line-strong rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
              placeholder="Enter your full name"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-content-muted mb-1">
              Username *
            </label>
            <input
              type="text"
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              className="w-full px-4 py-2 border border-line-strong rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
              placeholder="Choose a username"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-content-muted mb-1">
              Email *
            </label>
            <input
              type="email"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              className="w-full px-4 py-2 border border-line-strong rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
              placeholder="Enter your email"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-content-muted mb-1">
              Password *
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full px-4 py-2 border border-line-strong rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
                placeholder="Create a password (min 6 characters)"
                required
                minLength={8}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-content-subtle hover:text-content-muted"
              >
                {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
          </div>

          {/* Role and team are assigned by an administrator after signup,
              never chosen by the person registering. */}

          <Captcha
            ref={captchaRef}
            onChange={setCaptcha}
            labelClassName="text-sm"
            inputClassName="h-auto px-4 py-2 text-base border-line-strong rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition"
          />

          <button
            type="submit"
            disabled={loading || !captcha}
            className="w-full py-2.5 bg-gradient-to-r from-green-600 to-emerald-600 text-white font-medium rounded-lg hover:from-green-700 hover:to-emerald-700 transition shadow-lg shadow-green-500/25 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? 'Creating account...' : 'Create Account'}
          </button>
        </form>

        <p className="text-center text-sm text-content-muted mt-6">
          Already have an account?{' '}
          <Link href="/login" className="text-brand hover:text-brand-hover font-medium">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  )
}