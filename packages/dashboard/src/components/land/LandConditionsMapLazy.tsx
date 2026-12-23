'use client'

// Client-only entry point for LandConditionsMap (Leaflet reads `window` at
// import time; this app is a static export).
import dynamic from 'next/dynamic'

const LandConditionsMapLazy = dynamic(() => import('./LandConditionsMap'), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-full w-full items-center justify-center bg-surface-sunken text-caption text-content-subtle">
      Loading map…
    </div>
  ),
})

export default LandConditionsMapLazy
