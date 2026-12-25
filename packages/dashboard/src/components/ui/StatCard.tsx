// packages/dashboard/src/components/ui/StatCard.tsx
import type { LucideIcon } from 'lucide-react'
import Link from 'next/link'

import { cn } from '@/lib/cn'

const TONES = {
  critical: 'bg-sev-critical-soft text-sev-critical',
  watch: 'bg-sev-watch-soft text-sev-watch',
  ok: 'bg-sev-ok-soft text-sev-ok',
  brand: 'bg-accent-soft text-brand',
} as const

/** One big summary figure that opens the page behind it. */
export default function StatCard({
  icon: Icon,
  value,
  label,
  hint,
  tone,
  href,
}: {
  icon: LucideIcon
  value: string
  label: string
  hint?: string
  tone: keyof typeof TONES
  href: string
}) {
  return (
    <Link
      href={href}
      className="block rounded-lg border border-line bg-surface p-5 shadow-sm transition-shadow duration-gv ease-gv hover:shadow"
    >
      <span className="flex items-center gap-3">
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded', TONES[tone])}>
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <span className="text-sm font-medium text-content-muted">{label}</span>
      </span>
      <span className="gv-numeric mt-4 block text-[36px] font-bold leading-none text-content">{value}</span>
      {hint && <span className="mt-2 line-clamp-2 text-caption text-content-subtle" title={hint}>{hint}</span>}
    </Link>
  )
}
