// packages/dashboard/src/components/motion/RouteProgress.tsx
'use client'

// A thin bar across the top of the window while a route loads.
//
// The App Router exposes no "navigation started" event, so the start is taken
// from the click on an internal link and the end from the pathname/search
// actually changing. A click that does not navigate (same URL, modifier key,
// new tab, hash-only) never starts the bar, and a safety timeout clears it if
// a navigation is abandoned.
import { usePathname, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useRef, useState } from 'react'

type State = 'idle' | 'loading' | 'done'

/** True when this click will make the App Router change route. */
export function startsNavigation(event: MouseEvent, here: URL): boolean {
  if (event.defaultPrevented || event.button !== 0) return false
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false
  const anchor = (event.target as Element | null)?.closest?.('a')
  if (!anchor || !anchor.href) return false
  if (anchor.target && anchor.target !== '_self') return false
  if (anchor.hasAttribute('download')) return false
  let next: URL
  try {
    next = new URL(anchor.href, here)
  } catch {
    return false
  }
  if (next.origin !== here.origin) return false
  return next.pathname !== here.pathname || next.search !== here.search
}

function Bar() {
  const pathname = usePathname()
  const search = useSearchParams()
  const [state, setState] = useState<State>('idle')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!startsNavigation(event, new URL(window.location.href))) return
      setState('loading')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setState('idle'), 8000)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])

  useEffect(() => {
    setState((s) => (s === 'loading' ? 'done' : s))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState('idle'), 700)
    return () => window.clearTimeout(timer.current)
  }, [pathname, search])

  if (state === 'idle') return null
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-toast h-0.5"
    >
      <div
        data-state={state}
        className="gv-route-progress h-full bg-gradient-to-r from-brand via-accent to-brand"
      />
    </div>
  )
}

export default function RouteProgress() {
  // useSearchParams needs a Suspense boundary under static export.
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  )
}
