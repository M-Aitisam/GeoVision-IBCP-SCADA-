// packages/dashboard/src/app/predictions/page.tsx
'use client'

// The forecast moved to /forecast to match its sidebar label. This keeps old
// bookmarks and shared links working, ?region= included. A client redirect,
// because the dashboard is a static export with no server to answer a 30x.
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

export default function PredictionsRedirect() {
  const router = useRouter()
  useEffect(() => {
    router.replace(`/forecast/${window.location.search}`)
  }, [router])
  return null
}
