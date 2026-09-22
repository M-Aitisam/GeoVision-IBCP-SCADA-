// packages/dashboard/src/app/geovision/risk-index/components/RiskActions.tsx
'use client'

// Recommended action per risk level, with how many districts each applies to.
//
// The backend assigns the LEVEL; it does not return action text. The text is
// the project's documented response matrix (proposal §9.6), looked up by the
// backend's level, and the source is shown on screen.
import SeverityBadge from '@/components/ui/SeverityBadge'
import type { DistributionBucket } from '@/lib/riskIndex'
import { RISK_ACTION_SOURCE, RISK_ACTIONS, RISK_LEVELS } from '@/lib/severity'

export default function RiskActions({ buckets }: { buckets: DistributionBucket[] }) {
  const count = (level: string) => buckets.find((b) => b.level === level)?.count ?? 0
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-line-subtle">
        {[...RISK_LEVELS].reverse().map((level) => (
          <li key={level} className="flex items-start justify-between gap-3 py-2">
            <div className="space-y-1">
              <SeverityBadge level={level} />
              <p className="text-sm text-content">{RISK_ACTIONS[level]}</p>
            </div>
            <span className="gv-numeric shrink-0 text-sm font-semibold text-content">
              {count(level)}
              <span className="ml-1 text-caption font-normal text-content-subtle">districts</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-micro text-content-subtle">Source: {RISK_ACTION_SOURCE}.</p>
    </div>
  )
}
