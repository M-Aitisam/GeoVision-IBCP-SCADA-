// packages/dashboard/src/app/auth/callback/page.tsx
'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import apiClient from '@/utils/axios'
import { useAuth, User } from '@/context/AuthContext'
import { PORTAL_STORAGE_KEY, PortalMismatchError } from '@/lib/portals'

/**
 * Error codes the backend redirects here with.
 *
 * `title` separates the two things that can go wrong, because conflating them
 * sends people to the wrong remedy. A *technical* failure means "try again". An
 * *authorisation* refusal means Google confirmed who you are perfectly well and
 * this application will not admit you — retrying forever will not help, and the
 * only thing that will is an administrator granting access.
 *
 * None of these messages names a database, an internal error, a token, or
 * whether a given address happens to exist in the user table.
 */
const NOT_AUTHORIZED = 'Access not authorized'

const ERROR_MESSAGES: Record<string, { title?: string; message: string }> = {
  not_authorized: {
    title: NOT_AUTHORIZED,
    message:
      'Your account is not authorized to access GeoVision AI. Please contact the administrator.',
  },
  access_revoked: {
    title: NOT_AUTHORIZED,
    message:
      'Access for this account has been disabled. Please contact the administrator.',
  },
  authorization_unavailable: {
    title: NOT_AUTHORIZED,
    message:
      'Access could not be verified right now, so sign-in was refused. Please try again shortly.',
  },
  account_exists_use_password: {
    message:
      'An account with this email already exists. Please sign in with your username and password.',
  },
  invalid_state: {
    message: 'This sign-in link has expired or was already used. Please try again.',
  },
  missing_code_or_state: { message: 'The sign-in link was incomplete. Please try again.' },
  token_exchange_failed: {
    message: 'Google could not confirm the sign-in. Please try again.',
  },
  profile_fetch_failed: {
    message: 'Could not read your Google profile. Please try again.',
  },
  google_unreachable: {
    message: 'Could not reach Google. Check your connection and try again.',
  },
  email_not_verified: {
    message:
      'Your Google account has no verified email address, so it cannot be used to sign in.',
  },
  access_denied: { message: 'Sign-in was cancelled.' },
  captcha_failed: {
    message: 'The security code was incorrect or expired. Please try again with the new code.',
  },
}

function AuthCallbackInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { loginWithToken } = useAuth()
  const [error, setError] = useState<{ title: string; message: string } | null>(null)
  // The exchange code is single-use, so React 18 StrictMode's double effect
  // invocation in development would burn it and fail the second call.
  const exchangeStarted = useRef(false)

  useEffect(() => {
    const oauthError = searchParams.get('error')
    if (oauthError) {
      const known = ERROR_MESSAGES[oauthError]
      setError({
        title: known?.title ?? 'Authentication failed',
        message: known?.message ?? 'Authentication failed.',
      })
      return
    }

    const code = searchParams.get('code')
    if (!code) {
      setError({
        title: 'Authentication failed',
        message: 'Invalid callback: no authorization code was provided.',
      })
      return
    }

    if (exchangeStarted.current) return
    exchangeStarted.current = true

    apiClient
      .post<{ access_token: string; refresh_token: string; user: User }>(
        '/auth/google/exchange',
        { code }
      )
      .then((response) => {
        // The portal chosen before leaving for Google (see the login page).
        const portal = sessionStorage.getItem(PORTAL_STORAGE_KEY)
        sessionStorage.removeItem(PORTAL_STORAGE_KEY)
        try {
          loginWithToken(response.data.access_token, response.data.user, response.data.refresh_token, portal)
        } catch (err) {
          if (!(err instanceof PortalMismatchError)) throw err
          setError({ title: 'Wrong portal', message: err.message })
        }
      })
      .catch(() => {
        // The exchange endpoint also refuses a code whose account was disabled
        // between the callback and this request, so this is not only expiry.
        setError({
          title: 'Sign-in could not be completed',
          message:
            'This sign-in link is no longer valid, or access for the account has been disabled. Please try again, or contact the administrator.',
        })
      })
  }, [searchParams, loginWithToken])

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas">
        <div className="text-center max-w-sm px-4">
          <div className="text-red-500 text-5xl mb-4" aria-hidden="true">
            ⚠️
          </div>
          <h1 className="text-xl font-bold text-content mb-2">{error.title}</h1>
          <p className="text-content-muted text-sm">{error.message}</p>
          <button
            onClick={() => router.push('/login')}
            className="mt-6 px-4 py-2 bg-brand text-white rounded-lg font-medium hover:bg-brand-hover transition"
          >
            Back to login
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-canvas">
      <div className="text-center">
        <Loader2 className="w-10 h-10 text-brand animate-spin mx-auto mb-4" />
        <p className="text-content-muted font-medium">
          Completing sign-in…
        </p>
      </div>
    </div>
  )
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={null}>
      <AuthCallbackInner />
    </Suspense>
  )
}
