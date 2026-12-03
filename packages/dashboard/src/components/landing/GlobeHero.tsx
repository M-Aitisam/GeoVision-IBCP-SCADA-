// packages/dashboard/src/components/landing/GlobeHero.tsx
'use client'

// Lazy entry for the globe: the hero text renders immediately and the canvas
// code arrives in its own chunk. Until it does (and if JavaScript never runs),
// a static CSS sphere holds the space, so nothing shifts when the globe lands.
import dynamic from 'next/dynamic'

export function GlobeFallback() {
  return (
    <div aria-hidden="true" className="flex h-full w-full items-center justify-center">
      <div
        className="aspect-square w-[72%] max-w-[560px] rounded-full"
        style={{
          background:
            'radial-gradient(circle at 30% 28%, #1d3a5f 0%, #0e2340 55%, #050d1c 100%)',
          boxShadow: '0 0 80px 10px rgba(56,189,248,0.18), inset 0 0 40px rgba(56,189,248,0.2)',
        }}
      />
    </div>
  )
}

const Globe3D = dynamic(() => import('./Globe3D'), { ssr: false, loading: () => <GlobeFallback /> })

export default Globe3D
