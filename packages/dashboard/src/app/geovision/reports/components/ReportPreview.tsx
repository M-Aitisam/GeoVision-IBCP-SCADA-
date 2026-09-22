// packages/dashboard/src/app/geovision/reports/components/ReportPreview.tsx
'use client'

// On-screen preview of a report. Renders the same ReportData the PDF renders,
// with the same vector map, so what you preview is what you download.
import type { FeatureCollection } from 'geojson'
import { useMemo } from 'react'

import { projectFeatures } from '@/lib/geoPath'
import type { ReportData } from '@/lib/reportData'
import { STEP_COLOURS } from '@/lib/severity'

const MAP_W = 520
const MAP_H = 380

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 border-t border-line-subtle pt-4">
      <h3 className="text-label font-semibold uppercase tracking-wider text-content-muted">{title}</h3>
      {children}
    </section>
  )
}

export function BarChartSvg({ bars, width = 520, height = 180 }: { bars: Array<{ label: string; value: number; colour: string }>; width?: number; height?: number }) {
  const max = Math.max(1, ...bars.map((b) => b.value))
  const slot = width / Math.max(1, bars.length)
  const plotH = height - 36
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full max-w-2xl" role="img" aria-label={bars.map((b) => `${b.label} ${b.value}`).join(', ')}>
      {bars.map((b, i) => {
        const h = (b.value / max) * (plotH - 14)
        const x = i * slot + slot * 0.2
        return (
          <g key={b.label}>
            <rect x={x} y={plotH - h} width={slot * 0.6} height={h} fill={b.colour} />
            <text x={x + slot * 0.3} y={plotH - h - 4} textAnchor="middle" fontSize="11" fill="currentColor">
              {b.value}
            </text>
            <text x={x + slot * 0.3} y={height - 12} textAnchor="middle" fontSize="10" fill="currentColor" opacity={0.7}>
              {b.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

export function LineChartSvg({ points, width = 520, height = 180 }: { points: Array<{ date: string; value: number }>; width?: number; height?: number }) {
  const values = points.map((p) => p.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const plotH = height - 30
  const d = points
    .map((p, i) => {
      const x = 36 + (i / Math.max(1, points.length - 1)) * (width - 48)
      const y = 8 + (1 - (p.value - min) / span) * (plotH - 8)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full max-w-2xl" role="img" aria-label={`Line chart, ${points.length} points, ${min.toFixed(3)} to ${max.toFixed(3)}`}>
      <text x={0} y={14} fontSize="10" fill="currentColor" opacity={0.7}>{max.toFixed(3)}</text>
      <text x={0} y={plotH} fontSize="10" fill="currentColor" opacity={0.7}>{min.toFixed(3)}</text>
      <path d={d} fill="none" stroke="#15803d" strokeWidth={2} />
      <text x={36} y={height - 6} fontSize="10" fill="currentColor" opacity={0.7}>{points[0]?.date}</text>
      <text x={width - 12} y={height - 6} fontSize="10" textAnchor="end" fill="currentColor" opacity={0.7}>{points[points.length - 1]?.date}</text>
    </svg>
  )
}

export default function ReportPreview({ report, geometry }: { report: ReportData; geometry: FeatureCollection | undefined }) {
  const include = useMemo(() => new Set(report.map.include), [report.map.include])
  const paths = useMemo(
    () => projectFeatures(geometry, MAP_W, MAP_H, include.size ? (id) => include.has(id) : undefined),
    [geometry, include]
  )
  const s = report.sections

  return (
    <article aria-label="Report preview" className="space-y-4 rounded border border-line bg-surface p-5 text-content">
      <header className="space-y-1">
        <p className="text-micro font-semibold uppercase tracking-[0.2em] text-content-subtle">GeoVision AI</p>
        <h2 className="text-lg font-semibold">{report.title}</h2>
        <p className="text-caption text-content-muted">
          {report.geography} · {report.period}
        </p>
        <p className="text-micro text-content-subtle">Generated {new Date(report.generatedAt).toLocaleString()}</p>
      </header>

      {s.summary && (
        <Section title="Summary">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
            {report.summary.map((item) => (
              <div key={item.label}>
                <dt className="text-micro uppercase tracking-wider text-content-subtle">{item.label}</dt>
                <dd className="gv-numeric text-sm font-semibold">{item.value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {s.map && (
        <Section title="Map">
          {paths.length === 0 ? (
            <p className="text-caption text-content-subtle">No district boundaries available for this area.</p>
          ) : (
            <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="h-auto w-full max-w-xl" role="img" aria-label={`District map, ${paths.length} districts`}>
              {paths.map((p) => (
                <path key={p.regionId} d={p.d} fill={report.map.colours[p.regionId] ?? STEP_COLOURS.unknown} stroke="#64748b" strokeWidth={0.4} />
              ))}
            </svg>
          )}
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-content-muted">
            {report.map.legend.map((l) => (
              <li key={l.label} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: l.colour }} />
                {l.label}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {s.charts && report.chart && (
        <Section title={report.chart.title}>
          {report.chart.kind === 'bar' ? <BarChartSvg bars={report.chart.bars} /> : <LineChartSvg points={report.chart.points} />}
        </Section>
      )}

      {s.scores && (
        <Section title={report.table.title}>
          {report.table.rows.length === 0 ? (
            <p className="text-caption text-content-subtle">No rows.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-caption">
                <thead>
                  <tr className="border-b border-line">
                    {report.table.columns.map((c) => (
                      <th key={c} scope="col" className="px-2 py-1 font-semibold text-content-muted">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.table.rows.slice(0, 50).map((row, i) => (
                    <tr key={i} className="border-b border-line-subtle">
                      {row.map((cell, j) => (
                        <td key={j} className="px-2 py-1">{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {report.table.rows.length > 50 && (
                <p className="mt-1 text-micro text-content-subtle">Preview shows 50 of {report.table.rows.length} rows; the PDF contains all.</p>
              )}
            </div>
          )}
        </Section>
      )}

      {s.alerts && (
        <Section title="Alert history">
          {report.alerts.length === 0 ? (
            <p className="text-caption text-content-subtle">No alerts in this area and period.</p>
          ) : (
            <ul className="space-y-1 text-caption">
              {report.alerts.slice(0, 30).map((a, i) => (
                <li key={i}>
                  <span className="font-medium">{a.date}</span> · {a.severity} · {a.type} · {a.place} · {a.status}
                  {a.reason && <span className="text-content-muted">: {a.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {s.recommendations && (
        <Section title="Recommendations">
          {report.recommendations.items.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {report.recommendations.items.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : (
            <p className="text-caption text-content-subtle">{report.recommendations.note}</p>
          )}
          {report.recommendations.source && (
            <p className="text-micro text-content-subtle">Source: {report.recommendations.source}.</p>
          )}
        </Section>
      )}

      {(
        <footer className="space-y-1 border-t border-line-subtle pt-3 text-micro text-content-subtle">
          {report.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          <p>Satellite-derived analytical indicators. Not official warnings.</p>
        </footer>
      )}
    </article>
  )
}
