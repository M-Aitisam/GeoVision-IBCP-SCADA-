// packages/dashboard/src/components/drought/LandDroughtSection.tsx
'use client'

// Land-level drought on the risk index's Drought tab (super admin and
// operator). Follows the district selected on the district map; otherwise
// opens on the highest-risk district the caller may see (the backend scopes
// the list, so an operator only ever gets their own district).
import { useEffect, useMemo, useState } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useWheatDistricts } from '@/hooks/useLandDrought'
import { landLevelLabel, pct } from '@/lib/landDrought'
import { apiErrorMessage } from '@/utils/axios'
import LandDroughtPanel from './LandDroughtPanel'

export default function LandDroughtSection({ selectedId }: { selectedId: string | null }) {
  const list = useWheatDistricts('features')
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
        <ErrorState title="Unable to load land drought results." message={apiErrorMessage(list.error)}
          onRetry={() => list.refetch()} />
      </Panel>
    )
  }

  return (
    <section aria-label="Land-level wheat drought" className="space-y-3">
      <Panel flush>
        <PanelHeader
          title="Land-level wheat drought (1 km squares)"
          subtitle={list.data?.harvest_year
            ? `Harvest ${list.data.harvest_year}: ${items.filter((i) => i.risk_level !== 'normal').length} of ${items.length} districts above normal`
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
                    {(i.district ?? i.region_id).replace(/ District$/, '')} — {landLevelLabel(i.risk_level)} {pct(i.p_drought)}
                  </option>
                ))}
              </select>
            </label>
          ) : undefined}
        />
        <PanelBody>
          <p className="text-caption text-content-muted">
            Wheat (Rabi) drought warning issued at the end of February from each square&apos;s own rain, soil,
            crop greenness, water stress and irrigation, plus mountain runoff for canal supply. Separate from the
            district scores above. Model: {list.data?.model_version}.
          </p>
        </PanelBody>
      </Panel>
      <LandDroughtPanel regionId={current} base="features" districtName={row?.district ?? null} />
    </section>
  )
}
