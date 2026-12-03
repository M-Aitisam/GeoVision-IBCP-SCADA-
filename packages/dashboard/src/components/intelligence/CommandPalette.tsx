// packages/dashboard/src/components/intelligence/CommandPalette.tsx
'use client'

// Ctrl/⌘ + K — jump to a page, a province, a district, an open event or an
// active alert.
//
// Search runs client-side over data the app already caches (the region
// hierarchy, open events, active alerts), so it adds no search service and no
// request beyond those the dashboards make anyway. Pages are filtered by the
// same role rules as the sidebar.
import * as RadixDialog from '@radix-ui/react-dialog'
import { AlertTriangle, ArrowRight, CornerDownLeft, MapPin, Search, Siren } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { visibleSections } from '@/components/shell/navigation'
import { useAuth } from '@/context/AuthContext'
import { useMyPages } from '@/hooks/usePagePermissions'
import { useHazardEvents, useHierarchy } from '@/hooks/useGeovision'
import { useAlertList } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { links } from '@/lib/intelligence'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { openEvent, openRegion } from '@/store/intelligenceDrawer'
import { useGeovisionFilters } from '@/store/geovisionFilters'

interface Item {
  id: string
  group: 'Districts' | 'Provinces' | 'Events' | 'Alerts' | 'Go to'
  label: string
  hint?: string
  icon: ReactNode
  run: () => void
  /** Secondary actions shown on the active row. */
  extra?: Array<{ label: string; run: () => void }>
}

const GROUP_ORDER: Item['group'][] = ['Districts', 'Provinces', 'Events', 'Alerts', 'Go to']

export function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return fields.some((f) => (f ?? '').toLowerCase().includes(q))
}

/** Opens the palette from anywhere: a custom event, so the header button needs no shared state. */
export const OPEN_PALETTE_EVENT = 'gv:open-command-palette'

export default function CommandPalette() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    const onOpen = () => setOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpen)
    }
  }, [])

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      {/* Mounted only while open, so the search data is requested on first use
          rather than by every page that renders the shell. */}
      {open && <PaletteContent setOpen={setOpen} />}
    </RadixDialog.Root>
  )
}

function PaletteContent({ setOpen }: { setOpen: (open: boolean) => void }) {
  const router = useRouter()
  const { user } = useAuth()
  // Same filter as the sidebar: a page a role may not see must not be
  // reachable by searching for it either.
  const { keys: allowedPages } = useMyPages()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const setProvince = useGeovisionFilters((s) => s.setProvince)

  const hierarchy = useHierarchy()
  const events = useHazardEvents('open')
  const alerts = useAlertList({ status: 'active', limit: 500 })

  useEffect(() => {
    setActive(0)
  }, [query])

  const items = useMemo<Item[]>(() => {
    const go = (href: string) => () => {
      setOpen(false)
      router.push(href)
    }
    const out: Item[] = []
    const q = query.trim()

    if (q) {
      for (const r of hierarchy.data?.regions ?? []) {
        if (!matches(q, r.district, r.name, r.region_id)) continue
        out.push({
          id: `d:${r.region_id}`,
          group: 'Districts',
          label: r.district ?? r.name,
          hint: `${r.province ?? 'Province unknown'} · district intelligence`,
          icon: <MapPin className="h-4 w-4" />,
          run: () => {
            setOpen(false)
            openRegion(r.region_id)
          },
          extra: [
            { label: 'Risk', run: go(links.risk(r.region_id)) },
            { label: 'Map', run: go(links.map(r.region_id)) },
            { label: 'Damage', run: go(links.map(r.region_id, 'damage')) },
            { label: 'Report', run: go(links.report(r.region_id)) },
          ],
        })
      }
      for (const p of hierarchy.data?.provinces ?? []) {
        if (!matches(q, p.province)) continue
        out.push({
          id: `p:${p.province}`,
          group: 'Provinces',
          label: p.province,
          hint: `${p.districts.length} districts · scope the command centre`,
          icon: <MapPin className="h-4 w-4" />,
          run: () => {
            setProvince(p.province)
            go('/geovision/')()
          },
        })
      }
      for (const e of events.data?.events ?? []) {
        if (!matches(q, e.district, e.region_name, e.province, e.event_id, e.hazard_type)) continue
        out.push({
          id: `e:${e.event_id}`,
          group: 'Events',
          label: `${hazardLabel(e.hazard_type)} · ${e.district ?? e.region_name ?? e.region_id}`,
          hint: `${e.status} · ${e.event_id}`,
          icon: <Siren className="h-4 w-4" />,
          run: () => {
            setOpen(false)
            openEvent(e.event_id)
          },
        })
      }
      for (const a of alerts.data?.alerts ?? []) {
        if (!matches(q, a.district, a.region_name, a.province, a.alert_id, a.hazard)) continue
        out.push({
          id: `a:${a.alert_id}`,
          group: 'Alerts',
          label: `${hazardLabel(a.hazard)} · ${a.region_name ?? a.district ?? a.region_id}`,
          hint: `${severityLabel(a.severity)} · ${a.alert_id}`,
          icon: <AlertTriangle className="h-4 w-4" />,
          run: go(links.alerts({ alert: a.alert_id })),
        })
      }
    }

    // Quick actions, then every page the role can see.
    const quick: Array<[string, string, string]> = [
      ['Open GIS Command', '/geovision/', 'command centre'],
      ['Open Alerts', '/geovision/alerts/', 'alert center'],
      ['Open Risk Index', '/geovision/risk-index/', 'multi-hazard risk'],
      ['Open Situation Center', links.situation(), 'events, hotspots, ranking'],
      ['Generate Report', '/geovision/reports/', 'report builder'],
    ]
    for (const [label, href, hint] of quick) {
      if (matches(q, label, hint)) {
        out.push({ id: `q:${label}`, group: 'Go to', label, hint, icon: <ArrowRight className="h-4 w-4" />, run: go(href) })
      }
    }
    for (const section of visibleSections(user?.role, allowedPages)) {
      for (const item of section.items) {
        if (!matches(q, item.name, item.description, section.label)) continue
        out.push({
          id: `n:${item.href}`,
          group: 'Go to',
          label: item.name,
          hint: section.label,
          icon: <item.icon className="h-4 w-4" />,
          run: go(item.href),
        })
      }
    }
    // Group order, capped so a one-letter query stays readable.
    return GROUP_ORDER.flatMap((g) => out.filter((i) => i.group === g).slice(0, g === 'Go to' ? 12 : 8))
  }, [query, hierarchy.data, events.data, alerts.data, user?.role, router, setProvince, setOpen])

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(items.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      items[active]?.run()
    }
  }

  const loadingData = query.trim() && (hierarchy.isLoading || events.isLoading || alerts.isLoading)

  return (
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="gv-overlay fixed inset-0 z-modal bg-black/40" />
        <RadixDialog.Content
          onKeyDown={onKeyDown}
          className="gv-dialog fixed inset-x-3 top-[10vh] z-modal mx-auto flex max-h-[75vh] max-w-xl flex-col overflow-hidden rounded border border-line bg-surface shadow-xl focus:outline-none"
        >
          <RadixDialog.Title className="sr-only">Search and commands</RadixDialog.Title>
          <RadixDialog.Description className="sr-only">
            Search districts, provinces, events and alerts, or jump to a page. Use arrow keys and Enter.
          </RadixDialog.Description>
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="h-4 w-4 shrink-0 text-content-subtle" aria-hidden="true" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a district (e.g. Thatta), event, alert, or page…"
              aria-label="Search"
              aria-controls="gv-palette-results"
              aria-activedescendant={items[active] ? `gv-palette-${active}` : undefined}
              className="h-11 min-w-0 flex-1 bg-transparent text-sm text-content placeholder:text-content-subtle focus:outline-none"
            />
            <kbd className="hidden rounded border border-line px-1.5 text-micro text-content-subtle sm:inline">Esc</kbd>
          </div>
          <ul id="gv-palette-results" ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-y-auto py-1">
            {items.length === 0 ? (
              <li className="px-4 py-6 text-center text-caption text-content-subtle">
                {loadingData ? 'Loading search data…' : 'No district, event, alert or page matches.'}
              </li>
            ) : (
              items.map((item, i) => {
                const firstOfGroup = i === 0 || items[i - 1].group !== item.group
                const isActive = i === active
                return (
                  <li key={item.id} role="presentation">
                    {firstOfGroup && (
                      <p className="px-3 pb-1 pt-2 text-micro font-semibold uppercase tracking-wider text-content-subtle">
                        {item.group}
                      </p>
                    )}
                    <div
                      id={`gv-palette-${i}`}
                      data-index={i}
                      role="option"
                      aria-selected={isActive}
                      onMouseMove={() => setActive(i)}
                      onClick={item.run}
                      className={cn(
                        'mx-1 flex cursor-pointer items-center gap-2.5 rounded px-2.5 py-1.5',
                        isActive ? 'bg-brand/10 text-content' : 'text-content-muted'
                      )}
                    >
                      <span className="shrink-0 text-content-subtle" aria-hidden="true">{item.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-label text-content">{item.label}</span>
                        {item.hint && <span className="block truncate text-micro text-content-subtle">{item.hint}</span>}
                      </span>
                      {isActive && item.extra && (
                        <span className="hidden shrink-0 gap-1 sm:flex">
                          {item.extra.map((x) => (
                            <button
                              key={x.label}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                x.run()
                              }}
                              className="rounded border border-line px-1.5 py-0.5 text-micro text-content-muted hover:bg-surface-sunken hover:text-content"
                            >
                              {x.label}
                            </button>
                          ))}
                        </span>
                      )}
                      {isActive && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" />}
                    </div>
                  </li>
                )
              })
            )}
          </ul>
        </RadixDialog.Content>
      </RadixDialog.Portal>
  )
}
