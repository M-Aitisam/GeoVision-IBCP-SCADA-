// packages/dashboard/src/app/geovision/risk-index/components/RiskDrivers.tsx
'use client'

// What is driving a single hazard across the country: the backend's
// `primary_driver` per scored district, counted. Single hazards have no
// response matrix in the proposal (§9.6 covers the fused risk levels only), so
// this panel explains the scores instead of inventing actions for them.
export default function RiskDrivers({
  drivers,
  scored,
}: {
  drivers: Array<{ driver: string; count: number }>
  scored: number
}) {
  if (drivers.length === 0) {
    return <p className="text-caption text-content-subtle">No scored district names a primary driver in this cycle.</p>
  }
  return (
    <ul className="space-y-2.5">
      {drivers.map((d) => {
        const pct = scored ? (d.count / scored) * 100 : 0
        return (
          <li key={d.driver} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-label">
              <span className="text-content">{d.driver}</span>
              <span className="gv-numeric shrink-0 text-content-muted">
                {d.count} <span className="text-caption text-content-subtle">({pct.toFixed(0)}%)</span>
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
              <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}
