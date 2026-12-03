// packages/dashboard/src/components/motion/CountUp.tsx
'use client'

// A number that counts up to its value once, when it first appears or changes.
//
// The final value is what is rendered first and what assistive technology
// reads; the count is a visual flourish on top. It is skipped entirely under
// prefers-reduced-motion, where matchMedia is missing (tests, old browsers),
// and for values that are not finite numbers.
import { useLayoutEffect, useEffect, useRef, useState } from 'react'

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function motionAllowed(): boolean {
  // Never under test: assertions read the settled value straight after render.
  if (process.env.NODE_ENV === 'test') return false
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3)
}

export default function CountUp({
  value,
  format,
  durationMs = 700,
}: {
  value: number
  format: (n: number) => string
  durationMs?: number
}) {
  const [shown, setShown] = useState(value)
  const [animating, setAnimating] = useState(false)
  const from = useRef(0)

  useIsoLayoutEffect(() => {
    if (!Number.isFinite(value) || !motionAllowed() || from.current === value) {
      setShown(value)
      setAnimating(false)
      from.current = value
      return
    }
    const start = performance.now()
    const origin = from.current
    let frame = 0
    const step = (now: number) => {
      const t = easeOutCubic((now - start) / durationMs)
      setShown(origin + (value - origin) * t)
      if (t < 1) frame = requestAnimationFrame(step)
      else setAnimating(false)
    }
    setShown(origin)
    setAnimating(true)
    frame = requestAnimationFrame(step)
    from.current = value
    return () => cancelAnimationFrame(frame)
  }, [value, durationMs])

  if (!animating) return <>{format(value)}</>
  // While counting, the final value stays in the DOM (invisible) so the text a
  // screen reader or copy-paste gets is the real figure, and so its width is
  // reserved and the layout does not jitter as digits change.
  return (
    <span className="relative inline-block">
      <span className="invisible">{format(value)}</span>
      <span aria-hidden="true" className="absolute inset-y-0 right-0 whitespace-nowrap">
        {format(shown)}
      </span>
    </span>
  )
}
