import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import PhotoGallery from './PhotoGallery'
import officerApi, { type ReportPhoto } from '@/services/api/officerApi'

const photo = (id: number, signed: string | null): ReportPhoto => ({
  id, content_type: 'image/jpeg', size_bytes: 2048, uploaded_by: 'officer1', uploaded_at: null,
  url: `/officer/reports/FR-1/photos/${id}`, signed_url: signed,
})

// jsdom has no object URLs.
URL.revokeObjectURL = URL.revokeObjectURL ?? (() => undefined)

describe('PhotoGallery', () => {
  it('loads signed URLs directly, then opens a zoomable lightbox', () => {
    const proxy = vi.spyOn(officerApi, 'photoUrl')
    render(<PhotoGallery photos={[photo(1, 'https://s/a.jpg?token=1'), photo(2, 'https://s/b.jpg?token=2')]} title="Bridge" />)

    expect(screen.getByAltText('Bridge photo 1')).toHaveAttribute('src', 'https://s/a.jpg?token=1')
    expect(proxy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Open Bridge photo 2' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('2 / 2')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in (+)' }))
    expect(dialog).toHaveTextContent('150%')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(dialog).toHaveTextContent('1 / 2')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falls back to the authenticated proxy without a signed URL', async () => {
    const proxy = vi.spyOn(officerApi, 'photoUrl').mockResolvedValue('blob:proxied')
    render(<PhotoGallery photos={[photo(3, null)]} title="Canal" />)
    expect(await screen.findByAltText('Canal photo 1')).toHaveAttribute('src', 'blob:proxied')
    expect(proxy).toHaveBeenCalledTimes(1)
  })
})
