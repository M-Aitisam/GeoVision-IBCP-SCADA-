// packages/dashboard/src/lib/paletteRecent.ts
//
// The last things opened from the command palette, on this device and per
// account. Only where an entry leads is kept, never the data behind it.

/** A place the palette can take someone back to. */
export type PaletteTarget = { kind: 'page'; href: string } | { kind: 'region'; id: string }

export interface RecentItem {
  id: string
  label: string
  hint?: string
  target: PaletteTarget
}

const LIMIT = 5
const keyFor = (username: string) => `gv.palette.recent.${username}`

function isRecent(value: unknown): value is RecentItem {
  const item = value as RecentItem | null
  return typeof item?.id === 'string' && typeof item.label === 'string' && (item.target?.kind === 'page' || item.target?.kind === 'region')
}

export function readRecent(username: string): RecentItem[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(keyFor(username)) ?? '[]')
    return Array.isArray(stored) ? stored.filter(isRecent).slice(0, LIMIT) : []
  } catch {
    return []
  }
}

export function rememberRecent(username: string, item: RecentItem): void {
  const next = [item, ...readRecent(username).filter((r) => r.id !== item.id)].slice(0, LIMIT)
  try {
    window.localStorage.setItem(keyFor(username), JSON.stringify(next))
  } catch {
    // Storage blocked: nothing is remembered.
  }
}
