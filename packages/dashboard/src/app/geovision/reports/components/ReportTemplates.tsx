// packages/dashboard/src/app/geovision/reports/components/ReportTemplates.tsx
'use client'

// Templates are section presets over the same report model and renderer.
// There is one PDF document component; a template only decides which
// sections it includes by default, so no rendering code is duplicated.
import { cn } from '@/lib/cn'
import type { SectionKey } from '@/lib/reportData'

export interface ReportTemplate {
  key: 'executive' | 'technical' | 'monthly' | 'district'
  label: string
  description: string
  sections: Record<SectionKey, boolean>
}

const ALL: Record<SectionKey, boolean> = {
  summary: true,
  map: true,
  scores: true,
  charts: true,
  alerts: true,
  recommendations: true,
}

export const REPORT_TEMPLATES: ReportTemplate[] = [
  {
    key: 'executive',
    label: 'Executive report',
    description: 'Summary, map and recommendations',
    sections: { ...ALL, scores: false, charts: false, alerts: false },
  },
  {
    key: 'technical',
    label: 'Technical report',
    description: 'Every section, full tables',
    sections: ALL,
  },
  {
    key: 'monthly',
    label: 'Monthly monitoring',
    description: 'Summary, scores, charts, alerts',
    sections: { ...ALL, map: false, recommendations: false },
  },
  {
    key: 'district',
    label: 'District report',
    description: 'All sections for one district',
    sections: ALL,
  },
]

export default function ReportTemplates({
  active,
  onPick,
}: {
  active: ReportTemplate['key']
  onPick: (template: ReportTemplate) => void
}) {
  return (
    <div role="radiogroup" aria-label="Report template" className="grid gap-2 sm:grid-cols-2">
      {REPORT_TEMPLATES.map((t) => (
        <button
          key={t.key}
          type="button"
          role="radio"
          aria-checked={active === t.key}
          onClick={() => onPick(t)}
          className={cn(
            'rounded border p-2.5 text-left transition-colors duration-gv',
            active === t.key ? 'border-content bg-surface-sunken' : 'border-line hover:border-line-strong'
          )}
        >
          <span className="block text-label font-semibold text-content">{t.label}</span>
          <span className="block text-caption text-content-subtle">{t.description}</span>
        </button>
      ))}
    </div>
  )
}
