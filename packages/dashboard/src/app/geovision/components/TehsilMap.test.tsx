// packages/dashboard/src/app/geovision/components/TehsilMap.test.tsx
//
// The district map's top-right legend follows the selected layer, gives each
// drawn overlay its own card, says when a layer has no data, and the 2D/3D
// switch and district search reach the same districts and details.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ok = <T,>(data: T) => ({ isLoading: false, isError: false, error: null, data, refetch: vi.fn(), dataUpdatedAt: 1 })

const GEOMETRY = {
  type: 'FeatureCollection',
  attribution: 'Boundaries: FAO/GAUL/2015/level2',
  features: [
    {
      type: 'Feature',
      properties: { region_id: '40308', name: 'Nasirabad District', province: 'Balochistan', district: 'Nasirabad District' },
      geometry: { type: 'Polygon', coordinates: [[[67, 28], [68, 28], [68, 29], [67, 29], [67, 28]]] },
    },
    {
      type: 'Feature',
      properties: { region_id: '23614', name: 'Lahore District', province: 'Punjab', district: 'Lahore District' },
      geometry: { type: 'Polygon', coordinates: [[[74, 31], [74.5, 31], [74.5, 31.8], [74, 31.8], [74, 31]]] },
    },
  ],
}

const hazardRows = (level: string, score: number | null) =>
  ['40308', '23614'].map((id) => ({ region_id: id, score, level, confidence: 0.8, primary_driver: null, reason: null, previous_level: null, consecutive_periods: 1, data_quality: 1, status: 'ok' }))

const extentState: { features: unknown[] } = { features: [] }

vi.mock('@/hooks/useGeovision', () => ({
  useRegionGeometry: () => ok(GEOMETRY),
  useHazards: (hazard: string) =>
    ok({
      regions:
        hazard === 'flood' ? hazardRows('MINOR', 18) : hazard === 'multi_hazard' ? hazardRows('LOW', 30) : hazardRows('WATCH', 25),
    }),
  useFloodExtent: () =>
    ok({
      geojson: { type: 'FeatureCollection', features: extentState.features },
      regions: extentState.features.length ? [{ region_id: '40308', observation_date: '2026-09-02' }] : [],
      provenance: { threshold_db: -15 },
    }),
  useFloodProgression: () => ok({ points: [] }),
}))

vi.mock('@/hooks/useOperations', () => ({
  useDroughtScores: () =>
    ok({
      items: [
        { region_id: '40308', drought_score: 72, severity: 'Watch', spi_value: -0.4 },
        { region_id: '23614', drought_score: 88, severity: 'Normal', spi_value: 0.3 },
      ],
    }),
  useLatestRegions: () =>
    ok({
      regions: [
        { region_id: '40308', metrics: { ndvi: { value: 0.21 }, lst_day_c: { value: 31 } }, rainfall_window_total: { value: 12, observations: 80 } },
        { region_id: '23614', metrics: { ndvi: { value: 0.48 }, lst_day_c: { value: 27 } }, rainfall_window_total: { value: 40, observations: 80 } },
      ],
      classification: {
        ndvi: [
          { min: 0.6, label: 'Very healthy' },
          { min: 0.45, label: 'Healthy' },
          { min: 0.3, label: 'Moderate' },
          { min: 0.15, label: 'Low' },
          { min: -1.01, label: 'Very low / bare' },
        ],
      },
    }),
  useDroughtDetail: () => ok(null),
  useDistrictObservations: () => ok(undefined),
}))

const drawn = vi.hoisted(() => ({ points: [] as { id: string; kind: string }[], me: null as { lat: number; lng: number; label: string } | null, locate: vi.fn() }))
vi.mock('./useMapPoints', () => ({
  useMapPoints: () => drawn.points,
  useMyLocation: () => ({ me: drawn.me, locating: false, problem: null, locate: drawn.locate, clear: vi.fn() }),
}))

// The map engines need a canvas/WebGL; the legend and controls do not.
vi.mock('@/components/map/ChoroplethMapLazy', () => ({
  default: (props: {
    ariaLabel: string
    onSelect: (id: string | null, at: null) => void
    basemap?: string
    boundaries?: boolean
    fillOpacity?: number
    geojson: { features: unknown[] }
    focusPoint?: { lat: number; lng: number; label: string } | null
    points?: unknown[]
    heat?: unknown[]
  }) => (
    <div
      data-testid="map-2d"
      data-focus={props.focusPoint ? `${props.focusPoint.lat},${props.focusPoint.lng}` : ''}
      aria-label={props.ariaLabel}
      data-points={props.points?.length ?? 0}
      data-heat={props.heat?.length ?? 0}
      data-basemap={props.basemap}
      data-boundaries={String(props.boundaries)}
      data-opacity={String(props.fillOpacity)}
      data-count={String(props.geojson.features.length)}
    >
      <button type="button" onClick={() => props.onSelect('23614', null)}>
        pick Lahore
      </button>
    </div>
  ),
}))
vi.mock('@/components/map/DistrictMap3DLazy', () => ({
  default: (props: { ariaLabel: string; height: unknown; terrain: boolean }) => (
    <div data-testid="map-3d" aria-label={props.ariaLabel} data-columns={String(Boolean(props.height))} data-terrain={String(props.terrain)} />
  ),
}))

import TehsilMap from './TehsilMap'

function legend() {
  return within(screen.getByRole('group', { name: 'Map legend' }))
}

/** Secondary legend cards start folded (only the main layer's is open): open one by heading. */
function openLegend(heading: string) {
  const toggle = within(screen.getByLabelText(`Legend: ${heading}`)).getByRole('button')
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
}

describe('TehsilMap legend and 3D view', () => {
  beforeEach(() => {
    extentState.features = []
  })

  it('shows the legend of the active layer in the top-right stack and swaps it on layer change', () => {
    render(<TehsilMap />)
    expect(legend().getByText('Drought')).toBeInTheDocument()
    expect(legend().getByText('Extreme')).toBeInTheDocument()
    // Class names only: no score ranges, formula or coverage line.
    expect(legend().queryByText('80–100')).not.toBeInTheDocument()
    expect(legend().queryByText(/NDVI|SPI|LST|districts with data/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /^Crop health/ }))
    expect(legend().getByText('Crop health')).toBeInTheDocument()
    expect(legend().getByText('Very low / bare')).toBeInTheDocument()
    expect(legend().queryByText('≥ 0.60')).not.toBeInTheDocument()
    // Never the previous layer's legend.
    expect(legend().queryByText('Drought')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /^Crop stress/ }))
    expect(legend().getByText('Crop stress')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /^Overall risk/ }))
    expect(legend().getByText('Overall risk (all hazards)')).toBeInTheDocument()
  })

  it('adds a separate card for the flood extent overlay', () => {
    extentState.features = [
      {
        type: 'Feature',
        properties: { district: 'Nasirabad District' },
        geometry: { type: 'Polygon', coordinates: [[[67.2, 28.2], [67.4, 28.2], [67.4, 28.4], [67.2, 28.2]]] },
      },
    ]
    render(<TehsilMap initialLayer="flood" />)
    expect(legend().getByText('Flood risk')).toBeInTheDocument()
    expect(legend().getByText('Flooded area')).toBeInTheDocument()
    expect(legend().queryByText(/dB/)).not.toBeInTheDocument()
  })

  it('collapses a legend card to its heading', () => {
    render(<TehsilMap />)
    const toggle = legend().getByRole('button', { name: /^Drought/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(legend().queryByText('Extreme')).not.toBeInTheDocument()
  })

  it('switches to the 3D map, with columns on and terrain off, and explains both', () => {
    render(<TehsilMap />)
    expect(screen.getByTestId('map-2d')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '3D' }))
    const map = screen.getByTestId('map-3d')
    expect(map).toHaveAttribute('data-columns', 'true')
    expect(map).toHaveAttribute('data-terrain', 'false')
    expect(legend().getByText('3D view')).toBeInTheDocument()
    openLegend('3D view')
    expect(legend().getByText('Height: taller = drier')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '3D relief' }))
    expect(screen.getByTestId('map-3d')).toHaveAttribute('data-terrain', 'true')
    expect(legend().getByText(/measured elevation/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Data columns' }))
    expect(screen.getByTestId('map-3d')).toHaveAttribute('data-columns', 'false')
  })

  it('opens a district from the search box', () => {
    render(<TehsilMap />)
    fireEvent.change(screen.getByLabelText('Find a district'), { target: { value: 'Lahore District' } })
    expect(screen.getByRole('region', { name: 'Details for Lahore District' })).toBeInTheDocument()
    expect(screen.getByText('Agricultural stress')).toBeInTheDocument()
  })

  it('finds a district by part of its name on Enter', () => {
    render(<TehsilMap />)
    const input = screen.getByLabelText('Find a district')
    fireEvent.change(input, { target: { value: 'nasir' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('region', { name: 'Details for Nasirabad District' })).toBeInTheDocument()
  })
})

describe('TehsilMap map controls', () => {
  beforeEach(() => {
    extentState.features = []
    window.localStorage.clear()
  })

  it('switches the basemap style, lightens the fill over imagery and remembers the choice', () => {
    render(<TehsilMap />)
    const styles = within(screen.getByRole('group', { name: 'Map style' }))
    for (const name of ['Default', 'Street', 'Satellite', 'Hybrid', 'Terrain']) {
      expect(styles.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-basemap', 'default')
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-opacity', '0.78')

    fireEvent.click(styles.getByRole('button', { name: 'Satellite' }))
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-basemap', 'satellite')
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-opacity', '0.5')
    expect(styles.getByRole('button', { name: 'Satellite' })).toHaveAttribute('aria-pressed', 'true')
    expect(window.localStorage.getItem('gv.map.basemap')).toBe('satellite')
  })

  it('keeps the hazard layer and its legend when the basemap changes', () => {
    render(<TehsilMap />)
    fireEvent.click(screen.getByRole('radio', { name: /^Overall risk/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Hybrid' }))
    expect(legend().getByText('Overall risk (all hazards)')).toBeInTheDocument()
    expect(screen.getByTestId('map-2d')).toHaveAttribute('aria-label', 'District map, Overall risk layer')
  })

  it('filters the map and the search list to one province', () => {
    render(<TehsilMap />)
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-count', '2')
    fireEvent.change(screen.getByLabelText('Province filter'), { target: { value: 'Punjab' } })
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-count', '1')
    expect(screen.getByText(/1 districts in Punjab/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Province filter'), { target: { value: '' } })
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-count', '2')
  })

  it('toggles district boundary lines', () => {
    render(<TehsilMap />)
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-boundaries', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Boundaries' }))
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-boundaries', 'false')
  })

  it('opens street-level view for the selected district without exposing any key', () => {
    render(<TehsilMap />)
    fireEvent.click(screen.getByRole('button', { name: 'pick Lahore' }))
    fireEvent.click(screen.getByRole('button', { name: /Street level/ }))
    const panel = screen.getByRole('region', { name: 'Street-level view' })
    expect(within(panel).getByText(/Centre of Lahore District/)).toBeInTheDocument()
    // No key is configured in tests: no embed, but the keyless Maps link works.
    expect(panel.querySelector('iframe')).toBeNull()
    expect(within(panel).getByText(/not configured/)).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: /Open in Google Maps/ }).getAttribute('href')).toMatch(
      /^https:\/\/www\.google\.com\/maps\/@\?api=1&map_action=pano&viewpoint=31\.\d+,74\.\d+$/
    )
  })

  it('resets the view by clearing the selection', () => {
    render(<TehsilMap />)
    fireEvent.click(screen.getByRole('button', { name: 'pick Lahore' }))
    expect(screen.getByRole('region', { name: 'Details for Lahore District' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Reset view/ }))
    expect(screen.queryByRole('region', { name: 'Details for Lahore District' })).not.toBeInTheDocument()
  })
})

describe('TehsilMap incident analysis', () => {
  const incident = { lat: 31.5204, lng: 74.3587, label: 'Incident FR-1', reportId: 'FR-1', streetView: true }

  it('centres the 2D map on the incident and opens Street View at its exact point', () => {
    render(<TehsilMap initialDimension="2d" initialRegionId="23614" incident={incident} />)

    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-focus', '31.5204,74.3587')
    const panel = screen.getByRole('region', { name: 'Street-level view' })
    expect(within(panel).getByText(/Incident FR-1 · 31.5204, 74.3587/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Street level/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('links back to the incident review and can reopen Street View there', () => {
    render(<TehsilMap initialDimension="2d" incident={{ ...incident, streetView: false }} />)

    expect(screen.queryByRole('region', { name: 'Street-level view' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Street View at incident' }))
    expect(screen.getByRole('region', { name: 'Street-level view' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to incident review/ })).toHaveAttribute(
      'href', '/admin/field-reports/review?id=FR-1'
    )
  })

  it('has no focus point without an incident', () => {
    render(<TehsilMap initialDimension="2d" />)
    expect(screen.getByTestId('map-2d')).toHaveAttribute('data-focus', '')
  })
})

describe('TehsilMap markers, heatmap and location', () => {
  beforeEach(() => {
    drawn.points = []
    drawn.me = null
  })

  it('draws no report markers, and the density of alerts and reports on request', () => {
    drawn.points = [{ id: 'A', kind: 'alert' }, { id: 'R1', kind: 'report' }, { id: 'R2', kind: 'report' }]
    render(<TehsilMap />)
    const map = () => screen.getByTestId('map-2d').dataset
    // Markers (numbered circles) were removed from the map by request.
    expect(map()).toMatchObject({ points: '0', heat: '0' })
    expect(screen.queryByRole('button', { name: /^Markers/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Heatmap' }))
    expect(map()).toMatchObject({ points: '0', heat: '3' })
    openLegend('Alerts and reports')
    expect(legend().getByText('Many')).toBeInTheDocument()
  })

  it('offers no heatmap when there is nothing to draw', () => {
    render(<TehsilMap />)
    expect(screen.getByRole('button', { name: 'Heatmap' })).toBeDisabled()
  })

  it('goes to the reader only when asked', () => {
    drawn.me = { lat: 31.5, lng: 74.3, label: 'You' }
    render(<TehsilMap />)
    expect(screen.getByTestId('map-2d').dataset.focus).toBe('31.5,74.3')
    expect(drawn.locate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'My location' }))
    expect(drawn.locate).toHaveBeenCalledOnce()
  })
})
