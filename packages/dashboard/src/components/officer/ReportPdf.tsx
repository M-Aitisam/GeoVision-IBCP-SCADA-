// packages/dashboard/src/components/officer/ReportPdf.tsx
'use client'

// One field report as a PDF. Imported only through downloadReportPdf (lib/
// reportExport), so @react-pdf/renderer loads when someone exports, not before.
import { Document, Image, Page, StyleSheet, Text, View, pdf } from '@react-pdf/renderer'

import { reportSteps } from '@/components/officer/ReportTimeline'
import { formatDate } from '@/lib/officer'
import { reportStateLabel } from '@/lib/reportWorkflow'
import { CATEGORY_LABEL, type OfficerReport } from '@/services/api/officerApi'

const styles = StyleSheet.create({
  page: { padding: 36, paddingBottom: 48, fontSize: 10, fontFamily: 'Helvetica', color: '#0f172a' },
  brand: { fontSize: 8, letterSpacing: 2, color: '#64748b', marginBottom: 4 },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', marginBottom: 2 },
  muted: { fontSize: 9, color: '#475569' },
  h2: { fontSize: 10, fontFamily: 'Helvetica-Bold', marginTop: 14, marginBottom: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 },
  fact: { width: '50%', marginBottom: 6 },
  text: { lineHeight: 1.4 },
  photo: { width: 250, height: 180, objectFit: 'contain', marginRight: 8, marginBottom: 8 },
  footer: { position: 'absolute', bottom: 20, left: 36, right: 36, fontSize: 7, color: '#64748b' },
})

export function ReportPdf({ report: r, photos }: { report: OfficerReport; photos: string[] }) {
  const time = (d: string | null | undefined) => formatDate(d, true)
  const facts: [string, string][] = [
    ['Status', reportStateLabel(r.verification_status)],
    ['Severity', r.severity ? r.severity.charAt(0).toUpperCase() + r.severity.slice(1) : '—'],
    ['Category', CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? '—'],
    ['District', r.district ?? r.region_id],
    ['Submitted by', r.reported_by],
    ['Submitted', time(r.reported_at)],
    ['Observed', time(r.observed_at)],
    ['Location', r.location_description || '—'],
    ['Coordinates', r.latitude != null && r.longitude != null ? `${r.latitude.toFixed(5)}, ${r.longitude.toFixed(5)}` : '—'],
    ['Assigned to', r.assigned_to ?? '—'],
  ]
  const notes: [string, string | null | undefined][] = [
    [`Operator ${r.triaged_by ?? ''}`, r.triage_notes],
    [`Administrator ${r.reviewed_by ?? ''}`, r.review_notes],
  ]
  return (
    <Document title={`${r.report_id}: ${r.title ?? 'Field report'}`} author="GeoVision AI">
      <Page size="A4" style={styles.page}>
        <Text style={styles.brand}>GEOVISION AI FIELD REPORT</Text>
        <Text style={styles.title}>{r.title || 'Field report'}</Text>
        <Text style={styles.muted}>{r.report_id}</Text>
        <View style={styles.grid}>
          {facts.map(([label, value]) => (
            <View key={label} style={styles.fact}>
              <Text style={styles.muted}>{label}</Text>
              <Text>{value}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.h2}>Observation</Text>
        <Text style={styles.text}>{r.observation}</Text>
        {r.notes ? <Text style={[styles.text, { marginTop: 6 }]}>{r.notes}</Text> : null}
        <Text style={styles.h2}>Progress</Text>
        {reportSteps(r, (d) => time(d)).filter((s) => s.state !== 'upcoming').map((s) => (
          <Text key={s.label} style={styles.text}>{s.label}{s.detail ? `: ${s.detail}` : ''}</Text>
        ))}
        {notes.filter(([, text]) => text).map(([who, text]) => (
          <Text key={who} style={styles.text}>{who}: {text}</Text>
        ))}
        {photos.length > 0 && (
          <>
            <Text style={styles.h2}>Photos</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {/* react-pdf's Image is not an <img> and takes no alt text. */}
              {/* eslint-disable-next-line jsx-a11y/alt-text */}
              {photos.map((src, i) => <Image key={i} src={src} style={styles.photo} />)}
            </View>
          </>
        )}
        {(r.documents?.length ?? 0) > 0 && (
          <>
            <Text style={styles.h2}>Attached documents</Text>
            {r.documents!.map((d) => <Text key={d.id}>{d.filename}</Text>)}
          </>
        )}
        <Text style={styles.footer} fixed>Exported {time(new Date().toISOString())}</Text>
      </Page>
    </Document>
  )
}

export function reportPdfBlob(report: OfficerReport, photos: string[]): Promise<Blob> {
  return pdf(<ReportPdf report={report} photos={photos} />).toBlob()
}
