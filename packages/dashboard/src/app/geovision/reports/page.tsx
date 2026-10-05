// packages/dashboard/src/app/geovision/reports/page.tsx
'use client'

// F6 — report builder: configure → preview → generate PDF → download.
//
// All figures come from the same API responses the dashboards use, turned into
// one ReportData by lib/reportData and rendered twice (HTML preview and PDF).
// `?region=<id>&type=district` opens a district summary (the map links here).
import type { FeatureCollection } from 'geojson'
import { useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useMemo, useState } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useBuildingDamageSummary, useHazards, useHierarchy, useRegionGeometry } from '@/hooks/useGeovision'
import {
  useAlertList,
  useDistrictObservations,
  useDroughtDetail,
  useDroughtScores,
  useLatestRegions,
  useMetricSeries,
} from '@/hooks/useOperations'
import { DEFAULT_RANGE, rangeParams } from '@/lib/dateRange'
import {
  buildReport,
  REPORT_TYPES,
  reportAvailability,
  type ReportConfig as Config,
  type ReportSources,
  type ReportType,
} from '@/lib/reportData'
import { apiErrorMessage } from '@/utils/axios'
import ReportConfig from './components/ReportConfig'
import ReportExport from './components/ReportExport'
import ReportPreview from './components/ReportPreview'
import { REPORT_TEMPLATES, type ReportTemplate } from './components/ReportTemplates'

function Reports() {
  const params = useSearchParams()
  const [template, setTemplate] = useState<ReportTemplate['key']>('technical')
  // Until the user picks a report type (or a link names one), the page opens
  // on the first type that has data, so the first view is a real report.
  const [typeChosen, setTypeChosen] = useState(false)
  const [draft, setDraft] = useState<Config>({
    type: 'conditions',
    province: null,
    regionId: null,
    range: DEFAULT_RANGE,
    sections: REPORT_TEMPLATES.find((t) => t.key === 'technical')!.sections,
  })

  const hierarchy = useHierarchy()
  const geometry = useRegionGeometry()
  const drought = useDroughtScores()
  const droughtHazard = useHazards('drought')
  const flood = useHazards('flood')
  const heat = useHazards('heat_stress')
  const multi = useHazards('multi_hazard')
  const latest = useLatestRegions()
  // Module 9.5: latest building-level assessment per district.
  const damage = useBuildingDamageSummary()
  // Alert history for the report: every status, the most the API returns.
  const alerts = useAlertList({ status: 'all', limit: 500 })
  const sourcesPending =
    hierarchy.isLoading || drought.isLoading || multi.isLoading || flood.isLoading || heat.isLoading ||
    droughtHazard.isLoading || latest.isLoading || damage.isLoading
  const config = draft
  const districtDetail = useDroughtDetail(config.type === 'district' ? config.regionId : null)
  const districtObs = useDistrictObservations(config.type === 'district' ? config.regionId : null)
  const ndviSeries = useMetricSeries(
    'ndvi',
    config.regionId,
    rangeParams(config.range),
    null,
    config.type === 'district' && Boolean(config.regionId)
  )

  const regions = useMemo(() => hierarchy.data?.regions ?? [], [hierarchy.data])

  useEffect(() => {
    const region = params.get('region')
    const type = params.get('type')
    // ?type= alone (e.g. from the command palette) opens that report type
    // nationally; an unknown type is ignored rather than shown empty.
    if (!region && type && REPORT_TYPES.some((t) => t.key === type)) {
      setDraft((c) => ({ ...c, type: type as ReportType }))
      setTypeChosen(true)
      return
    }
    if (!region || regions.length === 0) return
    const match = regions.find((r) => r.region_id === region)
    if (!match) return
    setDraft((c) => ({
      ...c,
      regionId: match.region_id,
      province: match.province ?? null,
      type: type === 'district' || !type ? 'district' : (type as ReportType),
    }))
    setTypeChosen(true)
    setTemplate('district')
  }, [params, regions])

  const sources: ReportSources = useMemo(
    () => ({
      regions,
      drought: drought.data?.items,
      droughtHazard: droughtHazard.data?.regions,
      flood: flood.data?.regions,
      heat: heat.data?.regions,
      multi: multi.data?.regions,
      latest: latest.data,
      referenceDate:
        (draft.type === 'heat_stress' ? heat.data : draft.type === 'flood' ? flood.data : multi.data)?.reference_date ?? null,
      alerts: alerts.data?.alerts,
      damage: damage.data,
      district: {
        detail: districtDetail.data,
        observations: districtObs.data,
        ndviSeries: ndviSeries.data?.series,
      },
    }),
    [regions, drought.data, droughtHazard.data, flood.data, heat.data, multi.data, latest.data, draft.type, alerts.data, damage.data, districtDetail.data, districtObs.data, ndviSeries.data]
  )

  const availability = useMemo(
    () =>
      Object.fromEntries(
        REPORT_TYPES.map((t) => [t.key, reportAvailability(t.key, config, sources)])
      ) as Record<ReportType, { available: boolean; reason: string | null }>,
    [config, sources]
  )

  // Auto-pick: the most specific report that has data, in this order.
  useEffect(() => {
    if (typeChosen || sourcesPending) return
    const order: ReportType[] = ['drought', 'multi_hazard', 'conditions', 'heat_stress', 'flood', 'building_damage']
    const first = order.find((t) => availability[t].available)
    if (first && first !== draft.type) setDraft((c) => ({ ...c, type: first }))
  }, [typeChosen, sourcesPending, availability, draft.type])

  const coreLoading =
    sourcesPending ||
    (config.type === 'district' && Boolean(config.regionId) && (districtDetail.isLoading || districtObs.isLoading))
  // Only the sources the chosen report reads can block it. A failed flood
  // request must not stop a conditions report.
  const needed: Record<ReportType, Array<{ isError: boolean; error: unknown; refetch: () => unknown }>> = {
    conditions: [hierarchy, latest],
    drought: [hierarchy, drought],
    flood: [hierarchy, flood],
    heat_stress: [hierarchy, heat],
    multi_hazard: [hierarchy, multi, droughtHazard, flood],
    building_damage: [hierarchy, damage],
    district: [hierarchy, drought, multi, flood, heat, droughtHazard],
  }
  const coreError = needed[config.type].find((q) => q.isError)
  const current = availability[config.type]

  const report = useMemo(
    () => (current.available && !coreLoading ? buildReport(config, sources) : null),
    [current.available, coreLoading, config, sources]
  )

  function pickTemplate(t: ReportTemplate) {
    setTemplate(t.key)
    if (t.key === 'district') setTypeChosen(true)
    setDraft((c) => ({ ...c, sections: t.sections, type: t.key === 'district' ? 'district' : c.type }))
  }

  return (
    <AppShell title="Reports">
      <PageBody layout="bare" className="grid gap-4 lg:grid-cols-[24rem_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel flush>
            <PanelHeader title="Configure report" />
            <PanelBody>
              <ReportConfig
                config={config}
                onChange={(next) => {
                  if (next.type !== config.type) setTypeChosen(true)
                  setDraft(next)
                }}
                template={template}
                onTemplate={pickTemplate}
                regions={regions}
                availability={availability}
              />
            </PanelBody>
          </Panel>
          <Panel>
            <ReportExport
              report={report}
              geometry={geometry.data as unknown as FeatureCollection | undefined}
              disabled={!report}
              disabledReason={coreLoading ? 'Loading report data…' : current.reason}
            />
            {alerts.isError && (
              <p role="alert" className="mt-2 text-caption text-sev-critical">
                Alert history could not be loaded ({apiErrorMessage(alerts.error)}); the report will list none.
              </p>
            )}
          </Panel>
        </div>

        <div>
          {coreError ? (
            <Panel flush>
              <ErrorState title="Unable to load report data." message={apiErrorMessage(coreError.error)} onRetry={() => coreError.refetch()} />
            </Panel>
          ) : coreLoading ? (
            <Panel flush>
              <PanelLoading rows={10} />
            </Panel>
          ) : !report ? (
            <Panel flush>
              <EmptyState title="Nothing to preview yet." description={current.reason ?? undefined} />
            </Panel>
          ) : (
            <ReportPreview report={report} geometry={geometry.data as unknown as FeatureCollection | undefined} />
          )}
        </div>
      </PageBody>
    </AppShell>
  )
}

export default function ReportsPage() {
  return (
    <ProtectedRoute>
      <Suspense fallback={null}>
        <Reports />
      </Suspense>
    </ProtectedRoute>
  )
}
