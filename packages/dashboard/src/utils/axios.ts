// packages/dashboard/src/utils/axios.ts
import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios'

// 127.0.0.1, not localhost, for local development: on Windows "localhost"
// resolves to ::1 first, uvicorn listens on IPv4 only, and every new
// connection waited ~210 ms for the fallback. The page's own origin (and so
// CORS) is unaffected.
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/+$/, '') ||
  (process.env.NODE_ENV === 'production' ? '/api/v1' : 'http://127.0.0.1:8000/api/v1')

export const TOKEN_KEY = 'access_token'
export const REFRESH_TOKEN_KEY = 'refresh_token'
export const USER_KEY = 'user'

// `trailingSlash: true` in next.config.js means /login without the slash
// causes an extra redirect hop.
export const LOGIN_PATH = '/login/'
/** Where an account with an outstanding password reset is held. */
export const CHANGE_PASSWORD_PATH = '/change-password/'

/**
 * True when `pathname` is the change-password page, whichever way the router
 * spells it. `trailingSlash: true` means usePathname() may report either form
 * depending on how the page was reached, and a comparison that misses one of
 * them turns the gate's redirect into an infinite loop.
 */
export function isChangePasswordPath(pathname: string | null | undefined): boolean {
  return (pathname ?? '').replace(/\/+$/, '') === CHANGE_PASSWORD_PATH.replace(/\/+$/, '')
}

// The session lives in localStorage, not sessionStorage. sessionStorage is
// per tab, so every new tab and every reopened browser asked for a fresh
// sign-in; localStorage is shared by every tab of the origin and survives a
// restart, and AuthProvider listens for its `storage` event to keep the tabs in
// step. The trade-off: script on the page can read it either way, so this is
// no weaker against XSS than before, but the token now outlives the tab.
//
// Storage is unavailable during SSG/prerender, so never touch it directly.
function readKey(key: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(key)
  } catch {
    // Private browsing modes can throw on storage access.
    return null
  }
}

export function getStoredToken(): string | null {
  return readKey(TOKEN_KEY)
}

export function getStoredRefreshToken(): string | null {
  return readKey(REFRESH_TOKEN_KEY)
}

/**
 * Persist a session. `refreshToken` is optional because /auth/me only renews
 * the user, and a missing one must not erase the one already stored.
 */
export function writeSession(token: string, user: unknown, refreshToken?: string | null): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(TOKEN_KEY, token)
    window.localStorage.setItem(USER_KEY, JSON.stringify(user))
    if (refreshToken) window.localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken)
  } catch {
    /* storage full or blocked: the in-memory session still works for this tab */
  }
}

export function clearSession(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(TOKEN_KEY)
    window.localStorage.removeItem(REFRESH_TOKEN_KEY)
    window.localStorage.removeItem(USER_KEY)
  } catch {
    /* nothing useful to do */
  }
}

// Without a timeout, axios waits forever: a hung backend leaves every panel
// spinning with no way for the user to tell that it has failed. 30s is well
// past the slowest normal response while still failing in human time.
export const DEFAULT_TIMEOUT_MS = 30_000
// The region-boundary export is the one legitimately slow call — a cold
// deployment may have to build it from Earth Engine before it is persisted.
export const LONG_TIMEOUT_MS = 90_000

const apiClient = axios.create({
  baseURL: API_URL,
  timeout: DEFAULT_TIMEOUT_MS,
  headers: { 'Content-Type': 'application/json' },
})

apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getStoredToken()
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error)
)

// Calls whose 401 means "wrong credentials", not "access token expired".
// Refreshing on these would turn a mistyped password into a retry loop.
const NO_REFRESH_PATHS = ['/auth/token', '/auth/refresh', '/auth/google/exchange', '/auth/logout']

class RefreshUnreachable extends Error {}

/**
 * Ask the server for a new access token. Resolves with it, or with null when
 * the session is over (refresh token missing, expired, idle or revoked).
 * Rejects only when the server could not be reached, so a network blip does
 * not throw away a refresh token that is still good.
 */
async function requestRefresh(failedToken: string | null): Promise<string | null> {
  // Another tab may already have rotated the pair while this request was in
  // flight. Its access token is good, and our refresh token is now spent, so
  // refreshing again would fail and sign every tab out.
  const current = getStoredToken()
  if (current && current !== failedToken) return current

  const refreshToken = getStoredRefreshToken()
  if (!refreshToken) return null
  try {
    // Plain axios, not apiClient: a 401 here must not re-enter this interceptor.
    const { data } = await axios.post(
      `${API_URL}/auth/refresh`,
      { refresh_token: refreshToken },
      { timeout: DEFAULT_TIMEOUT_MS }
    )
    writeSession(data.access_token, data.user, data.refresh_token)
    return data.access_token as string
  } catch (err) {
    if (axios.isAxiosError(err) && err.response) return null
    throw new RefreshUnreachable('refresh unreachable')
  }
}

let refreshInFlight: Promise<string | null> | null = null

/**
 * One refresh at a time. Within a tab, every request that 401s together shares
 * one promise. Across tabs, the Web Locks API serialises them: refresh tokens
 * are single-use, so two tabs racing with the same one would have the loser
 * refused and signed out. Browsers without navigator.locks fall back to the
 * per-tab guard, where requestRefresh's "already rotated" check still catches
 * most races.
 */
export function refreshAccessToken(failedToken: string | null): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  const run = () => requestRefresh(failedToken)
  // lib.dom types request() as Promise<Promise<T>> for an async callback; at
  // runtime the inner promise is adopted, so it settles with the token.
  const pending = locks
    ? (locks.request('ibcp-auth-refresh', run) as unknown as Promise<string | null>)
    : run()
  const shared = pending.finally(() => {
    refreshInFlight = null
  })
  refreshInFlight = shared
  return shared
}

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean }

function bearerOf(config: InternalAxiosRequestConfig): string | null {
  const header = config.headers?.Authorization
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as RetriableConfig | undefined
    const refreshable =
      error.response?.status === 401 &&
      typeof window !== 'undefined' &&
      original !== undefined &&
      !original._retried &&
      !NO_REFRESH_PATHS.some((path) => original.url?.startsWith(path))

    if (refreshable) {
      original._retried = true
      let fresh: string | null
      try {
        fresh = await refreshAccessToken(bearerOf(original))
      } catch {
        // Could not reach the server to refresh. Keep the session: the next
        // request will try again once the network is back.
        return Promise.reject(error)
      }
      if (fresh) {
        original.headers.Authorization = `Bearer ${fresh}`
        return apiClient(original)
      }
    }

    // Only a 401 means the token is bad. A 403 is a live session lacking a
    // role, so signing the user out there would be wrong. clearSession also
    // signs out every other tab, through AuthProvider's storage listener.
    if (error.response?.status === 401 && typeof window !== 'undefined') {
      clearSession()
      const onAuthPage =
        window.location.pathname.startsWith('/login') ||
        window.location.pathname.startsWith('/register') ||
        window.location.pathname.startsWith('/auth/')
      if (!onAuthPage) {
        window.location.href = LOGIN_PATH
      }
    }
    return Promise.reject(error)
  }
)

/**
 * Pull a human-readable message out of a FastAPI error response.
 *
 * The distinctions here are the ones a user can act on: a timeout, an
 * unreachable server and a server-side fault need different responses, and
 * collapsing them into "Something went wrong" hides which one happened.
 */
export function apiErrorMessage(error: unknown, fallback = 'Something went wrong'): string {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail
    // The server's generic "bad token" text. It reaches a form only when the
    // access token has expired and could not be renewed, and read on a
    // create-account form it looks like the form's data was wrong.
    if (error.response?.status === 401 && detail === 'Could not validate credentials') {
      return 'Your session has expired. Please sign out and sign in again, then retry.'
    }
    if (typeof detail === 'string') return detail
    // Structured conflicts ({message, duplicate_of}) from /field-ops.
    if (detail && typeof detail === 'object' && typeof detail.message === 'string') return detail.message
    // FastAPI 422 returns a list of validation errors.
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0]
      if (typeof first?.msg === 'string') return first.msg
    }

    if (!error.response) {
      // No response at all: timeout, DNS failure, connection refused or CORS.
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        return 'The request timed out. The server may be busy or still starting up.'
      }
      return `Cannot reach the API at ${API_URL}. Check that the backend is running and reachable.`
    }

    const status = error.response.status
    if (status === 401) return 'Your session has expired. Please sign in again.'
    if (status === 403) return 'You do not have permission to perform this action.'
    if (status === 404) return 'That resource does not exist.'
    if (status === 409) return 'That operation conflicts with work already in progress.'
    if (status === 503) return 'That data source is temporarily unavailable.'
    if (status === 504) {
      return 'The server took too long to respond. Try again in a moment.'
    }
    if (status >= 500) return `The server returned an error (${status}).`
  }
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export default apiClient
