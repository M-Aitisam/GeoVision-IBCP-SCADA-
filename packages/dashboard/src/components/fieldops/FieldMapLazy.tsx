'use client'

// Client-only entry point for FieldMap (Leaflet reads `window` at import time;
// the app is a static export).
import dynamic from 'next/dynamic'

const FieldMapLazy = dynamic(() => import('./FieldMap'), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-full w-full items-center justify-center bg-surface-sunken text-caption text-content-subtle">
      Loading map…
    </div>
  ),
})

export default FieldMapLazy
