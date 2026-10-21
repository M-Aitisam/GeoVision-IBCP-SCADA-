// packages/dashboard/src/components/shared/PasswordChangeGate.tsx
'use client'

import { useEffect, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthContext'
import { CHANGE_PASSWORD_PATH, isChangePasswordPath } from '@/utils/axios'

/**
 * Holds an account with an outstanding password reset on /change-password.
 *
 * This wraps the whole app in layout.tsx rather than living in ProtectedRoute,
 * because ProtectedRoute is mounted per page: a page that forgot to use it, or
 * one that renders its own shell first, would let a gated account through. The
 * API is the real boundary — get_current_user answers 403 on every route but
 * /auth/me, /auth/change-password and /auth/logout — so without a redirect
 * here the account does not see a locked door, it sees every panel on the page
 * fail at once with no explanation.
 *
 * Children render throughout. Blanking the tree while the redirect is in
 * flight would flash an empty page on every navigation for the overwhelming
 * majority of sessions, which are not gated at all; the page the gated account
 * sees for one frame is replaced before it can interact with it, and the API
 * refuses the requests behind it regardless.
 */
export default function PasswordChangeGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    // Wait for /auth/me: the optimistically restored session from storage may
    // predate the reset, so acting before the server answers could redirect an
    // account that has already changed its password.
    if (loading) return
    if (!user?.must_change_password) return
    if (isChangePasswordPath(pathname)) return
    router.replace(CHANGE_PASSWORD_PATH)
  }, [loading, user?.must_change_password, pathname, router])

  return <>{children}</>
}
