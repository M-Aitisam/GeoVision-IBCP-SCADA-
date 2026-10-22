// packages/dashboard/src/context/AuthContext.test.tsx
//
// One sign-in per browser: the session survives a reload or a reopened
// browser, follows sign-in and sign-out across tabs, and ends after two hours
// with nobody at the keyboard.
import { act, render, screen, waitFor } from '@testing-library/react'
import { AxiosError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const push = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
}))

// Hoisted: vi.mock's factory runs before the module body.
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/utils/axios', async () => {
  const actual = await vi.importActual<typeof import('@/utils/axios')>('@/utils/axios')
  return { ...actual, default: api }
})

import { AuthProvider, IDLE_TIMEOUT_MS, useAuth } from './AuthContext'
import { REFRESH_TOKEN_KEY, TOKEN_KEY, USER_KEY, writeSession } from '@/utils/axios'

const ALICE = { id: 'u1', username: 'alice', email: 'a@x.org', full_name: null, role: 'user', team: null }

function Probe() {
  const { user, loading } = useAuth()
  return <p>{loading ? 'loading' : user ? `signed in as ${user.username}` : 'signed out'}</p>
}

function renderProvider() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  )
}

/** What a browser delivers to this tab when another tab writes storage. */
function otherTabWrote(key: string | null) {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  api.get.mockReset()
  api.post.mockReset().mockResolvedValue({ data: {} })
  push.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('persisted sign-in', () => {
  it('restores the session from localStorage on mount and verifies it with /auth/me', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockResolvedValue({ data: ALICE })

    renderProvider()

    expect(await screen.findByText('signed in as alice')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/auth/me')
  })

  it('stays loading until /auth/me answers, so no guard redirects early', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    let answer: (value: unknown) => void = () => {}
    api.get.mockReturnValue(new Promise((resolve) => (answer = resolve)))

    renderProvider()

    expect(screen.getByText('loading')).toBeInTheDocument()
    await act(async () => answer({ data: ALICE }))
    expect(screen.getByText('signed in as alice')).toBeInTheDocument()
  })

  it('signs out cleanly when the session cannot be renewed', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockRejectedValue(
      new AxiosError('nope', '401', undefined, null, {
        status: 401,
      } as never)
    )

    renderProvider()

    expect(await screen.findByText('signed out')).toBeInTheDocument()
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull()
    expect(window.localStorage.getItem(USER_KEY)).toBeNull()
  })

  it('keeps the session when the API is merely unreachable', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'))

    renderProvider()

    expect(await screen.findByText('signed in as alice')).toBeInTheDocument()
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-1')
  })
})

describe('cross-tab sync', () => {
  it('signs this tab out when another tab signs out', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockResolvedValue({ data: ALICE })
    renderProvider()
    await screen.findByText('signed in as alice')

    window.localStorage.clear()
    otherTabWrote(TOKEN_KEY)

    expect(screen.getByText('signed out')).toBeInTheDocument()
  })

  it('signs this tab in when another tab signs in', async () => {
    renderProvider()
    await screen.findByText('signed out')

    writeSession('access-1', ALICE, 'refresh-1')
    otherTabWrote(USER_KEY)

    expect(screen.getByText('signed in as alice')).toBeInTheDocument()
  })

  it('ignores storage keys that are not the session', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockResolvedValue({ data: ALICE })
    renderProvider()
    await screen.findByText('signed in as alice')

    window.localStorage.removeItem(TOKEN_KEY)
    otherTabWrote('theme')

    expect(screen.getByText('signed in as alice')).toBeInTheDocument()
  })
})

describe('logout', () => {
  it('revokes the refresh token server-side', async () => {
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockResolvedValue({ data: ALICE })
    let logout: () => void = () => {}
    function Grab() {
      logout = useAuth().logout
      return null
    }
    render(
      <AuthProvider>
        <Probe />
        <Grab />
      </AuthProvider>
    )
    await screen.findByText('signed in as alice')

    act(() => logout())

    expect(api.post).toHaveBeenCalledWith('/auth/logout', { refresh_token: 'refresh-1' })
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull()
    expect(screen.getByText('signed out')).toBeInTheDocument()
  })
})

describe('inactivity', () => {
  async function signedInWithFakeTimers() {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    writeSession('access-1', ALICE, 'refresh-1')
    api.get.mockResolvedValue({ data: ALICE })
    renderProvider()
    await screen.findByText('signed in as alice')
  }

  it('signs out after two hours with no input', async () => {
    await signedInWithFakeTimers()

    await act(async () => {
      vi.advanceTimersByTime(IDLE_TIMEOUT_MS + 60_000)
    })

    expect(screen.getByText('signed out')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/auth/logout', { refresh_token: 'refresh-1' })
  })

  it('stays signed in while the user keeps working', async () => {
    await signedInWithFakeTimers()

    for (let i = 0; i < 6; i++) {
      await act(async () => {
        vi.advanceTimersByTime(30 * 60_000)
        window.dispatchEvent(new KeyboardEvent('keydown'))
      })
    }

    // Three hours elapsed, never two of them idle.
    expect(screen.getByText('signed in as alice')).toBeInTheDocument()
  })
})
