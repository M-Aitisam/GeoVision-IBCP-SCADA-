'use client'

import Link from 'next/link'

import SeverityBadge from '@/components/ui/SeverityBadge'
import type { MapPoint } from '@/lib/mapPoints'

const SHOWN = 6

/** What a marker stands for, each entry leading to its own page. */
export default function PointPopup({ points }: { points: MapPoint[] }) {
  return (
    <div className="w-56 text-content">
      <ul className="divide-y divide-line-subtle">
        {points.slice(0, SHOWN).map((p) => (
          <li key={p.id} className="py-2 first:pt-0 last:pb-0">
            <span className="flex items-center justify-between gap-2">
              <span className="text-caption text-content-muted">{p.kind === 'alert' ? 'Alert' : 'Field report'}</span>
              {p.severity && <SeverityBadge level={p.severity} />}
            </span>
            {/* Leaflet colours links inside a popup blue; ! keeps the app's. */}
            <Link href={p.href} className="mt-1 block text-sm font-semibold !text-brand hover:underline">{p.label}</Link>
            <span className="block text-caption text-content-muted">{p.detail}</span>
          </li>
        ))}
      </ul>
      {points.length > SHOWN && <p className="mt-2 text-caption text-content-muted">and {points.length - SHOWN} more here</p>}
    </div>
  )
}
