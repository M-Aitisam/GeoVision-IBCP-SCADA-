// packages/dashboard/src/components/flood/LandFloodSection.tsx
'use client'

// Land-level flood nowcast on the risk index's Flood tab (super admin and
// operator). Follows the district selected on the district map; otherwise
// opens on the highest-risk district the caller may see (the backend scopes
// the list, so an operator only ever gets their own district).
import { useEffect, useMemo, useState } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useFloodDistricts } from '@/hooks/useLandFlood'
import { landLevelLabel, pct } from '@/lib/landDrought'
import { apiErrorMessage } from '@/utils/axios'
import LandFloodPanel from './LandFloodPanel'

export default function LandFloodSection({ selectedId }: { selectedId: string | null }) {
  const list = useFloodDistricts('features')
  const items = useMemo(() => list.data?.items ?? [], [list.data])
  const [regionId, setRegionId] = useState<string | null>(null)

  useEffect(() => {
    if (selectedId && items.some((i) => i.region_id === selectedId)) setRegionId(selectedId)
  }, [selectedId, items])

  const current = regionId ?? items[0]?.region_id ?? null
  const row = items.find((i) => i.region_id === current)

  if (list.isLoading) return <Panel flush><PanelLoading rows={4} /></Panel>
  if (list.isError) {
    return (
      <Panel flush>
        <ErrorState title="Unable to load land flood results." message={apiErrorMessage(list.error)}
          onRetry={() => list.refetch()} />
      </Panel>
    )
  }

  return (
    <section aria-label="Land-level flood nowcast" className="space-y-3">
      <Panel flush>
        <PanelHeader
          title="Land-level flood risk, next 8 days (1 km squares)"
          subtitle={list.data?.issued_on
            ? `Issued ${list.data.issued_on}: ${items.filter((i) => i.risk_level !== 'normal').length} of ${items.length} districts above normal`
            : 'Not published yet'}
          actions={items.length > 1 ? (
            <label className="flex items-center gap-2 text-caption">
              <span className="text-content-subtle">District</span>
              <select
                className="rounded border border-line bg-surface px-2 py-1 text-sm"
                value={current ?? ''}
                onChange={(e) => setRegionId(e.target.value)}
              >
                {items.map((i) => (
                  <option key={i.region_id} value={i.region_id}>
                    {(i.district ?? i.region_id).replace(/ District$/, '')} — {landLevelLabel(i.risk_level)} max {pct(i.p_max)}
                  </option>
                ))}
              </select>
            </label>
          ) : undefined}
        />
        <PanelBody>
          <p className="text-caption text-content-muted">
            Chance that each farmland square is under water in the next 8 days, from the GFS rain forecast, recent
            rain, mountain river inflow, the last radar pass and the land. Separate from the district scores above.
            Model: {list.data?.model_version}.
          </p>
        </PanelBody>
      </Panel>
      <LandFloodPanel regionId={current} base="features" districtName={row?.district ?? null} />
    </section>
  )
}
