// packages/dashboard/src/components/SmoothScroll.tsx
'use client'

import Lenis from 'lenis'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, type ReactNode } from 'react'

/** A dialog or the photo viewer has locked the page behind it. */
const pageLocked = () =>
  document.body.hasAttribute('data-scroll-locked') || document.body.style.overflow === 'hidden'

/**
 * Eases mouse-wheel scrolling of the page (Lenis). Touch, keyboard and
 * scrollbar stay native, and so does everything for users who asked for
 * reduced motion.
 */
export default function SmoothScroll({ children }: { children: ReactNode }) {
  const lenisRef = useRef<Lenis | null>(null)
  const pathname = usePathname()

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches !== true) return
    const lenis = new Lenis({
      duration: 1.2,
      smoothWheel: true,
      wheelMultiplier: 1,
      // Tables, menus and side panels with their own scrollbar keep it.
      allowNestedScroll: true,
      // The 3D map zooms on the wheel. Leaflet stops the event itself.
      prevent: (node) => node.classList.contains('maplibregl-map') || (node === document.body && pageLocked()),
    })
    lenisRef.current = lenis
    let frame = requestAnimationFrame(function raf(time) {
      lenis.raf(time)
      frame = requestAnimationFrame(raf)
    })
    return () => {
      cancelAnimationFrame(frame)
      lenis.destroy()
      lenisRef.current = null
    }
  }, [])

  // A new page starts where the router put it; without this, an unfinished
  // glide from the previous page would carry on.
  useEffect(() => {
    lenisRef.current?.scrollTo(window.scrollY, { immediate: true, force: true })
  }, [pathname])

  return <>{children}</>
}
