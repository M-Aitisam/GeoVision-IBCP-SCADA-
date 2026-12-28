import { beforeEach, describe, expect, it } from 'vitest'

import { readRecent, rememberRecent } from './paletteRecent'

const page = (n: number) => ({ id: `n:${n}`, label: `Page ${n}`, target: { kind: 'page' as const, href: `/p${n}` } })

describe('recent palette items', () => {
  beforeEach(() => window.localStorage.clear())

  it('keeps the newest five, each once, per account', () => {
    for (const n of [1, 2, 3, 4, 5, 6, 3]) rememberRecent('a', page(n))
    expect(readRecent('a').map((r) => r.label)).toEqual(['Page 3', 'Page 6', 'Page 5', 'Page 4', 'Page 2'])
    expect(readRecent('b')).toEqual([])
  })

  it('ignores anything stored that is not a recent item', () => {
    window.localStorage.setItem('gv.palette.recent.a', '[{"id":1},null]')
    expect(readRecent('a')).toEqual([])
    window.localStorage.setItem('gv.palette.recent.a', 'nonsense')
    expect(readRecent('a')).toEqual([])
  })
})
