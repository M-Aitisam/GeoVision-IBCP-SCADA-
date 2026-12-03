// packages/dashboard/src/components/officer/parts.tsx
'use client'

// Building blocks shared by the field officer pages. Every figure carries the
// date it is from, and anything older than its product's normal cadence says
// "outdated" next to it; a missing figure says "not assessed", never "normal".
import Link from 'next/link'
import { Clock, MapPinOff } from 'lucide-react'
import type { ReactNode } from 'react'
import Badge from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/States'
import { cn } from '@/lib/cn'
import {
  DATASET_LABEL,
  MAX_AGE_DAYS,
  formatDate,
  freshness,
  levelLabel,
  levelTone,
} from '@/lib/officer'
import { STATUS_LABEL, type DatasetLatest, type HazardLevel } from '@/services/api/officerApi'

export function AsOf({ date, maxDays, prefix = 'as of' }: { date: string | null | undefined; maxDays: number; prefix?: string }) {
  const f = freshness(date, maxDays)
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-caption',
        f.stale ? 'text-sev-watch' : 'text-content-subtle'
      )}
      title={f.stale && f.ageDays !== null ? `Older than the ${maxDays}-day limit for this figure` : undefined}
    >
      <Clock className="h-3 w-3" aria-hidden="true" />
      {date ? `${prefix} ${formatDate(date)} · ${f.label}` : 'no data'}
    </span>
  )
}

export function HazardTile({
  title,
  icon,
  hazard,
  referenceDate,
  note,
}: {
  title: string
  icon: ReactNode
  hazard: HazardLevel | undefined
  referenceDate: string | null
  note?: string
}) {
  const level = hazard?.level ?? null
  return (
    <div className="gv-lift flex flex-col rounded border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-label font-medium text-content-muted">
          {icon}
          {title}
        </span>
        <Badge tone={levelTone(level)}>{levelLabel(level)}</Badge>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className={cn('gv-numeric text-metric font-semibold', hazard?.score == null && 'text-content-subtle')}>
          {hazard?.score == null ? '—' : Math.round(hazard.score)}
        </span>
        {hazard?.score != null && <span className="text-caption text-content-subtle">/ 100</span>}
      </div>
      {hazard?.reason && <p className="mt-1 line-clamp-2 text-caption text-content-muted">{hazard.reason}</p>}
      {note && <p className="mt-1 text-caption text-content-subtle">{note}</p>}
      <div className="mt-auto pt-3">
        <AsOf date={hazard ? referenceDate : null} maxDays={MAX_AGE_DAYS.hazards} prefix="cycle" />
      </div>
    </div>
  )
}

export function DatasetList({ datasets }: { datasets: DatasetLatest[] }) {
  if (!datasets.length) {
    return <p className="text-caption text-content-subtle">No satellite observations are stored for this district.</p>
  }
  return (
    <ul className="divide-y divide-line-subtle">
      {datasets.map((d) => (
        <li key={d.dataset} className="flex items-center justify-between gap-3 py-2">
          <span className="text-label text-content">{DATASET_LABEL[d.dataset] ?? d.dataset}</span>
          <AsOf date={d.latest_observation} maxDays={MAX_AGE_DAYS[d.dataset] ?? 30} prefix="latest" />
        </li>
      ))}
    </ul>
  )
}

export function ReportStatus({ status }: { status: string }) {
  const tone =
    status === 'CONFIRMED' ? 'ok' : status === 'REJECTED' ? 'critical' : status === 'NEEDS_INVESTIGATION' ? 'watch' : 'neutral'
  return <Badge tone={tone}>{STATUS_LABEL[status] ?? status}</Badge>
}

export function NotAssigned() {
  return (
    <EmptyState
      icon={<MapPinOff className="h-5 w-5" />}
      title="No district is assigned to your account"
      description="An administrator assigns districts from the Users page. Until then there is no district data to show; reports cannot be filed either."
    />
  )
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-label font-semibold uppercase tracking-wider text-content-muted">{children}</h2>
      {action}
    </div>
  )
}

export function QuickLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-caption font-medium text-brand hover:underline">
      {children}
    </Link>
  )
}
