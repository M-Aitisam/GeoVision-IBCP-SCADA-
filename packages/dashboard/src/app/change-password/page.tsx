// packages/dashboard/src/app/change-password/page.tsx
'use client'

// Set your own password — both halves of the same flow:
//
//  * Forced: an administrator reset the account, so the API answers 403 on
//    every route but /auth/me, /auth/change-password and /auth/logout.
//    PasswordChangeGate sends the account here and nothing else works until
//    this form succeeds.
//  * Voluntary: someone who simply wants a new password. Same form, no
//    redirect afterwards, no banner.
//
// The guard is `<ProtectedRoute>` with no `roles`, which is exactly the lighter
// gate this page needs: a session is required (an anonymous visitor has no
// password to change), but no role is, because the account being held here
// cannot be assumed to have one that reaches anything.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Eye, EyeOff, KeyRound } from 'lucide-react'
import axios from 'axios'

import { useAuth } from '@/context/AuthContext'
import apiClient, { apiErrorMessage } from '@/utils/axios'
import { PASSWORD_RULES, passwordError } from '@/lib/newUser'
import { homeFor } from '@/lib/roles'
import Button from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import AuthShell from '@/components/auth/AuthShell'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { useToast } from '@/components/ui/Toast'

interface Errors {
  current?: string
  next?: string
  confirm?: string
}

export default function ChangePasswordPage() {
  return (
    // everyRole: a field officer is otherwise redirected to /officer, which
    // PasswordChangeGate sends straight back here — an endless loading loop.
    <ProtectedRoute everyRole>
      <ChangePasswordForm />
    </ProtectedRoute>
  )
}

function ChangePasswordForm() {
  // The session comes from AuthContext, which fetches /auth/me on mount and
  // keeps it current. A second request from here would ask the same question
  // of the same endpoint and then have to reconcile two answers.
  const { user, refreshUser } = useAuth()
  const router = useRouter()
  const toast = useToast()

  const forced = Boolean(user?.must_change_password)

  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [reveal, setReveal] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [submitting, setSubmitting] = useState(false)

  function validate(): Errors {
    const found: Errors = {}
    if (!current) found.current = 'Enter your current password.'

    // Same rules as the account-creation form and as
    // validate_password_strength on the server.
    const bad = passwordError(next, user?.username)
    if (bad) found.next = bad
    else if (next === current) found.next = 'The new password must differ from the current one.'

    if (confirm !== next) found.confirm = 'The two passwords do not match.'
    return found
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length > 0) return

    setSubmitting(true)
    try {
      await apiClient.post('/auth/change-password', {
        current_password: current,
        new_password: next,
      })

      // Before navigating: the gate reads must_change_password from the
      // context, so leaving the stale `true` in place would bounce a
      // just-changed account straight back here.
      await refreshUser()

      toast.success('Password changed', 'Your new password is active.')
      if (forced) {
        router.replace(homeFor(user?.role))
      } else {
        setCurrent('')
        setNext('')
        setConfirm('')
      }
    } catch (err: unknown) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined
      const message = apiErrorMessage(err, 'Could not change the password.')

      // Inline, not a toast: both of these name a specific field, and a
      // message floating in the corner leaves the person hunting for which
      // box was wrong.
      if (status === 400 && /current password/i.test(message)) {
        setErrors({ current: message })
      } else if (status === 400 || status === 422) {
        setErrors({ next: message })
      } else {
        toast.error('Could not change the password', message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthShell
      eyebrow="Account security"
      title={forced ? 'Set a new password' : 'Change password'}
      subtitle={
        forced
          ? 'Your password was reset by an administrator. Choose a new one to continue.'
          : 'Choose a new password for your console account.'
      }
      footer={
        <>
          {PASSWORD_RULES}
        </>
      }
    >
      {forced && (
        // role="alert" so the reason is announced, not only coloured. This is
        // the only explanation the person gets for why nothing else loads.
        <div
          role="alert"
          className="mb-5 flex gap-2 rounded border border-sev-watch/30 bg-sev-watch-soft px-3 py-2 text-caption text-sev-watch"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            The rest of the console stays unavailable until you set a new
            password.
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Current password" error={errors.current} required>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              type={reveal ? 'text' : 'password'}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              className="h-11"
              required
            />
          )}
        </Field>

        <Field label="New password" error={errors.next} required>
          {({ id, describedBy, invalid }) => (
            <div className="relative">
              <Input
                id={id}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                type={reveal ? 'text' : 'password'}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                autoComplete="new-password"
                className="h-11 pr-10"
                required
              />
              <button
                type="button"
                onClick={() => setReveal((r) => !r)}
                aria-label={reveal ? 'Hide passwords' : 'Show passwords'}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-sm p-1 text-content-subtle transition-colors hover:text-content"
              >
                {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          )}
        </Field>

        <Field label="Confirm new password" error={errors.confirm} required>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              type={reveal ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              className="h-11"
              required
            />
          )}
        </Field>

        <Button type="submit" loading={submitting} size="lg" className="w-full">
          {!submitting && <KeyRound className="h-4 w-4" aria-hidden="true" />}
          {submitting ? 'Changing password' : 'Change password'}
        </Button>
      </form>
    </AuthShell>
  )
}
