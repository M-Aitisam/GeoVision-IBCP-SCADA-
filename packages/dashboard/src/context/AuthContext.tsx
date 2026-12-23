// packages/dashboard/src/context/AuthContext.tsx
'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from 'react'
import axios from 'axios'
import { useRouter } from 'next/navigation'
import apiClient, {
  CHANGE_PASSWORD_PATH,
  clearSession,
  getStoredRefreshToken,
  getStoredToken,
  TOKEN_KEY,
  USER_KEY,
  writeSession,
} from '@/utils/axios'
import { homeFor } from '@/lib/roles'
import { portalByKey, PortalMismatchError, roleFitsPortal } from '@/lib/portals'

export interface User {
  id: string
  username: string
  email: string
  full_name: string | null
  role: string
  team: string | null
  /**
   * True while an administrator's password reset is still outstanding. The API
   * answers 403 on every route but /auth/me, /auth/change-password and
   * /auth/logout until it clears, so PasswordChangeGate sends the account to
   * /change-password rather than letting it walk into a wall of failed
   * requests. Optional because a session stored before this field existed
   * deserialises without it.
   */
  must_change_password?: boolean
  /**
   * The districts a district-bound account (field officer, operator) works
   * in, from /auth/me. Absent for national roles and for sessions stored
   * before this field existed.
   */
  districts?: { region_id: string; district: string | null; province: string | null }[]
}

export interface CaptchaAnswer {
  id: string
  answer: string
}

interface AuthContextType {
  user: User | null
  /** True until the stored session has been verified against the server. */
  loading: boolean
  /** `portal` (admin | operator | field_officer) refuses an account of another role. */
  login: (username: string, password: string, captcha: CaptchaAnswer, portal?: string | null) => Promise<void>
  /** Throws PortalMismatchError, without signing in, when the role does not fit `portal`. */
  loginWithToken: (token: string, user: User, refreshToken?: string, portal?: string | null) => void
  logout: () => void
  /**
   * Re-read the session from /auth/me.
   *
   * Needed after a self-service password change: must_change_password is now
   * false on the server, but the copy held here still says true, and
   * PasswordChangeGate would bounce the account straight back to
   * /change-password the moment it navigated away.
   */
  refreshUser: () => Promise<void>
  isAuthenticated: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

/**
 * Sign out after this long with no mouse, keyboard, touch or scroll input in
 * any tab. The server's refresh-token idle window cannot do this on its own:
 * the dashboard's polling queries keep refreshing an open tab nobody is
 * looking at. This is a UX safeguard for an unattended screen, not a security
 * boundary; the server-side limits are the ones that hold against an attacker.
 */
export const IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000
/** Last input time, shared by every tab so one busy tab keeps the others alive. */
export const ACTIVITY_KEY = 'last_activity'
// Input events fire many times a second; storage writes do not need to.
const ACTIVITY_WRITE_THROTTLE_MS = 30_000
const IDLE_CHECK_INTERVAL_MS = 60_000
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel', 'scroll'] as const

function readStoredUser(): User | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as User) : null
  } catch {
    // Corrupt JSON in storage should not brick the app.
    return null
  }
}

function readLastActivity(): number {
  try {
    return Number(window.localStorage.getItem(ACTIVITY_KEY)) || 0
  } catch {
    return 0
  }
}

function writeLastActivity(at: number): void {
  try {
    window.localStorage.setItem(ACTIVITY_KEY, String(at))
  } catch {
    /* without storage the timer just runs per tab */
  }
}

/**
 * Where a just-signed-in account lands.
 *
 * Sending a gated account to /dashboard would work — PasswordChangeGate would
 * bounce it straight back out — but it costs a wasted render of a page whose
 * every request is about to 403. Deciding it here is both quicker and the
 * honest answer to "where does this sign-in go".
 */
function landingPathFor(user: User): string {
  // Otherwise field officers land on their own dashboard, everyone else on the
  // main one.
  return user.must_change_password ? CHANGE_PASSWORD_PATH : homeFor(user.role)
}

/**
 * Throws, before any session is stored, when the account's role does not fit
 * the chosen portal. The just-issued refresh token is revoked so the refused
 * sign-in leaves nothing usable behind.
 */
function refusePortalMismatch(user: User, refreshToken: string | undefined, portal: string | null | undefined) {
  const chosen = portalByKey(portal)
  if (!chosen || roleFitsPortal(user.role, chosen.key)) return
  if (refreshToken) {
    void apiClient.post('/auth/logout', { refresh_token: refreshToken }).catch(() => undefined)
  }
  throw new PortalMismatchError(chosen)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const router = useRouter()

  useEffect(() => {
    let cancelled = false

    async function restoreSession() {
      const stored = readStoredUser()
      if (!stored) {
        // Nothing to verify; we are definitively signed out.
        if (!cancelled) setLoading(false)
        return
      }

      // Optimistically render the stored user so a reload does not flash the
      // signed-out UI, but keep `loading` true until the server confirms.
      if (!cancelled) setUser(stored)

      try {
        // An access token that expired while the browser was closed is
        // renewed by the 401 interceptor here, so a reopen within the
        // refresh token's idle window lands signed in.
        const { data } = await apiClient.get<User>('/auth/me')
        if (!cancelled) {
          setUser(data)
          writeSession(getStoredToken() ?? '', data)
        }
      } catch (err) {
        // 401: the session could not be refreshed (the interceptor already
        // cleared storage). 403: the account was disabled. Either way, signed
        // out. Anything else — the API unreachable or failing — says nothing
        // about the session, and signing out on it would make every backend
        // restart cost each user a fresh sign-in; the next real 401 still
        // signs out.
        const status = axios.isAxiosError(err) ? err.response?.status : undefined
        if (!cancelled && (status === 401 || status === 403)) {
          clearSession()
          setUser(null)
        }
      } finally {
        // Previously this ran synchronously alongside a floating promise, so
        // consumers saw loading:false while verification was still in flight
        // and briefly rendered an authenticated UI for a revoked token.
        if (!cancelled) setLoading(false)
      }
    }

    void restoreSession()
    return () => {
      cancelled = true
    }
  }, [])

  // Keep every tab on the same session. The storage event fires in the other
  // tabs of the origin, never in the one that wrote, so this only ever reacts
  // to a sign-in, sign-out or token refresh made somewhere else.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      // key is null when storage was cleared wholesale.
      if (event.key !== null && event.key !== TOKEN_KEY && event.key !== USER_KEY) return
      if (!getStoredToken()) {
        // ProtectedRoute sends the tab to /login once user is null.
        setUser(null)
        return
      }
      const stored = readStoredUser()
      if (!stored) return
      // A refresh in another tab rewrites the same user; keeping the old
      // object avoids re-rendering every consumer for no change.
      setUser((prev) => (prev && JSON.stringify(prev) === JSON.stringify(stored) ? prev : stored))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const login = useCallback(
    async (username: string, password: string, captcha: CaptchaAnswer, portal?: string | null) => {
      // The token endpoint is OAuth2 password flow: form-encoded, not JSON.
      const form = new URLSearchParams()
      form.append('username', username)
      form.append('password', password)
      form.append('captcha_id', captcha.id)
      form.append('captcha_answer', captcha.answer)

      const { data } = await apiClient.post('/auth/token', form, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      refusePortalMismatch(data.user, data.refresh_token, portal)
      writeSession(data.access_token, data.user, data.refresh_token)
      setUser(data.user)
      router.push(landingPathFor(data.user))
    },
    [router]
  )

  const loginWithToken = useCallback(
    (token: string, userData: User, refreshToken?: string, portal?: string | null) => {
      refusePortalMismatch(userData, refreshToken, portal)
      writeSession(token, userData, refreshToken)
      setUser(userData)
      router.push(landingPathFor(userData))
    },
    [router]
  )

  const refreshUser = useCallback(async () => {
    const { data } = await apiClient.get<User>('/auth/me')
    setUser(data)
    writeSession(getStoredToken() ?? '', data)
  }, [])

  const logout = useCallback(() => {
    // Read before clearing: the server revokes by the refresh token itself.
    const refreshToken = getStoredRefreshToken()
    clearSession()
    setUser(null)
    // Fire-and-forget: a network failure here must not keep the user signed
    // in locally. The refresh token then simply ages out server-side.
    void apiClient.post('/auth/logout', { refresh_token: refreshToken }).catch(() => undefined)
    router.push('/login')
  }, [router])

  const signedIn = user !== null
  useEffect(() => {
    if (!signedIn) return
    let lastWrite = 0
    const markActive = () => {
      const now = Date.now()
      if (now - lastWrite < ACTIVITY_WRITE_THROTTLE_MS) return
      lastWrite = now
      writeLastActivity(now)
    }
    // Signing in or reopening the app is itself activity.
    markActive()
    for (const name of ACTIVITY_EVENTS) {
      // Capture, because scroll does not bubble out of inner scroll panes.
      window.addEventListener(name, markActive, { capture: true, passive: true })
    }
    const timer = window.setInterval(() => {
      if (Date.now() - readLastActivity() >= IDLE_TIMEOUT_MS) logout()
    }, IDLE_CHECK_INTERVAL_MS)
    return () => {
      for (const name of ACTIVITY_EVENTS) {
        window.removeEventListener(name, markActive, { capture: true })
      }
      window.clearInterval(timer)
    }
  }, [signedIn, logout])

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      loading,
      login,
      loginWithToken,
      logout,
      refreshUser,
      isAuthenticated: user !== null,
    }),
    [user, loading, login, loginWithToken, logout, refreshUser]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
