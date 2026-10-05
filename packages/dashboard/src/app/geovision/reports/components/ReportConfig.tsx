// packages/dashboard/src/app/geovision/reports/components/ReportConfig.tsx
'use client'

// Report builder form: type, geography, period, template and sections.
// Unavailable report types stay visible but disabled, with the reason, so a
// user can see WHY there is no flood report rather than wondering where it went.
import { CalendarClock } from 'lucide-react'

import { Field, Select } from '@/components/ui/Field'
import { cn } from '@/lib/cn'
import {
  REPORT_TYPES,
  SECTION_LABELS,
  type ReportConfig as Config,
  type ReportType,
  type SectionKey,
} from '@/lib/reportData'
import type { HierarchyResponse } from '@/services/api/geovisionApi'
import DateRangeSelector from '../../trends/components/DateRangeSelector'
import ReportTemplates, { type ReportTemplate } from './ReportTemplates'

export default function ReportConfig({
  config,
  onChange,
  template,
  onTemplate,
  regions,
  availability,
}: {
  config: Config
  onChange: (next: Config) => void
  template: ReportTemplate['key']
  onTemplate: (t: ReportTemplate) => void
  regions: HierarchyResponse['regions']
  availability: Record<ReportType, { available: boolean; reason: string | null }>
}) {
  const provinces = Array.from(new Set(regions.map((r) => r.province).filter(Boolean) as string[])).sort()
  const districts = regions
    .filter((r) => !config.province || r.province === config.province)
    .sort((a, b) => (a.district ?? a.name).localeCompare(b.district ?? b.name))

  return (
    <div className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="text-label font-medium text-content-muted">Report type</legend>
        <div className="grid gap-2">
          {REPORT_TYPES.map((t) => {
            const a = availability[t.key]
            const active = config.type === t.key
            return (
              <label
                key={t.key}
                className={cn(
                  'flex cursor-pointer items-start gap-2 rounded border p-2.5',
                  active ? 'border-content bg-surface-sunken' : 'border-line',
                  !a.available && 'cursor-not-allowed opacity-60'
                )}
              >
                <input
                  type="radio"
                  name="report-type"
                  className="mt-1"
                  checked={active}
                  disabled={!a.available && t.key !== 'district'}
                  onChange={() => onChange({ ...config, type: t.key })}
                />
                <span>
                  <span className="block text-label font-semibold text-content">{t.label}</span>
                  <span className="block text-caption text-content-subtle">{a.available ? t.description : a.reason}</span>
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Province">
          {({ id }) => (
            <Select
              id={id}
              value={config.province ?? ''}
              onChange={(e) => onChange({ ...config, province: e.target.value || null, regionId: null })}
            >
              <option value="">All provinces</option>
              {provinces.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="District" hint="The finest unit the data holds.">
          {({ id, describedBy }) => (
            <Select
              id={id}
              aria-describedby={describedBy}
              value={config.regionId ?? ''}
              onChange={(e) => onChange({ ...config, regionId: e.target.value || null })}
            >
              <option value="">{config.province ? `All districts in ${config.province}` : 'All districts'}</option>
              {districts.map((r) => (
                <option key={r.region_id} value={r.region_id}>
                  {r.district ?? r.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <div>
        <p className="mb-1.5 text-label font-medium text-content-muted">Period</p>
        <DateRangeSelector value={config.range} onChange={(range) => onChange({ ...config, range })} />
        <p className="mt-1 text-caption text-content-subtle">
          Scores are the latest available. The period filters alert history and time series.
        </p>
      </div>

      <div>
        <p className="mb-1.5 text-label font-medium text-content-muted">Template</p>
        <ReportTemplates active={template} onPick={onTemplate} />
      </div>

      <fieldset>
        <legend className="mb-1.5 text-label font-medium text-content-muted">Include</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(SECTION_LABELS) as SectionKey[]).map((key) => (
            <label key={key} className="inline-flex items-center gap-1.5 text-sm text-content">
              <input
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={config.sections[key]}
                onChange={(e) => onChange({ ...config, sections: { ...config.sections, [key]: e.target.checked } })}
              />
              {SECTION_LABELS[key]}
            </label>
          ))}
        </div>
      </fieldset>

      <div role="note" className="flex gap-2 rounded border border-line bg-surface-sunken p-2.5 text-caption text-content-muted">
        <CalendarClock aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>
          <strong className="text-content">Scheduled reports are not available.</strong> The backend has no report
          scheduler or delivery endpoint (its GitHub Actions schedules run ingestion and model training only). Reports are
          generated on demand in the browser.
        </p>
      </div>
    </div>
  )
}
