// packages/dashboard/src/components/ui/Badge.test.ts
import { describe, expect, it } from 'vitest'
import { severityTone } from './Badge'

describe('severityTone', () => {
  it('colours the alert vocabulary, not only hazard levels', () => {
    // WARNING and ADVISORY are what gv_alerts stores; they used to fall to grey.
    expect(severityTone('WARNING')).toBe('high')
    expect(severityTone('ADVISORY')).toBe('watch')
    expect(severityTone('CRITICAL')).toBe('critical')
    expect(severityTone('WATCH')).toBe('watch')
  })

  it('keeps unrecognised values grey rather than calling them fine', () => {
    expect(severityTone('???')).toBe('unknown')
    expect(severityTone(null)).toBe('unknown')
  })
})
