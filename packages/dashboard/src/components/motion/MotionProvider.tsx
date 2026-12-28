'use client'

// Framer Motion for the whole app. `LazyMotion` with `domAnimation` and the
// small `m` components keeps the drag and layout engines out of the bundle;
// `reducedMotion="user"` drops movement for anyone who asked for less, leaving
// fades.
import { domAnimation, LazyMotion, MotionConfig } from 'framer-motion'
import type { ReactNode } from 'react'

/** Matches --ease-out in styles/design-system.css. */
export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1]

export default function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user" transition={{ duration: 0.2, ease: EASE_OUT }}>
        {children}
      </MotionConfig>
    </LazyMotion>
  )
}
