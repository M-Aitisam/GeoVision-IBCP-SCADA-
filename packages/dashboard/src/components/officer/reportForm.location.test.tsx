// The report form's location: a pin from the map or GPS fills the
// coordinates, the area name fills Location details (never over the
// officer's own words), and GPS / typed coordinates move the map's pin.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ options: vi.fn(), submit: vi.fn(), uploadPhoto: vi.fn() }))
vi.mock('@/services/api/officerApi', async (orig) => {
  const actual = await orig<typeof import('@/services/api/officerApi')>()
  return { ...actual, default: api, officerApi: api }
})

import { ToastProvider } from '@/components/ui/Toast'
import type { ReportPin } from '@/lib/reportLocation'
import { ReportForm } from './reports'
import type { PlaceState } from './useReportPin'

const DISTRICTS = [{ region_id: '40295', district: 'Jaffarabad District', province: 'Balochistan', area_km2: 2445 }]

function renderForm(props: { pin?: ReportPin | null; place?: PlaceState; pinOutside?: boolean; onPin?: (p: ReportPin) => void }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (p: typeof props): ReactNode => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReportForm kind="incident" districts={DISTRICTS} defaultRegion="40295" onPin={vi.fn()} {...p} />
      </ToastProvider>
    </QueryClientProvider>
  )
  const r = render(ui(props))
  return { ...r, update: (p: typeof props) => r.rerender(ui(p)) }
}

const lat = () => screen.getByLabelText('Latitude') as HTMLInputElement
const lng = () => screen.getByLabelText('Longitude') as HTMLInputElement
const details = () => screen.getByLabelText(/Location details/) as HTMLInputElement

beforeEach(() => {
  vi.clearAllMocks()
  api.options.mockResolvedValue({
    kinds: ['incident'],
    categories: [{ value: 'flood_observation', label: 'Flood observation' }],
    severities: ['low'],
    photo: { enabled: false, max_bytes: 1, max_per_report: 1, types: [] },
  })
})

describe('report location', () => {
  it('fills coordinates from a map pin and the area name into Location details', () => {
    const pin: ReportPin = { lat: 28.371234, lng: 68.300987, source: 'map' }
    const { update } = renderForm({ pin, place: { status: 'loading' } })
    expect(lat().value).toBe('28.37123')
    expect(lng().value).toBe('68.30099')
    expect(screen.getByText('Finding the area name…')).toBeInTheDocument()

    update({ pin, place: { status: 'found', name: 'Rojhan, Jaffarabad, Balochistan' } })
    expect(details().value).toBe('Rojhan, Jaffarabad, Balochistan')
    expect(screen.getByText('Rojhan, Jaffarabad, Balochistan')).toBeInTheDocument()

    // A new pin's name replaces the automatic one...
    const next: ReportPin = { lat: 28.4, lng: 68.4, source: 'map' }
    update({ pin: next, place: { status: 'found', name: 'Dera Allah Yar, Balochistan' } })
    expect(details().value).toBe('Dera Allah Yar, Balochistan')
  })

  it("never overwrites the officer's own location details", () => {
    const pin: ReportPin = { lat: 28.37, lng: 68.3, source: 'map' }
    const { update } = renderForm({ pin, place: { status: 'loading' } })
    fireEvent.change(details(), { target: { value: 'Behind the canal bridge' } })
    update({ pin, place: { status: 'found', name: 'Rojhan, Balochistan' } })
    expect(details().value).toBe('Behind the canal bridge')
  })

  it('moves the map pin to the GPS fix', () => {
    const onPin = vi.fn()
    const getCurrentPosition = vi.fn((ok: PositionCallback) =>
      ok({ coords: { latitude: 28.5, longitude: 68.25 } } as GeolocationPosition)
    )
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true })
    renderForm({ onPin })
    fireEvent.click(screen.getByRole('button', { name: /Use my location/ }))
    expect(onPin).toHaveBeenCalledWith({ lat: 28.5, lng: 68.25, source: 'gps' })
    expect(lat().value).toBe('28.50000')
  })

  it('moves the map pin to typed coordinates once both are valid', () => {
    const onPin = vi.fn()
    renderForm({ onPin })
    fireEvent.change(lat(), { target: { value: '28.3' } })
    fireEvent.blur(lat())
    expect(onPin).not.toHaveBeenCalled()
    fireEvent.change(lng(), { target: { value: '68.2' } })
    fireEvent.blur(lng())
    expect(onPin).toHaveBeenCalledWith({ lat: 28.3, lng: 68.2, source: 'typed' })
  })

  it('will not submit a point outside the assigned districts', () => {
    renderForm({ pin: { lat: 25, lng: 67, source: 'gps' }, pinOutside: true })
    expect(screen.getByText(/outside your assigned districts\. Pick a point/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Submit incident/ }))
    expect(api.submit).not.toHaveBeenCalled()
  })
})
