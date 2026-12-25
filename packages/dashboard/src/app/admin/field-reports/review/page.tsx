// packages/dashboard/src/app/admin/field-reports/review/page.tsx
'use client'

// One field report at its own address, for the notification bell and shared
// links. A query parameter (?id=) rather than a dynamic route: the app is a
// static export.
import { Suspense } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import AdminPage from '@/app/admin/components/AdminPage'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { PanelLoading } from '@/components/ui/States'
import ReportReview from '../components/ReportReview'

function Review() {
  return <ReportReview reportId={useSearchParams().get('id')} />
}

export default function IncidentReviewPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <AdminPage
        title="Report review"
        actions={
          <Link href="/admin/field-reports" className="inline-flex items-center gap-1 text-label font-medium text-brand hover:underline">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> All reports
          </Link>
        }
      >
        <Suspense fallback={<PanelLoading rows={6} />}>
          <Review />
        </Suspense>
      </AdminPage>
    </ProtectedRoute>
  )
}
