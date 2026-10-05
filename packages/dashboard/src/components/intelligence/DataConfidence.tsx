// packages/dashboard/src/components/intelligence/DataConfidence.tsx
'use client'

// Phase 16 — how much the figures above can be trusted, and why.
//
// The tier is the weaker of two readings from lib/intelligence: the share of
// supporting inputs that exist, and the engine's own score confidence; both are
// printed next to it. Each input is listed with its real state: present,
// missing (with the reason), or not checkable.
import { CheckCircle2, CircleDashed, XCircle } from 'lucide-react'

import { confidenceTier, lowerTier, type ConfidenceTier, type EvidenceInput } from '@/lib/intelligence'
import { Section } from './Sheet'

const TIER_STYLE: Record<ConfidenceTier, { label: string; className: string }> = {
  HIGH: { label: 'High confidence', className: 'border-sev-ok/40 bg-sev-ok-soft text-sev-ok' },
  MODERATE: { label: 'Moderate confidence', className: 'border-sev-watch/40 bg-sev-watch-soft text-content' },
  LIMITED: { label: 'Limited data', className: 'border-line-strong bg-surface-sunken text-content-muted' },
}

export default function DataConfidence({
  inputs,
  backendConfidence,
  scoreLabel = 'score',
}: {
  inputs: EvidenceInput[]
  backendConfidence?: number | null
  /** Which score the engine confidence belongs to, e.g. "Heat stress score". */
  scoreLabel?: string
}) {
  // The weaker of: how much of the district's evidence exists, and how sure
  // the engine was of its own score. Both reasons are printed.
  const fromInputs = confidenceTier(null, inputs)
  const fromEngine =
    backendConfidence !== null && backendConfidence !== undefined ? confidenceTier(backendConfidence, []) : null
  const tier = fromEngine ? lowerTier(fromInputs.tier, fromEngine.tier) : fromInputs.tier
  const basis = [
    fromInputs.basis,
    fromEngine ? `${scoreLabel} confidence ${Math.round((backendConfidence as number) * 100)}%` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const style = TIER_STYLE[tier]
  return (
    <Section title="Data confidence">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className={`rounded-sm border px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider ${style.className}`}>
          {style.label}
        </span>
        <span className="text-micro text-content-subtle">{basis}</span>
      </div>
      <ul className="space-y-1">
        {inputs.map((input) => {
          const Icon = input.available === true ? CheckCircle2 : input.available === false ? XCircle : CircleDashed
          const tone =
            input.available === true ? 'text-sev-ok' : input.available === false ? 'text-sev-critical' : 'text-content-subtle'
          return (
            <li key={input.label} className="flex items-start gap-2 text-caption">
              <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${tone}`} aria-hidden="true" />
              <span className="min-w-0">
                <span className="text-content">{input.label}</span>
                <span className="sr-only">
                  {input.available === true ? ' available' : input.available === false ? ' unavailable' : ' not checked'}
                </span>
                {input.detail && <span className="block text-micro text-content-subtle">{input.detail}</span>}
              </span>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}
