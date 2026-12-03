// packages/dashboard/src/components/motion/Reveal.tsx
'use client'

// Fades a block in the first time it scrolls into view, then leaves it alone.
// Without IntersectionObserver (tests, very old browsers) it is simply visible.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export default function Reveal({
  children,
  className,
  as: Tag = 'div',
  delayMs = 0,
}: {
  children: ReactNode
  className?: string
  as?: 'div' | 'section' | 'li'
  delayMs?: number
}) {
  const ref = useRef<HTMLElement | null>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.05 }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <Tag
      ref={ref as never}
      data-visible={visible}
      className={cn('gv-reveal', className)}
      style={delayMs ? { transitionDelay: `${delayMs}ms` } : undefined}
    >
      {children}
    </Tag>
  )
}
