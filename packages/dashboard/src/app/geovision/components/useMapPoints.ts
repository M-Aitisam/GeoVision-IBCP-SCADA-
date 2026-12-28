'use client'

// What the district map draws beyond the districts themselves: active alerts,
// field reports, and the reader's own position.
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import type { FocusPoint } from '@/components/map/ChoroplethMap'
import { useAuth } from '@/context/AuthContext'
import { REPORT_LIMIT } from '@/hooks/useDashboardLists'
import { useAlertList } from '@/hooks/useOperations'
import { containsPoint, labelPoint, type District } from '@/lib/districtGeometry'
import type { MapPoint } from '@/lib/mapPoints'
import { incidentReviewHref, normaliseState, reportStateLabel } from '@/lib/reportWorkflow'
import { canOperate } from '@/lib/roles'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { fieldApi, type FieldReport } from '@/services/api/geovisionApi'

/** Active alerts and field reports as map points, inside one province when it is given. */
export function useMapPoints(districtShapes: Map<string, District>, province: string): MapPoint[] {
  // Only reviewers may list reports.
  const { user } = useAuth()
  const reviewer = canOperate(user?.role)
  const alertList = useAlertList({ status: 'active', limit: 500 })
  const reportList = useQuery({
    queryKey: ['admin', 'field-reports', 'all'],
    queryFn: () => fieldApi.list({ limit: REPORT_LIMIT }),
    enabled: reviewer,
    staleTime: 30_000,
  })
  return useMemo<MapPoint[]>(() => {
    const centre = (regionId: string) => {
      const shape = districtShapes.get(regionId)
      return shape && (!province || shape.province === province) ? labelPoint(shape) : null
    }
    const place = (regionId: string) => districtShapes.get(regionId)?.name ?? regionId
    const alerts = (alertList.data?.alerts ?? []).flatMap((a): MapPoint[] => {
      const at = centre(a.region_id)
      if (!at) return []
      return [{
        id: a.alert_id, kind: 'alert', lng: at[0], lat: at[1], severity: a.severity, label: `${hazardLabel(a.hazard)}, ${place(a.region_id)}`,
        detail: severityLabel(a.severity), href: `/admin/alerts?alert=${encodeURIComponent(a.alert_id)}`,
      }]
    })
    const reports = ((reportList.data?.reports ?? []) as FieldReport[]).flatMap((r): MapPoint[] => {
      const at = centre(r.region_id)
      // A rejected report says nothing about the ground.
      if (!at || normaliseState(r.verification_status) === 'rejected') return []
      const gps = r.latitude !== null && r.longitude !== null
      return [{
        id: r.report_id, kind: 'report', lng: gps ? r.longitude! : at[0], lat: gps ? r.latitude! : at[1], severity: r.severity,
        label: r.title || r.observation.slice(0, 60), detail: `${place(r.region_id)}, ${reportStateLabel(r.verification_status).toLowerCase()}`,
        href: incidentReviewHref(r.report_id),
      }]
    })
    return [...alerts, ...reports]
  }, [alertList.data, reportList.data, districtShapes, province])
}

/** The reader's own position, asked for only when they press the button. */
export function useMyLocation(districtShapes: Map<string, District>) {
  const [me, setMe] = useState<FocusPoint | null>(null)
  const [locating, setLocating] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const locate = () => {
    if (!navigator.geolocation) {
      setProblem('This browser cannot give your location.')
      return
    }
    setLocating(true)
    setProblem(null)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false)
        const here = Array.from(districtShapes.values()).find((d) => containsPoint(d, coords.longitude, coords.latitude))
        setMe({ lat: coords.latitude, lng: coords.longitude, label: here ? `You, in ${here.name}` : 'You', zoom: 9 })
        if (!here) setProblem('You are outside the districts on this map.')
      },
      (error) => {
        setLocating(false)
        setProblem(
          error.code === error.PERMISSION_DENIED ? 'Location is blocked. Allow it for this site in the browser, then try again.' : 'Your location could not be found. Try again.'
        )
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }
    )
  }
  const clear = () => {
    setMe(null)
    setProblem(null)
  }
  return { me, locating, problem, locate, clear }
}
