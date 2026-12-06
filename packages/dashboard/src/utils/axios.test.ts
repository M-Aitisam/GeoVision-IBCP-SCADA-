// packages/dashboard/src/utils/axios.test.ts
//
// The 401 interceptor: an expired access token is renewed transparently with
// the refresh token, and only a session the server refuses to renew signs out.
import axios, { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import apiClient, {
  clearSession,
  getStoredRefreshToken,
  getStoredToken,
  REFRESH_TOKEN_KEY,
  TOKEN_KEY,
  USER_KEY,
  writeSession,
} from './axios'

const USER = { id: 'u1', username: 'alice' }

function response(config: InternalAxiosRequestConfig, status: number, data: unknown = {}) {
  return { status, statusText: '', data, headers: {}, config } as AxiosResponse
}

function rejectWith(config: InternalAxiosRequestConfig, status: number) {
  return Promise.reject(
    new AxiosError('failed', String(status), config, null, response(config, status))
  )
}

/** A backend that accepts exactly one access token. */
function serveOnly(validToken: string) {
  const seen: (string | undefined)[] = []
  apiClient.defaults.adapter = async (config) => {
    const auth = config.headers.Authorization as string | undefined
    seen.push(auth)
    if (auth === `Bearer ${validToken}`) return response(config, 200, { ok: true })
    return rejectWith(config, 401)
  }
  return seen
}

function refreshResponds(data: Record<string, unknown>) {
  return vi.spyOn(axios, 'post').mockResolvedValue({ data })
}

const originalAdapter = apiClient.defaults.adapter

beforeEach(() => {
  window.localStorage.clear()
  writeSession('stale-access', USER, 'refresh-1')
})

afterEach(() => {
  apiClient.defaults.adapter = originalAdapter
  vi.restoreAllMocks()
})

describe('session storage', () => {
  it('lives in localStorage, so every tab and a reopened browser share it', () => {
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('stale-access')
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-1')
    expect(JSON.parse(window.localStorage.getItem(USER_KEY) ?? '')).toEqual(USER)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('keeps the stored refresh token when a write carries none', () => {
    writeSession('next-access', USER)
    expect(getStoredRefreshToken()).toBe('refresh-1')
  })

  it('clears all three keys on sign-out', () => {
    clearSession()
    expect(getStoredToken()).toBeNull()
    expect(getStoredRefreshToken()).toBeNull()
    expect(window.localStorage.getItem(USER_KEY)).toBeNull()
  })
})

describe('401 refresh', () => {
  it('renews an expired access token and retries the request', async () => {
    const seen = serveOnly('fresh-access')
    const refresh = refreshResponds({
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      user: USER,
    })

    const { data } = await apiClient.get('/geovision/regions')

    expect(data).toEqual({ ok: true })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh.mock.calls[0][0]).toMatch(/\/auth\/refresh$/)
    expect(refresh.mock.calls[0][1]).toEqual({ refresh_token: 'refresh-1' })
    expect(seen).toEqual(['Bearer stale-access', 'Bearer fresh-access'])
    // The rotated pair is stored, which is also what tells the other tabs.
    expect(getStoredToken()).toBe('fresh-access')
    expect(getStoredRefreshToken()).toBe('refresh-2')
  })

  it('shares one refresh between requests that fail together', async () => {
    serveOnly('fresh-access')
    const refresh = refreshResponds({
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      user: USER,
    })

    await Promise.all([apiClient.get('/a'), apiClient.get('/b'), apiClient.get('/c')])

    // Refresh tokens are single-use: a second call would have been refused.
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('uses a token another tab already rotated instead of refreshing again', async () => {
    const refresh = refreshResponds({})
    apiClient.defaults.adapter = async (config) => {
      const auth = config.headers.Authorization
      if (auth === 'Bearer other-tab-access') return response(config, 200, { ok: true })
      // While this request was in flight, another tab refreshed.
      writeSession('other-tab-access', USER, 'refresh-from-other-tab')
      return rejectWith(config, 401)
    }

    const { data } = await apiClient.get('/a')

    expect(data).toEqual({ ok: true })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('signs out when the server refuses the refresh', async () => {
    serveOnly('never')
    const config = {} as InternalAxiosRequestConfig
    vi.spyOn(axios, 'post').mockImplementation(() => rejectWith(config, 401))

    await expect(apiClient.get('/a')).rejects.toBeTruthy()

    expect(getStoredToken()).toBeNull()
    expect(getStoredRefreshToken()).toBeNull()
  })

  it('keeps the session when the refresh could not reach the server', async () => {
    serveOnly('never')
    vi.spyOn(axios, 'post').mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(apiClient.get('/a')).rejects.toBeTruthy()

    expect(getStoredRefreshToken()).toBe('refresh-1')
  })

  it('does not refresh on a wrong password', async () => {
    serveOnly('never')
    const refresh = refreshResponds({})

    await expect(apiClient.post('/auth/token', 'username=a&password=b')).rejects.toBeTruthy()

    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('apiErrorMessage for an expired session', () => {
  it('does not show the raw "Could not validate credentials" on a form', async () => {
    const { apiErrorMessage } = await import('./axios')
    const config = { headers: {} } as InternalAxiosRequestConfig
    const err = new AxiosError('failed', '401', config, null,
      response(config, 401, { detail: 'Could not validate credentials' }))
    expect(apiErrorMessage(err)).toMatch(/session has expired/)
    // Other 401 details (a wrong password at sign-in) are kept as sent.
    const login = new AxiosError('failed', '401', config, null,
      response(config, 401, { detail: 'Incorrect username or password' }))
    expect(apiErrorMessage(login)).toBe('Incorrect username or password')
  })
})
