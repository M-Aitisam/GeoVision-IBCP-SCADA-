// packages/dashboard/src/components/map/DistrictMap3DLazy.tsx
'use client'

// Client-only entry point for the 3D district map. MapLibre needs `window` and
// WebGL, and its ~1 MB bundle is fetched only when someone opens the 3D view.
import dynamic from 'next/dynamic'

const DistrictMap3DLazy = dynamic(() => import('./DistrictMap3D'), {
  ssr: false,
  loading: () => (
    <div
      role="status"
      className="flex h-full w-full items-center justify-center bg-surface-sunken text-caption text-content-subtle"
    >
      Loading 3D map…
    </div>
  ),
})

export default DistrictMap3DLazy
