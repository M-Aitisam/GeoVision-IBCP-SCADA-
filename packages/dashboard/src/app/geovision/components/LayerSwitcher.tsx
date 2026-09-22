// packages/dashboard/src/app/geovision/components/LayerSwitcher.tsx
'use client'

// Client-side layer switch. Changing layer recolours the already-loaded map;
// it never reloads the page or refetches boundaries.
import { cn } from '@/lib/cn'
import { HAZARD_LAYERS, type HazardLayerKey, type LayerView } from '@/lib/hazardLayers'

export default function LayerSwitcher({
  active,
  onChange,
  views,
}: {
  active: HazardLayerKey
  onChange: (key: HazardLayerKey) => void
  views: Record<HazardLayerKey, LayerView>
}) {
  return (
    <div role="radiogroup" aria-label="Map layer" className="flex flex-wrap gap-1">
      {HAZARD_LAYERS.map(({ key, label }) => {
        const view = views[key]
        const selected = key === active
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(key)}
            title={view.available ? view.source : view.unavailableReason ?? undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-caption font-medium transition-colors duration-gv',
              selected
                ? 'border-content bg-content text-content-inverse'
                : 'border-line bg-surface text-content-muted hover:border-line-strong hover:text-content'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                view.available ? 'bg-sev-ok' : 'bg-sev-unknown'
              )}
            />
            {label}
            <span className="sr-only">
              {view.available ? `, ${view.valueCount} districts with data` : ', no data'}
            </span>
          </button>
        )
      })}
    </div>
  )
}
