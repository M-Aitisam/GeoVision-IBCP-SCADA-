import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import StreetViewPanel, { streetViewEmbedUrl, streetViewLink } from './StreetViewPanel'

const point = { lat: 31.5204, lng: 74.3587, label: 'Clicked point' }

describe('StreetViewPanel', () => {
  it('without a key: no embed, says what is missing, and links to Google Maps', () => {
    render(<StreetViewPanel point={point} onClose={() => {}} apiKey={null} />)
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY')
    const link = screen.getByRole('link', { name: /Open in Google Maps/ })
    expect(link).toHaveAttribute('href', streetViewLink(point))
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link.getAttribute('href')).not.toMatch(/key=/)
  })

  it('with a key: embeds Street View at the point', () => {
    render(<StreetViewPanel point={point} onClose={() => {}} apiKey="test-browser-key" />)
    const frame = document.querySelector('iframe')!
    expect(frame.src).toBe(streetViewEmbedUrl(point, 'test-browser-key'))
    expect(frame.src).toContain('/maps/embed/v1/streetview?')
    expect(frame.src).toContain('location=31.520400%2C74.358700')
  })

  it('asks for a point when nothing is chosen', () => {
    const onClose = vi.fn()
    render(<StreetViewPanel point={null} onClose={onClose} apiKey={null} />)
    expect(screen.getByText(/Click a place on the 2D map/)).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close street-level view' }))
    expect(onClose).toHaveBeenCalled()
  })
})
