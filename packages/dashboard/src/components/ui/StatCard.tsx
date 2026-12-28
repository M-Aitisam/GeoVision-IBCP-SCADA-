// packages/dashboard/src/components/ui/StatCard.tsx
'use client'

import { m } from 'framer-motion'
import { ArrowDown, ArrowUp, Minus, type LucideIcon } from 'lucide-react'
import Link from 'next/link'
import { Area, AreaChart, ResponsiveContainer, YAxis } from 'recharts'

import CountUp, { motionAllowed } from '@/components/motion/CountUp'
import type { DayValue, Trend } from '@/lib/chartRange'
import { cn } from '@/lib/cn'
import { Skeleton } from './States'

const TONES = {
  critical: { icon: 'text-sev-critical', line: 'hsl(var(--gv-critical))' },
  watch: { icon: 'text-sev-watch', line: 'hsl(var(--gv-watch))' },
  ok: { icon: 'text-sev-ok', line: 'hsl(var(--gv-ok))' },
  brand: { icon: 'text-brand', line: 'hsl(var(--gv-primary))' },
} as const

const TREND_ICON = { up: ArrowUp, down: ArrowDown, flat: Minus }
const TREND_TONE = { good: 'text-sev-ok', bad: 'text-sev-critical', neutral: 'text-content-muted' }
const WORD = { up: 'Up', down: 'Down', flat: '' }

const MotionLink = m.create(Link)

/** The shape of the last weeks, not a chart to read values from; the figures are in the text. */
function Sparkline({ days, colour }: { days: DayValue[]; colour: string }) {
  return (
    <span aria-hidden="true" className="pointer-events-none mt-3 block h-10">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={days} margin={{ top: 2, right: 0, bottom: 1, left: 0 }}>
          <YAxis hide domain={[0, (top: number) => Math.max(top, 1)]} />
          <Area dataKey="value" type="linear" stroke={colour} strokeWidth={1.5} fill={colour} fillOpacity={0.1} dot={false} isAnimationActive={motionAllowed()} animationDuration={300} />
        </AreaChart>
      </ResponsiveContainer>
    </span>
  )
}

export interface StatCardProps {
  icon: LucideIcon
  /** A number counts up as it appears; text (a dash, "12 km²") is shown as it is. */
  value: number | string
  label: string
  hint?: string
  tone: keyof typeof TONES
  /** The page behind the figure. */
  href: string
  /** Left out when nothing stored can show a change. */
  trend?: Trend | null
  series?: DayValue[]
  /** The change is still being counted: keeps its place, so the card does not grow when it arrives. */
  loading?: boolean
}

/** One key figure: label, number, how it is moving, and the page behind it. */
export default function StatCard({ icon: Icon, value, label, hint, tone, href, trend, series, loading }: StatCardProps) {
  const TrendIcon = trend && TREND_ICON[trend.direction]
  return (
    <MotionLink
      href={href}
      whileHover={{ y: -2 }}
      whileTap={{ scale: 0.99 }}
      className="flex min-w-0 flex-col rounded-lg border border-line bg-surface p-5 shadow-sm transition-[box-shadow,border-color] duration-gv ease-gv hover:border-line-strong hover:shadow-md"
    >
      <span className="flex items-start justify-between gap-3">
        <span className="text-caption font-medium uppercase tracking-[0.05em] text-content-muted">{label}</span>
        <Icon className={cn('h-6 w-6 shrink-0', TONES[tone].icon)} aria-hidden="true" />
      </span>
      <span className="gv-numeric mt-2 block text-[36px] font-bold leading-none tracking-tight text-content">
        {typeof value === 'number' ? <CountUp value={value} format={(n) => Math.round(n).toLocaleString('en-US')} /> : value}
      </span>
      {hint && <span className="mt-2 line-clamp-2 text-caption text-content-muted" title={hint}>{hint}</span>}
      {loading && (
        <>
          <Skeleton className="mt-2 h-4 w-28" />
          <span className="mt-auto block"><Skeleton className="mt-3 h-10 w-full" /></span>
        </>
      )}
      {trend && TrendIcon && (
        <span className={cn('mt-2 flex min-h-4 items-center gap-1 text-caption font-medium', TREND_TONE[trend.tone])}>
          <TrendIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {WORD[trend.direction] && <span className="sr-only">{WORD[trend.direction]} </span>}
          {trend.text}
        </span>
      )}
      {series && series.length > 1 && <span className="mt-auto block"><Sparkline days={series} colour={TONES[tone].line} /></span>}
    </MotionLink>
  )
}

/** Same height as a card with a sparkline, so nothing moves when the figures arrive. */
export function StatCardSkeleton() {
  return (
    <div className="flex h-[186px] flex-col rounded-lg border border-line bg-surface p-5 shadow-sm">
      <div className="flex justify-between"><Skeleton className="h-3 w-24" /><Skeleton className="h-6 w-6" /></div>
      <Skeleton className="mt-3 h-8 w-20" />
      <Skeleton className="mt-3 h-3 w-32" />
      <Skeleton className="mt-auto h-10 w-full" />
    </div>
  )
}
