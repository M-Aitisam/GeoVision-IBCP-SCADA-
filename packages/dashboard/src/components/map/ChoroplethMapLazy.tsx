// packages/dashboard/src/components/map/ChoroplethMapLazy.tsx
'use client'

// Client-only entry point for ChoroplethMap. Leaflet reads `window` at import
// time, so it must never be part of the static prerender.
import dynamic from 'next/dynamic'

const ChoroplethMapLazy = dynamic(() => import('./ChoroplethMap'), {
  ssr: false,
  loading: () => (
    <div
      role="status"
      className="flex h-full w-full items-center justify-center bg-surface-sunken text-caption text-content-subtle"
    >
      Loading map…
    </div>
  ),
})

export default ChoroplethMapLazy
