// packages/dashboard/src/components/officer/PhotoAnalysisBadge.tsx
import Badge from '@/components/ui/Badge'
import type { PhotoAnalysis } from '@/services/api/officerApi'

const pct = (share: number) => `${Math.round(share * 100)}%`

/** The photo's colour analysis: a hint from pixel shares, not a verdict. */
export default function PhotoAnalysisBadge({ analysis }: { analysis: PhotoAnalysis }) {
  const title = `Colour estimate: ${pct(analysis.water_share)} water-like, ${pct(analysis.drought_share)} brown or yellow`
  if (analysis.label === 'flood') return <Badge tone="high" title={title}>🌊 Flood detected: {pct(analysis.water_share)} water</Badge>
  if (analysis.label === 'drought') return <Badge tone="watch" title={title}>🌾 Drought stress: {pct(analysis.drought_share)} brown</Badge>
  return <Badge title={title}>No flood or drought colours</Badge>
}
