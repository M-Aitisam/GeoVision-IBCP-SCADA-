// packages/dashboard/src/lib/reportExport.ts
//
// Exports of field reports: the list as CSV, one report as a PDF. Both hold
// only what the caller's own API requests returned.
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'
import { reportStateLabel } from '@/lib/reportWorkflow'
import officerApi, { CATEGORY_LABEL, type OfficerReport } from '@/services/api/officerApi'

export function reportsCsv(rows: OfficerReport[]): string {
  return toCsv(rows, [
    { header: 'Report ID', value: (r) => r.report_id },
    { header: 'Title', value: (r) => r.title },
    { header: 'Category', value: (r) => CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type },
    { header: 'District', value: (r) => r.district ?? r.region_id },
    { header: 'Severity', value: (r) => r.severity },
    { header: 'Status', value: (r) => reportStateLabel(r.verification_status) },
    { header: 'Submitted by', value: (r) => r.reported_by },
    { header: 'Submitted at', value: (r) => r.reported_at },
    { header: 'Observed at', value: (r) => r.observed_at },
    { header: 'Latitude', value: (r) => r.latitude },
    { header: 'Longitude', value: (r) => r.longitude },
    { header: 'Location', value: (r) => r.location_description },
    { header: 'Observation', value: (r) => r.observation },
    { header: 'Assigned to', value: (r) => r.assigned_to },
    { header: 'Operator note', value: (r) => r.triage_notes },
    { header: 'Administrator note', value: (r) => r.review_notes },
    { header: 'Photos', value: (r) => r.photo_count ?? 0 },
    { header: 'Documents', value: (r) => r.document_count ?? 0 },
  ])
}

export function downloadReportsCsv(rows: OfficerReport[]): void {
  downloadCsv(csvFileName('field-reports'), reportsCsv(rows))
}

/** The photo as a JPEG data URL: the PDF cannot embed WebP, and full-size photos would bloat it. */
async function photoForPdf(objectUrl: string): Promise<string> {
  const img = new Image()
  img.src = objectUrl
  await img.decode()
  const scale = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.naturalWidth * scale)
  canvas.height = Math.round(img.naturalHeight * scale)
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** Builds and downloads the PDF. Resolves to how many photos could not be included. */
export async function downloadReportPdf(report: OfficerReport): Promise<number> {
  const { reportPdfBlob } = await import('@/components/officer/ReportPdf')
  const photos: string[] = []
  let missing = 0
  for (const photo of report.photos ?? []) {
    try {
      const url = await officerApi.photoUrl(photo)
      photos.push(await photoForPdf(url).finally(() => URL.revokeObjectURL(url)))
    } catch {
      missing += 1
    }
  }
  const url = URL.createObjectURL(await reportPdfBlob(report, photos))
  const link = document.createElement('a')
  link.href = url
  link.download = `${report.report_id}.pdf`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return missing
}
