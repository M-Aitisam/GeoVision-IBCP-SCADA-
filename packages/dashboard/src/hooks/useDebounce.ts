// packages/dashboard/src/hooks/useDebounce.ts
'use client'

import { useEffect, useState } from 'react'

/** `value`, once it has stopped changing for `delay` ms. Clearing it applies at once. */
export function useDebounce(value: string, delay = 300): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), value === '' ? 0 : delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return value === '' ? value : settled
}
