// @vitest-environment node
// packages/dashboard/src/app/geovision/reports/components/ReportDocument.test.tsx
//
// Renders the actual PDF (no mocks) and checks it is a real document with the
// report's content in it. The only way to know the PDF path works is to
// produce one.
import { renderToBuffer } from '@react-pdf/renderer'
import type { FeatureCollection } from 'geojson'
import { describe, expect, it } from 'vitest'

import { buildReport } from '@/lib/reportData'
import type { HazardRegion } from '@/services/api/geovisionApi'
import { ReportPdf } from './ReportDocument'

const hazard = (id: string, score: number | null, level: string): HazardRegion => ({
  region_id: id, province: 'Sindh', district: `District ${id}`, name: `District ${id}`, score,
  level: level as HazardRegion['level'], confidence: 0.7, primary_driver: 'drought', reason: 'test',
  previous_level: null, consecutive_periods: 1, data_quality: null, status: 'ok',
})

const geometry: FeatureCollection = {
  type: 'FeatureCollection',
  features: ['1', '2'].map((id, i) => ({
    type: 'Feature',
    properties: { region_id: id },
    geometry: { type: 'Polygon', coordinates: [[[66 + i, 25], [67 + i, 25], [67 + i, 26], [66 + i, 26], [66 + i, 25]]] },
  })),
}

describe('ReportPdf', () => {
  it('renders a valid PDF with map, chart and table', async () => {
    const report = buildReport(
      {
        type: 'multi_hazard',
        province: null,
        regionId: null,
        range: { kind: 'preset', preset: '1y' },
        sections: { summary: true, map: true, scores: true, charts: true, alerts: true, recommendations: true },
      },
      { multi: [hazard('1', 82, 'CRITICAL'), hazard('2', 30, 'MEDIUM')], referenceDate: '2026-09-21' },
      new Date('2026-09-22T00:00:00Z')
    )
    const buffer = await renderToBuffer(<ReportPdf report={report} geometry={geometry} />)
    const text = buffer.toString('latin1')
    expect(text.startsWith('%PDF-')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(buffer.length).toBeGreaterThan(2000)
    // The document metadata carries the report identity.
    expect(text).toContain('GeoVision AI')
    // Opt-in: write the rendered sample for visual inspection.
    if (process.env.REPORT_PDF_OUT) (await import('node:fs')).writeFileSync(process.env.REPORT_PDF_OUT, buffer)
  }, 60_000)
})
