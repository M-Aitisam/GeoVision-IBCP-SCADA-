// packages/dashboard/src/components/landing/UtcClock.tsx
'use client'

import { useEffect, useState } from 'react'

/** UTC clock. Real time from the visitor's own machine — not a server reading. */
export default function UtcClock() {
  const [now, setNow] = useState<string | null>(null)

  useEffect(() => {
    const tick = () => setNow(new Date().toISOString().slice(11, 19))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])

  // Renders nothing until mounted: the server has no clock the client agrees
  // with, and a mismatched first paint is a hydration error.
  return <span className="gv-numeric tabular-nums">{now ?? '--:--:--'} UTC</span>
}
