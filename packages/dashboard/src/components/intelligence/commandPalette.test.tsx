import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ user: { role: 'super_admin', username: 'root' }, logout: vi.fn() }))
const nav = vi.hoisted(() => ({ push: vi.fn() }))
const drawer = vi.hoisted(() => ({ openRegion: vi.fn(), openEvent: vi.fn() }))
const staff = vi.hoisted(() => ({ hierarchy: vi.fn() }))
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('next/navigation', () => ({ useRouter: () => nav }))
vi.mock('@/store/intelligenceDrawer', () => drawer)
vi.mock('@/hooks/usePagePermissions', () => ({ useMyPages: () => ({ keys: null, loading: false }) }))
vi.mock('@/hooks/useGeovision', () => ({
  useHierarchy: () => staff.hierarchy(),
  useHazardEvents: () => ({ data: { events: [] }, isLoading: false }),
}))
vi.mock('@/hooks/useOperations', () => ({ useAlertList: () => ({ data: { alerts: [] }, isLoading: false }) }))
vi.mock('@/hooks/useOfficer', () => ({
  useOfficerProfile: () => ({ data: { districts: [{ region_id: '7', district: 'Attock District', province: 'Punjab' }] }, isLoading: false }),
}))

import CommandPalette, { OPEN_PALETTE_EVENT } from './CommandPalette'

const openPalette = () => act(() => void window.dispatchEvent(new Event(OPEN_PALETTE_EVENT)))
const labels = () => screen.getAllByRole('option').map((o) => o.querySelector('.font-medium')?.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  auth.user = { role: 'super_admin', username: 'root' }
  staff.hierarchy.mockReturnValue({ data: { regions: [{ region_id: '9', district: 'Thatta', name: 'Thatta', province: 'Sindh' }], provinces: [] }, isLoading: false })
})

describe('command palette', () => {
  it('opens with Ctrl+K and closes with Escape', async () => {
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(await screen.findByRole('combobox', { name: 'Search' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('moves with the arrows and opens the highlighted page', async () => {
    render(<CommandPalette />)
    openPalette()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(nav.push).toHaveBeenCalledWith('/geovision')
  })

  it('opens what was typed even when Enter comes before the results', async () => {
    render(<CommandPalette />)
    openPalette()
    await userEvent.keyboard('thatta{Enter}')
    await waitFor(() => expect(drawer.openRegion).toHaveBeenCalledWith('9'))
    expect(nav.push).not.toHaveBeenCalled()
  })

  it('lists what was opened last time first, for that account only', async () => {
    render(<CommandPalette />)
    openPalette()
    await userEvent.keyboard('activity{Enter}')
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/admin/audit-logs'))
    openPalette()
    expect(screen.getByText('Recent')).toBeInTheDocument()
    expect(labels()[0]).toBe('Activity Log')
    await userEvent.keyboard('{Escape}')
    auth.user = { role: 'operator', username: 'other' }
    openPalette()
    expect(screen.queryByText('Recent')).not.toBeInTheDocument()
  })

  it('does not offer an account a recent page it may no longer open', () => {
    window.localStorage.setItem('gv.palette.recent.root', JSON.stringify([{ id: 'n:/admin/users', label: 'Users', target: { kind: 'page', href: '/admin/users' } }]))
    auth.user = { role: 'operator', username: 'root' }
    render(<CommandPalette />)
    openPalette()
    expect(screen.queryByText('Recent')).not.toBeInTheDocument()
    expect(labels()).not.toContain('Users')
  })

  it('gives a field officer their own pages and districts, and asks for nothing else', async () => {
    auth.user = { role: 'field_officer', username: 'fo' }
    render(<CommandPalette />)
    openPalette()
    expect(labels()).toEqual(expect.arrayContaining(['Attock District', 'Drought', 'File a new report']))
    expect(labels()).not.toEqual(expect.arrayContaining(['Users']))
    expect(staff.hierarchy).not.toHaveBeenCalled()
    await userEvent.keyboard('attock{Enter}')
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/officer/district/?region=7'))
  })
})
