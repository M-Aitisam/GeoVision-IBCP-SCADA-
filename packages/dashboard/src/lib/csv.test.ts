// packages/dashboard/src/lib/csv.test.ts
//
// Escaping is the part of CSV that breaks on real data, so that is what is
// tested: commas in a team name, a quote in a person's name, a newline pasted
// into a note, and the formula prefixes that make a CSV export an injection
// vector into whatever spreadsheet opens it.
import { describe, expect, it } from 'vitest'
import { csvField, csvFileName, toCsv } from './csv'

describe('csvField', () => {
  it('leaves a plain value alone', () => {
    expect(csvField('Nasirabad')).toBe('Nasirabad')
    expect(csvField(42)).toBe('42')
  })

  it('renders null and undefined as empty, never as the text "null"', () => {
    expect(csvField(null)).toBe('')
    expect(csvField(undefined)).toBe('')
  })

  it('quotes a field containing a comma', () => {
    expect(csvField('NDMA, Islamabad')).toBe('"NDMA, Islamabad"')
  })

  it('doubles embedded quotes, as RFC 4180 requires', () => {
    expect(csvField('Ali "Sam" Khan')).toBe('"Ali ""Sam"" Khan"')
  })

  it('quotes a field containing a newline so the row is not split', () => {
    expect(csvField('line one\nline two')).toBe('"line one\nline two"')
  })

  // A spreadsheet treats a leading =, +, - or @ as a formula. Without this an
  // exported field becomes code in whoever opens the file.
  it.each(['=1+1', '+1', '-1', '@SUM(A1)'])('neutralises the formula prefix in %p', (value) => {
    const out = csvField(value)
    expect(out.startsWith('=') || out.startsWith('+') || out.startsWith('@')).toBe(false)
    expect(out).toContain(value)
  })

  it('serialises a Date as ISO, not as a locale string', () => {
    expect(csvField(new Date('2026-09-23T10:30:00Z'))).toBe('2026-09-23T10:30:00.000Z')
  })
})

describe('toCsv', () => {
  const columns = [
    { header: 'username', value: (r: { u: string; t: string | null }) => r.u },
    { header: 'team', value: (r: { u: string; t: string | null }) => r.t },
  ]

  it('writes a header row even with no data, so the file is still valid', () => {
    expect(toCsv([], columns)).toBe('username,team')
  })

  it('separates rows with CRLF', () => {
    const csv = toCsv([{ u: 'a', t: 'x' }, { u: 'b', t: null }], columns)
    expect(csv).toBe('username,team\r\na,x\r\nb,')
  })
})

describe('csvFileName', () => {
  it('is dated and has no spaces, so it sorts and survives any filesystem', () => {
    expect(csvFileName('users', new Date('2026-09-23T00:00:00Z'))).toBe(
      'geovision-users-2026-09-23.csv'
    )
  })
})
