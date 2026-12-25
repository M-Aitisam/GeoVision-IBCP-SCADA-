import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDebounce } from './useDebounce'

describe('useDebounce', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('waits for typing to stop, and clears at once', () => {
    const { result, rerender } = renderHook(({ v }) => useDebounce(v), { initialProps: { v: '' } })
    rerender({ v: 'th' })
    act(() => void vi.advanceTimersByTime(200))
    rerender({ v: 'thatta' })
    act(() => void vi.advanceTimersByTime(299))
    expect(result.current).toBe('')
    act(() => void vi.advanceTimersByTime(1))
    expect(result.current).toBe('thatta')
    rerender({ v: '' })
    expect(result.current).toBe('')
  })
})
