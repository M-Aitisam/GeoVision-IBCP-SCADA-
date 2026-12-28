// packages/dashboard/src/components/officer/OfficerShell.tsx
'use client'

// The field officer's frame: its own sidebar, never the national one.
//
// The layout is the shared ShellFrame; the menu, the bell and the assigned
// district are the officer's own.
// Access is enforced by the API (field officers are confined to /officer);
// ProtectedRoute here only keeps other roles off pages that would 403.
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { MapPin } from 'lucide-react'
import { Suspense, type ReactNode } from 'react'

import { visibleSections } from '@/components/shell/navigation'
import PageBody from '@/components/shell/PageBody'
import PageHeader from '@/components/shell/PageHeader'
import ShellFrame from '@/components/shell/ShellFrame'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { useOfficerAlerts, useOfficerProfile } from '@/hooks/useOfficer'
import { useMyPages } from '@/hooks/usePagePermissions'
import { districtName, pickDistrict } from '@/lib/officer'
import { FIELD_OFFICER } from '@/lib/roles'
import OfficerBell from './OfficerBell'

/** The district this page shows, from ?region= when it is one of the officer's. */
export function useSelectedDistrict() {
  const profile = useOfficerProfile()
  const search = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const districts = profile.data?.districts ?? []
  const regionId = pickDistrict(
    districts.map((d) => d.region_id),
    search.get('region')
  )
  const select = (id: string) => {
    const params = new URLSearchParams(search.toString())
    params.set('region', id)
    router.replace(`${pathname}?${params.toString()}`)
  }
  return {
    profile,
    districts,
    regionId,
    district: districts.find((d) => d.region_id === regionId) ?? null,
    select,
  }
}

function DistrictSwitcher() {
  const { districts, regionId, select } = useSelectedDistrict()
  if (districts.length < 2) return null
  return (
    <label className="flex items-center gap-2 text-caption text-content-muted">
      <span className="hidden sm:inline">District</span>
      <select
        value={regionId ?? ''}
        onChange={(e) => select(e.target.value)}
        className="gv-select h-9 rounded border border-line bg-surface px-3 pr-8 text-sm text-content"
        aria-label="Choose district"
      >
        {districts.map((d) => (
          <option key={d.region_id} value={d.region_id}>
            {districtName(d)}
          </option>
        ))}
      </select>
    </label>
  )
}

function AssignedDistricts() {
  const profile = useOfficerProfile()
  const names = (profile.data?.districts ?? []).map(districtName).join(', ')
  return (
    <p className="flex items-center gap-2 border-t border-line px-[19px] py-3 text-caption text-content-muted" title={names || undefined}>
      <MapPin className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
      <span className="truncate">{profile.isLoading ? 'Loading your district' : names || 'No district assigned'}</span>
    </p>
  )
}

function Frame({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  const search = useSearchParams()
  const { keys: allowedPages } = useMyPages()
  const unread = useOfficerAlerts('open').data?.unread ?? 0
  const region = search.get('region')

  return (
    <ShellFrame
      navLabel="Field officer"
      homeHref="/officer"
      sections={visibleSections(FIELD_OFFICER, allowedPages)}
      counts={{ '/officer/alerts': { count: unread, label: 'unread' } }}
      // Keep the chosen district when moving between pages.
      hrefFor={(item) => (region && item.href !== '/officer/profile' ? `${item.href}?region=${encodeURIComponent(region)}` : item.href)}
      bell={<OfficerBell />}
      sidebarFooter={<AssignedDistricts />}
    >
      <PageBody>
        <PageHeader
          title={title}
          actions={
            <>
              <DistrictSwitcher />
              {actions}
            </>
          }
        />
        {children}
      </PageBody>
    </ShellFrame>
  )
}

export default function OfficerShell(props: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <ProtectedRoute roles={[FIELD_OFFICER]}>
      {/* useSearchParams under static export needs a Suspense boundary. */}
      <Suspense fallback={null}>
        <Frame {...props} />
      </Suspense>
    </ProtectedRoute>
  )
}
