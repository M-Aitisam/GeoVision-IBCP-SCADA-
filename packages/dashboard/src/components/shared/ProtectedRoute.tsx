// packages/dashboard/src/components/shared/ProtectedRoute.tsx
'use client'

import { useEffect, ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, ShieldAlert } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { FIELD_OFFICER, isFieldOfficer, roleSatisfies } from '@/lib/roles'
import Button from '@/components/ui/Button'

/**
 * Client-side auth gate.
 *
 * `output: 'export'` in next.config.js rules out Next middleware, so route
 * protection has to happen in the browser. It is a UX guard, not a security
 * boundary — the API enforces authorisation independently on every request.
 */
export default function ProtectedRoute({
  children,
  roles,
}: {
  children: ReactNode
  /** If given, the user's role must be in this list. */
  roles?: string[]
}) {
  const { isAuthenticated, loading, user } = useAuth()
  const router = useRouter()

  const roleAllowed = !roles || (user !== null && roleSatisfies(user.role, roles))
  // A field officer reaching any page not built for them (the national
  // dashboard, admin, GIS command) is sent to their own dashboard. The API
  // refuses their token on those routes anyway; this saves them a page of 403s.
  const officerElsewhere =
    user !== null && isFieldOfficer(user.role) && !(roles ?? []).includes(FIELD_OFFICER)

  useEffect(() => {
    // Wait for session verification to finish, otherwise a page reload would
    // bounce an authenticated user to /login before /auth/me has answered.
    if (loading) return
    if (!isAuthenticated) {
      router.replace('/login')
    } else if (officerElsewhere) {
      router.replace('/officer')
    }
  }, [loading, isAuthenticated, officerElsewhere, router])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas gv-grid">
        <div className="text-center">
          <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-brand" />
          <p className="text-sm text-content-muted">Loading…</p>
        </div>
      </div>
    )
  }

  if (!isAuthenticated || officerElsewhere) {
    // The effect above is already redirecting; render nothing meanwhile.
    return null
  }

  if (!roleAllowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas gv-grid px-4">
        {/* A panel rather than bare text on the canvas: this is the same
            "surface holds content" rule the rest of the app follows, and it
            gives the message a readable measure over the grid texture. */}
        <div className="w-full max-w-sm rounded border border-line bg-surface p-6 text-center shadow-sm">
          <span
            aria-hidden="true"
            className="mx-auto mb-3 flex h-9 w-9 items-center justify-center rounded-full bg-sev-watch-soft text-sev-watch"
          >
            <ShieldAlert className="h-5 w-5" />
          </span>
          <h1 className="mb-1.5 text-sm font-semibold text-content">Access restricted</h1>
          <p className="text-caption leading-relaxed text-content-muted">
            This page requires one of these roles: {roles?.join(', ')}. Your role
            is <span className="font-medium text-content">{user?.role}</span>.
          </p>
          <Button variant="secondary" size="sm" className="mt-5" onClick={() => router.push('/dashboard')}>
            Back to dashboard
          </Button>
        </div>
      </div>
    )
  }

  return <>{children}</>
}
