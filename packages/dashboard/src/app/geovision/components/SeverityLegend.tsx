// packages/dashboard/src/app/geovision/components/SeverityLegend.tsx
'use client'

// Legend for the active layer. Colours come from the layer view, which reads
// the shared scale in lib/severity, so the legend cannot drift from the map.
import { SeverityLegend as Swatches } from '@/components/ui/SeverityBadge'
import type { LayerView } from '@/lib/hazardLayers'

export default function SeverityLegend({ view }: { view: LayerView }) {
  return (
    <div className="space-y-1.5 rounded border border-line bg-surface/95 p-2.5 shadow-sm backdrop-blur">
      <Swatches title={view.legend.title} items={view.legend.items} />
      <p className="text-micro text-content-subtle">
        {view.available
          ? `${view.valueCount} district${view.valueCount === 1 ? '' : 's'} with data · ${view.source}`
          : view.source}
      </p>
    </div>
  )
}
