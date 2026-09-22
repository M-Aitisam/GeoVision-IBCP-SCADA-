// packages/dashboard/src/components/ui/SeverityBadge.tsx
//
// Severity rendered from the shared scale in lib/severity. The colour sits on a
// dot and a border; the text stays in the body colour so it is legible in both
// themes (yellow text on a light surface is not). The label is always spelled
// out, so colour is never the only channel.
import { cn } from '@/lib/cn'
import { severityColour, severityLabel } from '@/lib/severity'

export default function SeverityBadge({
  level,
  label,
  className,
}: {
  /** Any backend severity/level/tier string. Unknown values render grey. */
  level: string | null | undefined
  /** Override the displayed text; the colour still comes from `level`. */
  label?: string
  className?: string
}) {
  const colour = severityColour(level)
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider text-content',
        className
      )}
      style={{ borderColor: `${colour}66`, backgroundColor: `${colour}1a` }}
    >
      <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: colour }}
      />
      {label ?? severityLabel(level)}
    </span>
  )
}

/** A row of swatches for map/chart legends, from the same scale. */
export function SeverityLegend({
  items,
  title,
  className,
}: {
  items: Array<{ label: string; colour: string }>
  title?: string
  className?: string
}) {
  return (
    <div className={cn('text-caption text-content-muted', className)}>
      {title && (
        <div className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">
          {title}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {items.map((item) => (
          <li key={item.label} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-3 w-3 rounded-sm border border-line"
              style={{ backgroundColor: item.colour }}
            />
            {item.label}
          </li>
        ))}
      </ul>
    </div>
  )
}
