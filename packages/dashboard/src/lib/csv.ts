// packages/dashboard/src/lib/csv.ts
//
// CSV serialisation for the admin exports. Kept separate from the download so
// the serialisation is unit-testable without a DOM: escaping is the part that
// goes wrong, and it goes wrong on real data (commas in a team name, a quote in
// a full name, a newline pasted into a note).

/**
 * One CSV field, escaped per RFC 4180.
 *
 * A leading `=`, `+`, `-` or `@` is prefixed with a tab as well. Spreadsheets
 * treat such a value as a formula, so an exported field is otherwise a CSV
 * injection vector into whatever opens the file. The tab keeps the text
 * readable while stopping it being executed.
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text = value instanceof Date ? value.toISOString() : String(value)
  if (/^[=+\-@]/.test(text)) text = `\t${text}`
  if (/[",\r\n\t]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/** Header row plus one row per record, CRLF-separated as the spec requires. */
export function toCsv<T>(
  rows: T[],
  columns: Array<{ header: string; value: (row: T) => unknown }>
): string {
  const lines = [columns.map((c) => csvField(c.header)).join(',')]
  for (const row of rows) {
    lines.push(columns.map((c) => csvField(c.value(row))).join(','))
  }
  return lines.join('\r\n')
}

/** `geovision-users-2026-09-23.csv` — stable, sortable, no spaces. */
export function csvFileName(prefix: string, date = new Date()): string {
  const day = date.toISOString().slice(0, 10)
  return `geovision-${prefix}-${day}.csv`
}

/**
 * Hand the CSV to the browser as a download.
 *
 * The BOM is deliberate: without it Excel on Windows reads UTF-8 as the local
 * codepage and mangles any non-ASCII district or person's name.
 */
export function downloadCsv(fileName: string, csv: string): void {
  const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
