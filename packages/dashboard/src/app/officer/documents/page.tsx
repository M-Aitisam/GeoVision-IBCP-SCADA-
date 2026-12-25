// packages/dashboard/src/app/officer/documents/page.tsx
'use client'

// Every document the officer attached to their own reports, newest first.
import Link from 'next/link'
import { FileText } from 'lucide-react'

import { DocumentList } from '@/components/officer/documents'
import OfficerShell from '@/components/officer/OfficerShell'
import { SectionTitle } from '@/components/officer/parts'
import { Panel } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useMyDocuments } from '@/hooks/useOfficer'
import { apiErrorMessage } from '@/utils/axios'

function Documents() {
  const q = useMyDocuments()
  if (q.isLoading) return <PanelLoading rows={4} />
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
  const rows = q.data?.documents ?? []
  if (!rows.length) return <EmptyState title="No documents yet" description="Attach one when you file a field report or an incident." />
  return <DocumentList documents={rows} />
}

export default function OfficerDocumentsPage() {
  return (
    <OfficerShell title="My Documents">
      <Panel>
        <SectionTitle action={<Link href="/officer/reports?new=1" className="text-caption font-medium text-brand hover:underline">New field report</Link>}>
          <span className="inline-flex items-center gap-2"><FileText className="h-4 w-4" /> My documents</span>
        </SectionTitle>
        <Documents />
      </Panel>
    </OfficerShell>
  )
}
