// packages/dashboard/src/components/shared/ProtectedRoute.tsx
'use client'

import { useEffect, ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Loader2, ShieldAlert } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useMyPages } from '@/hooks/usePagePermissions'
import { pageAllowed, pageKeyForPath, retiredRedirect } from '@/lib/pagePermissions'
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
  everyRole = false,
}: {
  children: ReactNode
  /** If given, the user's role must be in this list. */
  roles?: string[]
  /**
   * A page every signed-in account uses whatever its role (/change-password).
   * Turns off the field-officer redirect below: without this, an officer whose
   * password was reset was sent to /officer, PasswordChangeGate sent them back
   * here, and the two redirects looped with only the loader ever showing.
   */
  everyRole?: boolean
}) {
  const { isAuthenticated, loading, user } = useAuth()
  const router = useRouter()
  const pathname = usePathname()

  // The configured policy, which is a separate question from the role ladder:
  // a super_admin may hide a page from a role that the built-in gate would let
  // in. Null while it is still being fetched, which permits — the API refuses
  // the page's requests meanwhile, and hiding a page the account is entitled
  // to on every slow load would be the worse failure.
  const { keys: allowedPages } = useMyPages()
  // A page retired from the UI sends everyone, super_admin included, on to
  // its replacement. See RETIRED_ROUTES.
  const retiredTo = retiredRedirect(pathname)
  const pageKey = pageKeyForPath(pathname)
  // /dashboard is where a withheld page redirects to, so it is the one page
  // that cannot be redirected away from: hiding it from a role would otherwise
  // bounce that role between /dashboard and itself forever. It still gets the
  // "Access restricted" panel below, which is a dead end but a legible one.
  const isRedirectTarget = pageKey === 'dashboard'
  const pagePermitted =
    isRedirectTarget || pageAllowed(user?.role, pageKey, allowedPages)
  const dashboardWithheld =
    isRedirectTarget && !pageAllowed(user?.role, pageKey, allowedPages)

  // roleSatisfies, not roles.includes: a page marked roles={['admin']} must be
  // reachable by the tier above it. The literal check this replaced showed a
  // super_admin the "Access restricted" panel on every /admin route — the one
  // account that outranks everybody was the only one locked out.
  const roleAllowed = !roles || (user !== null && roleSatisfies(user.role, roles))
  // A field officer reaching any page not built for them (the national
  // dashboard, admin, GIS command) is sent to their own dashboard. The API
  // refuses their token on those routes anyway; this saves them a page of 403s.
  const officerElsewhere =
    !everyRole &&
    user !== null &&
    isFieldOfficer(user.role) &&
    !(roles ?? []).includes(FIELD_OFFICER)

  useEffect(() => {
    // Wait for session verification to finish, otherwise a page reload would
    // bounce an authenticated user to /login before /auth/me has answered.
    if (loading) return
    if (!isAuthenticated) {
      router.replace('/login')
      return
    }
    if (officerElsewhere) {
      router.replace('/officer')
      return
    }
    if (retiredTo) {
      router.replace(retiredTo)
      return
    }
    // A page the configured policy withholds is not an "Access restricted"
    // panel but a redirect: the page is not part of this role's console at
    // all, so explaining which roles may see it would disclose the policy to
    // the one account it was applied to.
    if (!pagePermitted) {
      router.replace(isFieldOfficer(user?.role) ? '/officer' : '/dashboard')
    }
  }, [loading, isAuthenticated, officerElsewhere, retiredTo, pagePermitted, user?.role, router])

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

  if (!isAuthenticated || officerElsewhere || retiredTo || !pagePermitted) {
    // The effect above is already redirecting; render nothing meanwhile.
    return null
  }

  if (!roleAllowed || dashboardWithheld) {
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
          {dashboardWithheld ? (
            <p className="text-caption leading-relaxed text-content-muted">
              An administrator has withheld this page from the{' '}
              <span className="font-medium text-content">{user?.role}</span>{' '}
              role. Contact your system administrator.
            </p>
          ) : (
            <p className="text-caption leading-relaxed text-content-muted">
              This page requires one of these roles: {roles?.join(', ')}. Your role
              is <span className="font-medium text-content">{user?.role}</span>.
            </p>
          )}
          {/* No "Back to dashboard" when the dashboard is the withheld page:
              a button that reloads the page you are already stuck on is worse
              than no button. */}
          {!dashboardWithheld && (
            <Button variant="secondary" size="sm" className="mt-5" onClick={() => router.push('/dashboard')}>
              Back to dashboard
            </Button>
          )}
        </div>
      </div>
    )
  }

  return <>{children}</>
}
