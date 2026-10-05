// packages/dashboard/src/store/intelligenceDrawer.ts
//
// What the intelligence drawer is showing, if anything.
//
// One store for the whole app, because the drawer is opened from many places —
// the situation view, the map, an alert, the command palette — and it has to be
// the same drawer each time. The drawer keeps a short back-stack so going
// district → event → district does not lose the district.
//
// Opening a district also writes it into the GeoVision filter store's
// `selectedRegionId`, so the map and risk pages open on the same district when
// the user moves to them (Phase 7: context survives navigation).
import { create } from 'zustand'

import { useGeovisionFilters } from './geovisionFilters'

export type DrawerTarget =
  | { kind: 'region'; regionId: string }
  | { kind: 'event'; eventId: string }

interface DrawerState {
  target: DrawerTarget | null
  stack: DrawerTarget[]
  open: (target: DrawerTarget) => void
  back: () => void
  close: () => void
}

const same = (a: DrawerTarget | null, b: DrawerTarget) =>
  !!a &&
  a.kind === b.kind &&
  (a.kind === 'region'
    ? a.regionId === (b as { regionId: string }).regionId
    : a.eventId === (b as { eventId: string }).eventId)

export const useIntelligenceDrawer = create<DrawerState>((set, get) => ({
  target: null,
  stack: [],
  open: (target) => {
    const { target: current, stack } = get()
    if (same(current, target)) return
    if (target.kind === 'region') useGeovisionFilters.getState().selectRegion(target.regionId)
    set({ target, stack: current ? [...stack, current].slice(-5) : stack })
  },
  back: () => {
    const { stack } = get()
    const previous = stack[stack.length - 1] ?? null
    set({ target: previous, stack: stack.slice(0, -1) })
  },
  close: () => set({ target: null, stack: [] }),
}))

/** `region:<id>` / `event:<id>` — the ?investigate= value. */
export function encodeTarget(target: DrawerTarget): string {
  return target.kind === 'region' ? `region:${target.regionId}` : `event:${target.eventId}`
}

export function decodeTarget(value: string | null | undefined): DrawerTarget | null {
  if (!value) return null
  const i = value.indexOf(':')
  if (i <= 0) return null
  const kind = value.slice(0, i)
  const id = value.slice(i + 1).trim()
  if (!id) return null
  if (kind === 'region') return { kind, regionId: id }
  if (kind === 'event') return { kind, eventId: id }
  return null
}

/** Convenience for call sites that only need to open something. */
export const openRegion = (regionId: string) =>
  useIntelligenceDrawer.getState().open({ kind: 'region', regionId })
export const openEvent = (eventId: string) =>
  useIntelligenceDrawer.getState().open({ kind: 'event', eventId })
