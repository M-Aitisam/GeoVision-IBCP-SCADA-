// The report form's location: a pin from the map or GPS fills the
// coordinates, the area name fills Location details (never over the
// officer's own words), and GPS / typed coordinates move the map's pin.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ options: vi.fn(), submit: vi.fn(), analyzePhoto: vi.fn() }))
vi.mock('@/services/api/officerApi', async (orig) => {
  const actual = await orig<typeof import('@/services/api/officerApi')>()
  return { ...actual, default: api, officerApi: api }
})

import { ToastProvider } from '@/components/ui/Toast'
import { initialPin, pinFromSearch, rememberPin, reportHref, type ReportPin } from '@/lib/reportLocation'
import { ReportForm } from './reports'
import type { PlaceState } from './useReportPin'

const DISTRICTS = [{ region_id: '40295', district: 'Jaffarabad District', province: 'Balochistan', area_km2: 2445 }]

function renderForm(props: { districts?: typeof DISTRICTS; pin?: ReportPin | null; place?: PlaceState; pinOutside?: boolean; onPin?: (p: ReportPin) => void }) {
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

  it('carries a point through the report link', () => {
    const href = reportHref('40295', 28.371234, 68.300987)
    expect(pinFromSearch(new URLSearchParams(href.split('?')[1]))).toEqual({ lat: 28.37123, lng: 68.30099, source: 'map' })
    expect(pinFromSearch(new URLSearchParams('lat=abc&lon=68'))).toBeNull()
    expect(pinFromSearch(new URLSearchParams(''))).toBeNull()
  })

  it('remembers the Explore pin for its own district until it is used', () => {
    rememberPin({ regionId: '40295', lat: 28.37, lng: 68.3 })
    const at = (q: string) => initialPin(new URLSearchParams(q))
    expect(at('')).toEqual({ lat: 28.37, lng: 68.3, source: 'map' })
    expect(at('region=40295&new=1')).toMatchObject({ lat: 28.37 })
    expect(at('region=23666')).toBeNull()
    expect(at('lat=30.15&lng=71.52')).toMatchObject({ lat: 30.15, lng: 71.52 }) // the URL wins
    rememberPin(null)
    expect(at('')).toBeNull()
  })

  it('defaults to the district centre, then follows the map pin', () => {
    const onPin = vi.fn()
    const districts = [{ ...DISTRICTS[0], centroid_lat: 28.4, centroid_lon: 68.4 }]
    const { update } = renderForm({ districts, onPin })
    expect([lat().value, lng().value]).toEqual(['28.40000', '68.40000'])
    expect(screen.getByText(/District centre filled in by default/)).toBeInTheDocument()
    fireEvent.blur(lat())
    expect(onPin).not.toHaveBeenCalled()

    update({ districts, onPin, pin: { lat: 28.3, lng: 68.2, source: 'map' } })
    expect(lat().value).toBe('28.30000')
    expect(screen.getByText('📍 Location auto-filled from map')).toBeInTheDocument()

    // The pin is dropped (another district picked): back to the default.
    update({ districts, onPin, pin: null })
    expect(lat().value).toBe('28.40000')
  })

  it('will not submit a point outside the assigned districts', () => {
    renderForm({ pin: { lat: 25, lng: 67, source: 'gps' }, pinOutside: true })
    expect(screen.getByText(/outside your assigned districts\. Pick a point/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Submit incident/ }))
    expect(api.submit).not.toHaveBeenCalled()
  })
})
