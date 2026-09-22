// packages/dashboard/src/app/geovision/reports/components/ReportDocument.tsx
'use client'

// The PDF. Imported ONLY via dynamic import from ReportExport, so
// @react-pdf/renderer (large) never loads until someone generates a report.
//
// It renders the same ReportData as the preview; nothing is recomputed here.
// The map is the same projected vector paths; charts are drawn with react-pdf
// SVG primitives, so the PDF stays sharp at any zoom and needs no screenshot.
import { Document, G, Page, Path, Rect, StyleSheet, Svg, Text, View, pdf } from '@react-pdf/renderer'
import type { FeatureCollection } from 'geojson'

import { projectFeatures } from '@/lib/geoPath'
import type { ReportData } from '@/lib/reportData'
import { STEP_COLOURS } from '@/lib/severity'

const MAP_W = 480
const MAP_H = 330

const styles = StyleSheet.create({
  page: { padding: 36, fontSize: 9, fontFamily: 'Helvetica', color: '#0f172a' },
  brand: { fontSize: 8, letterSpacing: 2, color: '#64748b', marginBottom: 4 },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', marginBottom: 4 },
  meta: { fontSize: 9, color: '#475569', marginBottom: 2 },
  section: { marginTop: 14 },
  h2: { fontSize: 10, fontFamily: 'Helvetica-Bold', color: '#334155', marginBottom: 6, textTransform: 'uppercase' },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  summaryItem: { width: '33%', marginBottom: 6 },
  summaryLabel: { fontSize: 7, color: '#64748b', textTransform: 'uppercase' },
  summaryValue: { fontSize: 10, fontFamily: 'Helvetica-Bold' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', marginRight: 10, marginBottom: 2 },
  swatch: { width: 8, height: 8, marginRight: 3 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#e2e8f0' },
  headRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#94a3b8' },
  cell: { flex: 1, paddingVertical: 2, paddingRight: 4, fontSize: 8 },
  headCell: { flex: 1, paddingVertical: 2, paddingRight: 4, fontSize: 8, fontFamily: 'Helvetica-Bold' },
  small: { fontSize: 8, color: '#475569' },
  footer: { position: 'absolute', bottom: 20, left: 36, right: 36, fontSize: 7, color: '#94a3b8', flexDirection: 'row', justifyContent: 'space-between' },
})

function Bars({ bars }: { bars: Array<{ label: string; value: number; colour: string }> }) {
  const width = 480
  const height = 150
  const max = Math.max(1, ...bars.map((b) => b.value))
  const slot = width / Math.max(1, bars.length)
  const plotH = height - 30
  return (
    <View>
      <Svg width={width} height={height}>
        {bars.map((b, i) => {
          const h = (b.value / max) * (plotH - 14)
          return <Rect key={b.label} x={i * slot + slot * 0.2} y={plotH - h} width={slot * 0.6} height={h} fill={b.colour} />
        })}
      </Svg>
      <View style={{ flexDirection: 'row', marginTop: -26 }}>
        {bars.map((b) => (
          <View key={b.label} style={{ width: slot, alignItems: 'center' }}>
            <Text style={{ fontSize: 8, fontFamily: 'Helvetica-Bold' }}>{b.value}</Text>
            <Text style={{ fontSize: 7, color: '#64748b' }}>{b.label}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

function Line({ points }: { points: Array<{ date: string; value: number }> }) {
  const width = 480
  const height = 140
  const values = points.map((p) => p.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const d = points
    .map((p, i) => {
      const x = (i / Math.max(1, points.length - 1)) * width
      const y = 6 + (1 - (p.value - min) / span) * (height - 12)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <View>
      <Svg width={width} height={height}>
        <Rect x={0} y={0} width={width} height={height} fill="#f8fafc" />
        <Path d={d} stroke="#15803d" strokeWidth={1.5} fill="none" />
      </Svg>
      <Text style={styles.small}>
        {points[0]?.date} to {points[points.length - 1]?.date} · range {min.toFixed(3)} to {max.toFixed(3)}
      </Text>
    </View>
  )
}

function TableRow({ cells }: { cells: string[] }) {
  return (
    <View style={styles.row} wrap={false}>
      {cells.map((cell, j) => (
        <Text key={j} style={styles.cell}>{cell}</Text>
      ))}
    </View>
  )
}

export function ReportPdf({ report, geometry }: { report: ReportData; geometry: FeatureCollection | undefined }) {
  const include = new Set(report.map.include)
  const paths = projectFeatures(geometry, MAP_W, MAP_H, include.size ? (id) => include.has(id) : undefined)
  const s = report.sections
  const generated = new Date(report.generatedAt).toLocaleString()

  return (
    <Document title={`${report.title}: ${report.geography}`} author="GeoVision AI" creator="GeoVision AI">
      <Page size="A4" style={styles.page}>
        <Text style={styles.brand}>GEOVISION AI</Text>
        <Text style={styles.title}>{report.title}</Text>
        <Text style={styles.meta}>Area: {report.geography}</Text>
        <Text style={styles.meta}>Period: {report.period}</Text>
        <Text style={styles.meta}>Generated: {generated}</Text>

        {s.summary && (
          <View style={styles.section}>
            <Text style={styles.h2}>Summary</Text>
            <View style={styles.summaryGrid}>
              {report.summary.map((item) => (
                <View key={item.label} style={styles.summaryItem}>
                  <Text style={styles.summaryLabel}>{item.label}</Text>
                  <Text style={styles.summaryValue}>{item.value}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {s.map && paths.length > 0 && (
          <View style={styles.section} wrap={false}>
            <Text style={styles.h2}>Map</Text>
            <Svg width={MAP_W} height={MAP_H}>
              <G>
                {paths.map((p) => (
                  <Path key={p.regionId} d={p.d} fill={report.map.colours[p.regionId] ?? STEP_COLOURS.unknown} stroke="#64748b" strokeWidth={0.4} />
                ))}
              </G>
            </Svg>
            <View style={styles.legend}>
              {report.map.legend.map((l) => (
                <View key={l.label} style={styles.legendItem}>
                  <View style={[styles.swatch, { backgroundColor: l.colour }]} />
                  <Text style={styles.small}>{l.label}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {s.charts && report.chart && (
          <View style={styles.section} wrap={false}>
            <Text style={styles.h2}>{report.chart.title}</Text>
            {report.chart.kind === 'bar' ? <Bars bars={report.chart.bars} /> : <Line points={report.chart.points} />}
          </View>
        )}

        {s.scores && (
          <View style={styles.section}>
            {report.table.rows.length === 0 ? (
              <>
                <Text style={styles.h2}>{report.table.title}</Text>
                <Text style={styles.small}>No rows.</Text>
              </>
            ) : (
              <>
                {/* Title, header and the first row are one unbreakable block,
                    so a page can never end on an orphaned table header. */}
                <View wrap={false}>
                  <Text style={styles.h2}>{report.table.title}</Text>
                  <View style={styles.headRow}>
                    {report.table.columns.map((c) => (
                      <Text key={c} style={styles.headCell}>{c}</Text>
                    ))}
                  </View>
                  <TableRow cells={report.table.rows[0]} />
                </View>
                {report.table.rows.slice(1).map((row, i) => (
                  <TableRow key={i} cells={row} />
                ))}
              </>
            )}
          </View>
        )}

        {s.alerts && (
          <View style={styles.section}>
            <Text style={styles.h2}>Alert history</Text>
            {report.alerts.length === 0 ? (
              <Text style={styles.small}>No alerts in this area and period.</Text>
            ) : (
              report.alerts.map((a, i) => (
                <Text key={i} style={[styles.small, { marginBottom: 2 }]}>
                  {a.date} · {a.severity} · {a.type} · {a.place} · {a.status}
                  {a.reason ? `: ${a.reason}` : ''}
                </Text>
              ))
            )}
          </View>
        )}

        {s.recommendations && (
          <View style={styles.section}>
            <Text style={styles.h2}>Recommendations</Text>
            {report.recommendations.items.length > 0 ? (
              report.recommendations.items.map((r) => (
                <Text key={r} style={{ marginBottom: 2 }}>• {r}</Text>
              ))
            ) : (
              <Text style={styles.small}>{report.recommendations.note}</Text>
            )}
            {report.recommendations.source && <Text style={styles.small}>Source: {report.recommendations.source}.</Text>}
          </View>
        )}

        <View style={styles.section}>
          {report.notes.map((n) => (
            <Text key={n} style={styles.small}>{n}</Text>
          ))}
          <Text style={styles.small}>Satellite-derived analytical indicators. Not official warnings.</Text>
        </View>

        <View style={styles.footer} fixed>
          <Text>GeoVision AI · {report.title} · {report.geography}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  )
}

/** Render the report to a PDF Blob. */
export async function renderReportPdf(report: ReportData, geometry: FeatureCollection | undefined): Promise<Blob> {
  return pdf(<ReportPdf report={report} geometry={geometry} />).toBlob()
}
