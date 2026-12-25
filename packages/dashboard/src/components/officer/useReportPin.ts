// packages/dashboard/src/components/officer/useReportPin.ts
'use client'

// The report location shared by the district map and the report form on the
// officer report pages: a click on the map, "Use my location" or typed
// coordinates all set the same pin. The pin selects the assigned district it
// falls in, and its place name is looked up for the form.
import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useOfficerMap } from '@/hooks/useOfficer'
import { initialPin, placeName, regionAt, type ReportPin } from '@/lib/reportLocation'

export type PlaceState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'found'; name: string }
  | { status: 'none' }
  | { status: 'error' }

export interface ReportPinState {
  pin: ReportPin | null
  place: PlaceState
  /** Assigned district the pin is in; null when outside all of them. */
  pinRegion: string | null
  /** A pin exists, the boundaries are loaded, and it is in no assigned district. */
  pinOutside: boolean
  setPin: (pin: ReportPin) => void
  /** District picked in the form: drops a pin that is not inside it. */
  selectRegion: (regionId: string) => void
}

export function useReportPin(assigned: string[], select: (regionId: string) => void): ReportPinState {
  const map = useOfficerMap()
  const features = map.data?.boundaries.features
  // Starts at the point carried over from Explore My District, when there is one.
  const search = useSearchParams()
  const [pin, setPinState] = useState<ReportPin | null>(() => initialPin(search))
  const [place, setPlace] = useState<PlaceState>({ status: 'idle' })
  const assignedKey = assigned.join(',')

  const pinRegion = useMemo(() => {
    if (!pin || !features) return null
    const id = regionAt(features, pin.lat, pin.lng)
    return id && assignedKey.split(',').includes(id) ? id : null
  }, [pin, features, assignedKey])

  // A carried-over pin opens its own district when the URL names none.
  const carried = useRef(Boolean(pin) && !search.get('region'))
  useEffect(() => {
    if (!carried.current || !pinRegion) return
    carried.current = false
    select(pinRegion)
  }, [pinRegion, select])

  const setPin = useCallback(
    (next: ReportPin) => {
      setPinState(next)
      const id = features ? regionAt(features, next.lat, next.lng) : null
      if (id && assignedKey.split(',').includes(id)) select(id)
    },
    [features, assignedKey, select]
  )

  const selectRegion = useCallback(
    (regionId: string) => {
      select(regionId)
      setPinState((p) => (p && features && regionAt(features, p.lat, p.lng) !== regionId ? null : p))
    },
    [select, features]
  )

  // One lookup per pin, after it settles (the service allows one request a second).
  useEffect(() => {
    if (!pin) {
      setPlace({ status: 'idle' })
      return
    }
    const ctrl = new AbortController()
    setPlace({ status: 'loading' })
    const timer = window.setTimeout(() => {
      placeName(pin.lat, pin.lng, ctrl.signal)
        .then((name) => setPlace(name ? { status: 'found', name } : { status: 'none' }))
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name !== 'AbortError') setPlace({ status: 'error' })
        })
    }, 700)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [pin])

  const pinOutside = Boolean(pin && features && !pinRegion)
  return { pin, place, pinRegion, pinOutside, setPin, selectRegion }
}
