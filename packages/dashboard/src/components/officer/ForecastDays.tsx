// packages/dashboard/src/components/officer/ForecastDays.tsx
//
// The 7 days after the newest satellite data. A day without a stored forecast
// is a dash: the model forecasts one day per run, and nothing is filled in.
import SeverityBadge from '@/components/ui/SeverityBadge'
import { formatDate } from '@/lib/officer'
import type { ForecastDay } from '@/services/api/officerApi'

const DASH = '—'

export default function ForecastDays({ days, current }: {
  days: ForecastDay[]
  /** The measured condition on the newest data date, shown first. */
  current?: { date: string; class_name: string | null; score: number | null } | null
}) {
  const missing = days.filter((d) => !d.class_name).length
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Drought forecast by day</caption>
          <thead className="border-b border-line text-caption text-content-subtle">
            <tr>
              <th scope="col" className="py-2 pr-3 font-medium">Day</th>
              <th scope="col" className="px-3 py-2 font-medium">Class</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Confidence</th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">Drought score</th>
            </tr>
          </thead>
          <tbody>
            {current && (
              <tr className="border-b border-line-subtle bg-surface-sunken/40">
                <th scope="row" className="py-2 pr-3 font-medium">Measured <span className="ml-1 font-normal text-content-subtle">{formatDate(current.date)}</span></th>
                <td className="px-3 py-2">{current.class_name ? <SeverityBadge level={current.class_name} /> : DASH}</td>
                <td className="px-3 py-2 text-right">{DASH}</td>
                <td className="gv-numeric py-2 pl-3 text-right">{current.score == null ? DASH : Math.round(current.score)}</td>
              </tr>
            )}
            {days.map((d) => (
              <tr key={d.day} className="border-b border-line-subtle last:border-0">
                <th scope="row" className="py-2 pr-3 font-medium">Day {d.day} <span className="ml-1 font-normal text-content-subtle">{formatDate(d.date)}</span></th>
                <td className="px-3 py-2">{d.class_name ? <SeverityBadge level={d.class_name} /> : DASH}</td>
                <td className="gv-numeric px-3 py-2 text-right">{d.confidence == null ? DASH : `${Math.round(d.confidence * 100)}%`}</td>
                <td className="gv-numeric py-2 pl-3 text-right">{d.score == null ? DASH : Math.round(d.score)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-caption text-content-subtle">
        Score: 0 driest, 100 healthiest.{missing > 0 && ` ${DASH} means no forecast was made for that day.`}
      </p>
    </div>
  )
}
