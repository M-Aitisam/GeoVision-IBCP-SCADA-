// packages/dashboard/src/components/officer/documents.tsx
'use client'

// Documents on a field report: the picker on the form, and the list that opens
// or downloads them. The server decides access; a file is fetched from its
// short-lived Storage link, or through the API when that link has expired.
import { Download, Eye, FileText, X } from 'lucide-react'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { formatDate } from '@/lib/officer'
import officerApi, { type ReportDocument } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

export const DOCUMENT_ACCEPT = '.pdf,.doc,.docx,image/jpeg,image/png,image/webp'
const DOCUMENT_NAME = /\.(pdf|docx?|jpe?g|png|webp)$/i
/** What a browser can show in a tab; Word files are only downloaded. */
const viewable = (type: string) => type === 'application/pdf' || type.startsWith('image/')

export function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The first problem with these files, or null. The server checks the contents again. */
export function documentProblem(files: File[], limits: { maxBytes: number; maxCount: number }): string | null {
  if (files.length > limits.maxCount) return `Attach at most ${limits.maxCount} documents.`
  const wrong = files.find((f) => !DOCUMENT_NAME.test(f.name))
  if (wrong) return `${wrong.name} is not a PDF, Word file or image.`
  const big = files.find((f) => f.size > limits.maxBytes)
  return big ? `${big.name} is larger than ${Math.round(limits.maxBytes / 1024 / 1024)} MB.` : null
}

export function DocumentPicker({ files, onChange, maxCount, error }: {
  files: File[]
  onChange: (files: File[]) => void
  maxCount: number
  error?: string
}) {
  return (
    <div className="space-y-2">
      <label className="inline-flex cursor-pointer items-center gap-2 rounded border border-line bg-surface-raised px-3 py-2 text-label font-medium focus-within:ring-2 focus-within:ring-brand hover:bg-surface-sunken">
        <FileText className="h-4 w-4" aria-hidden="true" />
        Attach documents
        <input
          type="file"
          accept={DOCUMENT_ACCEPT}
          multiple
          className="sr-only"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            e.target.value = ''
            onChange([...files, ...picked])
          }}
        />
      </label>
      <span className="ml-2 text-caption text-content-subtle">PDF, DOC, DOCX or image, 10 MB each, up to {maxCount}.</span>
      {error && <p role="alert" className="text-caption text-sev-critical">{error}</p>}
      {files.length > 0 && (
        <ul className="space-y-1 text-caption">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2">
              <FileText className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" />
              <span className="min-w-0 truncate">{f.name}</span>
              <span className="shrink-0 text-content-subtle">{fileSize(f.size)}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))} className="rounded p-0.5 text-content-subtle hover:text-content">
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function DocumentList({ documents }: { documents: (ReportDocument & { report_title?: string | null })[] }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)

  async function open(doc: ReportDocument, view: boolean) {
    // The tab is opened inside the click, before the file arrives: a browser
    // blocks one opened later.
    const tab = view ? window.open('', '_blank') : null
    setBusy(`${doc.id}:${view}`)
    try {
      const url = await officerApi.documentUrl(doc)
      if (tab) tab.location.href = url
      else {
        const link = document.createElement('a')
        link.href = url
        link.download = doc.filename
        link.click()
      }
      // Long enough for the tab or the download to have read it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      tab?.close()
      toast.error('Could not open the document', apiErrorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ul className="divide-y divide-line-subtle rounded border border-line-subtle">
      {documents.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <FileText className="h-4 w-4 shrink-0 text-content-subtle" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-label font-medium" title={d.filename}>{d.filename}</span>
            <span className="block text-caption text-content-subtle">
              {d.report_title ? `${d.report_title} · ` : ''}{fileSize(d.size_bytes)} · {formatDate(d.uploaded_at, true)}
            </span>
          </span>
          {viewable(d.content_type) && (
            <Button type="button" size="sm" variant="ghost" loading={busy === `${d.id}:true`} onClick={() => void open(d, true)} aria-label={`View ${d.filename}`}>
              <Eye className="h-4 w-4" /> View
            </Button>
          )}
          <Button type="button" size="sm" variant="secondary" loading={busy === `${d.id}:false`} onClick={() => void open(d, false)} aria-label={`Download ${d.filename}`}>
            <Download className="h-4 w-4" /> Download
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** The documents part of a report's detail, for the officer and the reviewers alike. */
export function ReportDocuments({ documents }: { documents: ReportDocument[] | undefined }) {
  return (
    <section>
      <h3 className="mb-1.5 text-micro font-semibold uppercase tracking-wider text-content-subtle">Documents</h3>
      {documents?.length ? <DocumentList documents={documents} /> : <p className="text-caption text-content-subtle">No documents attached.</p>}
    </section>
  )
}
