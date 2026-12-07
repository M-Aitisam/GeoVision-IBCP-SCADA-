// packages/dashboard/src/components/shared/OperatorScopeBanner.tsx
'use client'

// Tells an operator which district everything on the page is limited to, or
// that no district is assigned yet (the server then returns no reports, alerts
// or KPIs for them, by design). Renders nothing for national roles.
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, MapPin } from 'lucide-react'

import { useAuth, type User } from '@/context/AuthContext'
import apiClient from '@/utils/axios'

type District = NonNullable<User['districts']>[number]

export function districtName(d: District): string {
  return d.district ? `${d.district}${d.province ? `, ${d.province}` : ''}` : d.region_id
}

/** The signed-in operator's districts: from the session, else from /auth/me. */
export function useOperatorDistricts(): { isOperator: boolean; districts: District[] | null } {
  const { user } = useAuth()
  const isOperator = user?.role === 'operator'
  const known = user?.districts
  const me = useQuery({
    queryKey: ['auth', 'me', 'districts', user?.id],
    queryFn: async () => (await apiClient.get<User>('/auth/me')).data.districts ?? [],
    enabled: isOperator && known === undefined,
    staleTime: 300_000,
  })
  return { isOperator, districts: known ?? me.data ?? null }
}

export default function OperatorScopeBanner({ what = 'reports, alerts and figures' }: { what?: string }) {
  const { isOperator, districts } = useOperatorDistricts()
  if (!isOperator || districts === null) return null
  if (districts.length === 0) {
    return (
      <div role="alert" className="mb-4 flex items-start gap-2 rounded border border-sev-high/40 bg-sev-high/10 px-3 py-2 text-caption">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sev-high" aria-hidden="true" />
        <span>
          <strong>No district assigned.</strong> Operators only see {what} for their own district, so this page is
          empty until an administrator assigns you one (Users → Field officer &amp; operator districts).
        </span>
      </div>
    )
  }
  return (
    <div className="mb-4 flex items-center gap-2 rounded border border-line bg-surface-sunken/60 px-3 py-2 text-caption">
      <MapPin className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
      <span>
        Showing {what} for <strong>{districts.map(districtName).join(', ')}</strong> only.
      </span>
    </div>
  )
}
