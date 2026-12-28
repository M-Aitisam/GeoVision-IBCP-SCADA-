// packages/dashboard/src/components/shell/PageBody.tsx
//
// The content column inside AppShell: one place that owns page width, centring
// and vertical rhythm.
//
// Before this, thirteen pages each repeated their own wrapper, and they had
// drifted into three different content widths (`max-w-content`, `max-w-6xl`,
// `max-w-5xl`) — so moving between Overview, Trends and Flood shifted the left
// edge of the content. Ten of them also re-applied `px-4 py-4` inside the
// `p-4` that AppShell's <main> already provides, doubling the gutter on exactly
// those pages and not on the others.
//
// Width is a deliberate choice rather than one global value: a table of 119
// districts wants the full frame, while a page holding a single panel of prose
// reads badly at 1920px. Naming the two cases keeps that intent legible instead
// of leaving an arbitrary `max-w-5xl` on one page and `max-w-6xl` on another.
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface PageBodyProps {
  children: ReactNode
  /**
   * `wide` (default) fills the shell for data-dense pages — tables, metric
   * grids, charts. `narrow` caps the measure for pages that are mostly a
   * single panel or explanatory text.
   */
  width?: 'wide' | 'narrow'
  /**
   * `stack` (default) applies the standard vertical rhythm between sections.
   * `bare` opts out for a page that lays its own children out with a grid,
   * where `space-y` would fight the grid's own gap.
   */
  layout?: 'stack' | 'bare'
  className?: string
}

export default function PageBody({
  children,
  width = 'wide',
  layout = 'stack',
  className,
}: PageBodyProps) {
  return (
    <div
      className={cn(
        'mx-auto w-full',
        width === 'narrow' ? 'max-w-6xl' : 'max-w-content',
        layout === 'stack' && 'space-y-4',
        className
      )}
    >
      {children}
    </div>
  )
}
