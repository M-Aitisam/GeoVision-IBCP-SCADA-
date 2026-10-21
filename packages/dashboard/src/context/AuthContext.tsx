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
import { useRouter } from 'next/navigation'
import apiClient, {
  apiErrorMessage,
  CHANGE_PASSWORD_PATH,
  clearSession,
  TOKEN_KEY,
  USER_KEY,
} from '@/utils/axios'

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
}

export interface CaptchaAnswer {
  id: string
  answer: string
}

interface AuthContextType {
  user: User | null
  /** True until the stored session has been verified against the server. */
  loading: boolean
  login: (username: string, password: string, captcha: CaptchaAnswer) => Promise<void>
  loginWithToken: (token: string, user: User) => void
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

function readStoredUser(): User | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as User) : null
  } catch {
    // Corrupt JSON in storage should not brick the app.
    return null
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
  return user.must_change_password ? CHANGE_PASSWORD_PATH : '/dashboard'
}

function writeSession(token: string, user: User): void {
  if (typeof window === 'undefined') return
  window.sessionStorage.setItem(TOKEN_KEY, token)
  window.sessionStorage.setItem(USER_KEY, JSON.stringify(user))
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
        const { data } = await apiClient.get<User>('/auth/me')
        if (!cancelled) {
          setUser(data)
          writeSession(window.sessionStorage.getItem(TOKEN_KEY) ?? '', data)
        }
      } catch {
        // Token expired or revoked. The 401 interceptor already cleared
        // storage; make sure in-memory state agrees.
        if (!cancelled) {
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

  const login = useCallback(
    async (username: string, password: string, captcha: CaptchaAnswer) => {
      // The token endpoint is OAuth2 password flow: form-encoded, not JSON.
      const form = new URLSearchParams()
      form.append('username', username)
      form.append('password', password)
      form.append('captcha_id', captcha.id)
      form.append('captcha_answer', captcha.answer)

      const { data } = await apiClient.post('/auth/token', form, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      writeSession(data.access_token, data.user)
      setUser(data.user)
      router.push(landingPathFor(data.user))
    },
    [router]
  )

  const loginWithToken = useCallback(
    (token: string, userData: User) => {
      writeSession(token, userData)
      setUser(userData)
      router.push(landingPathFor(userData))
    },
    [router]
  )

  const refreshUser = useCallback(async () => {
    const { data } = await apiClient.get<User>('/auth/me')
    setUser(data)
    if (typeof window !== 'undefined') {
      writeSession(window.sessionStorage.getItem(TOKEN_KEY) ?? '', data)
    }
  }, [])

  const logout = useCallback(() => {
    clearSession()
    setUser(null)
    // Fire-and-forget: logout is client-side, so a network failure here must
    // not keep the user signed in locally.
    void apiClient.post('/auth/logout').catch(() => undefined)
    router.push('/login')
  }, [router])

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
