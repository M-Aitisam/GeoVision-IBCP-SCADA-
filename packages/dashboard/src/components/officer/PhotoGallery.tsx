// packages/dashboard/src/components/officer/PhotoGallery.tsx
'use client'

// Field report photos for reviewers: a thumbnail grid and a full-screen
// lightbox to inspect damage (zoom with the wheel, buttons, +/- or a
// double-click; drag to pan; arrow keys between photos).
//
// Each photo loads from its signed Storage URL when the API supplied one (no
// API round trip, cached by the browser). If there is none, or it fails
// (expired after a long session), the photo is fetched once through the
// authenticated API route instead.
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'

import PhotoAnalysisBadge from './PhotoAnalysisBadge'
import officerApi, { type ReportPhoto } from '@/services/api/officerApi'

const MIN_ZOOM = 1
const MAX_ZOOM = 6

/** A displayable src for the photo: the signed URL, else a proxied object URL. */
export function usePhotoSrc(photo: ReportPhoto) {
  // Keyed on the photo id, not the object: every refetch of the report mints
  // fresh signed tokens, and swapping src for those would reload the image.
  const latest = useRef(photo)
  latest.current = photo
  const [src, setSrc] = useState<string | null>(photo.signed_url ?? null)
  const [failed, setFailed] = useState(false)
  const [proxied, setProxied] = useState(false)
  const objectUrl = useRef<string | null>(null)

  const fallback = useCallback(() => {
    if (proxied) {
      setFailed(true)
      return
    }
    setProxied(true)
    officerApi
      .photoUrl(latest.current)
      .then((u) => {
        objectUrl.current = u
        setSrc(u)
      })
      .catch(() => setFailed(true))
  }, [proxied])

  useEffect(() => {
    setSrc(latest.current.signed_url ?? null)
    setFailed(false)
    setProxied(false)
    return () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = null
    }
  }, [photo.id])

  useEffect(() => {
    if (!src && !proxied && !failed) fallback()
  }, [src, proxied, failed, fallback])

  // An <img> that fails on the signed URL hands over to the proxy.
  const onError = useCallback(() => (proxied ? setFailed(true) : fallback()), [proxied, fallback])
  return { src, failed, onError }
}

function Thumb({ photo, label, onOpen, size = 'h-28 w-36' }: { photo: ReportPhoto; label: string; onOpen?: () => void; size?: string }) {
  const { src, failed, onError } = usePhotoSrc(photo)
  if (failed) {
    return (
      <span className={`flex ${size} flex-col items-center justify-center gap-1 rounded border border-dashed border-line text-micro text-content-subtle`}>
        <ImageOff className="h-4 w-4" aria-hidden="true" /> unavailable
      </span>
    )
  }
  if (!src) return <span className={`gv-shimmer block ${size} rounded bg-surface-sunken`} aria-label="Loading photo" />
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${label}`}
      className={`group relative ${size} overflow-hidden rounded border border-line focus:outline-none focus-visible:ring-2 focus-visible:ring-brand`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} onError={onError} alt={label} loading="lazy" decoding="async"
        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
      <span className="absolute inset-0 flex items-center justify-center bg-black/0 text-white opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
        <ZoomIn className="h-5 w-5" aria-hidden="true" />
      </span>
    </button>
  )
}

function LightboxImage({ photo, label }: { photo: ReportPhoto; label: string }) {
  const { src, failed, onError } = usePhotoSrc(photo)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const setZoomClamped = useCallback((z: number) => {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
    setZoom(next)
    if (next === 1) setPan({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [photo])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') setZoomClamped(zoom * 1.5)
      else if (e.key === '-') setZoomClamped(zoom / 1.5)
      else if (e.key === '0') setZoomClamped(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom, setZoomClamped])

  const onPointerDown = (e: ReactPointerEvent) => {
    if (zoom === 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
  }
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    setPan({ x: d.px + (e.clientX - d.x) / zoom, y: d.py + (e.clientY - d.y) / zoom })
  }
  const endDrag = () => {
    drag.current = null
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
        onWheel={(e) => setZoomClamped(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2))}
        onDoubleClick={() => setZoomClamped(zoom > 1 ? 1 : 2.5)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{ touchAction: 'none' }}
      >
        {failed ? (
          <p className="flex items-center gap-2 text-sm text-white/70"><ImageOff className="h-5 w-5" /> This photo could not be loaded.</p>
        ) : !src ? (
          <span className="gv-shimmer block h-64 w-96 max-w-full rounded bg-white/10" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            onError={onError}
            alt={label}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="max-h-full max-w-full select-none object-contain"
            style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)`, transition: drag.current ? 'none' : 'transform 120ms ease-out' }}
          />
        )}
      </div>
      <div className="flex items-center justify-center gap-1 py-2 text-white">
        <IconButton label="Zoom out (-)" onClick={() => setZoomClamped(zoom / 1.5)} disabled={zoom <= MIN_ZOOM}><ZoomOut className="h-4 w-4" /></IconButton>
        <span className="w-14 text-center text-caption tabular-nums">{Math.round(zoom * 100)}%</span>
        <IconButton label="Zoom in (+)" onClick={() => setZoomClamped(zoom * 1.5)} disabled={zoom >= MAX_ZOOM}><ZoomIn className="h-4 w-4" /></IconButton>
        <IconButton label="Reset zoom (0)" onClick={() => setZoomClamped(1)} disabled={zoom === 1}><RotateCcw className="h-4 w-4" /></IconButton>
        {src && (
          <a href={src} target="_blank" rel="noreferrer" aria-label="Open full size in a new tab"
            className="ml-2 inline-flex items-center gap-1 rounded px-2 py-1 text-caption hover:bg-white/10">
            <ExternalLink className="h-4 w-4" /> Full size
          </a>
        )}
      </div>
    </div>
  )
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className="rounded p-2 hover:bg-white/10 disabled:opacity-30">
      {children}
    </button>
  )
}

function Lightbox({ photos, index, onIndex, onClose, title }: {
  photos: ReportPhoto[]; index: number; onIndex: (i: number) => void; onClose: () => void; title: string
}) {
  const count = photos.length
  const go = useCallback((d: number) => onIndex((index + d + count) % count), [index, count, onIndex])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  const p = photos[index]
  const label = `${title} photo ${index + 1} of ${count}`
  // A Radix dialog, so it also works on top of another one: focus, Escape and
  // clicks belong to the topmost.
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && onClose()}>
    <RadixDialog.Portal>
    <RadixDialog.Content aria-describedby={undefined} className="fixed inset-0 z-[1000] flex flex-col bg-black/95 focus:outline-none">
      <RadixDialog.Title className="sr-only">{label}</RadixDialog.Title>
      <div className="flex items-center justify-between px-4 py-2 text-caption text-white/80">
        <span>
          {index + 1} / {count} · uploaded by {p.uploaded_by}
          {p.uploaded_at ? ` · ${new Date(p.uploaded_at).toLocaleString()}` : ''} · {(p.size_bytes / 1024).toFixed(0)} KB
        </span>
        <button type="button" aria-label="Close (Esc)" onClick={onClose} className="rounded p-2 text-white hover:bg-white/10">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1">
        {count > 1 && (
          <button type="button" aria-label="Previous photo" onClick={() => go(-1)}
            className="absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/80">
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        <LightboxImage key={p.id} photo={p} label={label} />
        {count > 1 && (
          <button type="button" aria-label="Next photo" onClick={() => go(1)}
            className="absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/80">
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>
      {count > 1 && (
        <div className="flex justify-center gap-2 overflow-x-auto px-4 pb-3">
          {photos.map((ph, i) => (
            <div key={ph.id} className={`rounded ${i === index ? 'ring-2 ring-white' : 'opacity-60 hover:opacity-100'}`}>
              <Thumb photo={ph} label={`${title} photo ${i + 1}`} size="h-14 w-20" onOpen={() => onIndex(i)} />
            </div>
          ))}
        </div>
      )}
    </RadixDialog.Content>
    </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

export default function PhotoGallery({ photos, title = 'Field report' }: { photos: ReportPhoto[]; title?: string }) {
  const [open, setOpen] = useState<number | null>(null)
  if (photos.length === 0) return null
  return (
    <div>
      <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">
        Photos ({photos.length}) <span className="font-normal normal-case tracking-normal">· click to inspect and zoom</span>
      </h3>
      <ul className="mt-2 flex flex-wrap gap-2">
        {photos.map((p, i) => (
          <li key={p.id}>
            <Thumb photo={p} label={`${title} photo ${i + 1}`} onOpen={() => setOpen(i)} />
            {p.analysis && <div className="mt-1"><PhotoAnalysisBadge analysis={p.analysis} /></div>}
          </li>
        ))}
      </ul>
      {open !== null && (
        <Lightbox photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} title={title} />
      )}
    </div>
  )
}
