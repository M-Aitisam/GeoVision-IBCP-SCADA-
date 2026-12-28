// packages/dashboard/src/components/intelligence/CommandPalette.tsx
'use client'

// Ctrl/⌘ + K — jump to a page, a province, a district, an open event or an
// active alert, or run an action.
//
// Search runs client-side over data the app already caches (the region
// hierarchy, open events, active alerts), so it adds no search service and no
// request beyond those the dashboards make anyway. Pages are filtered by the
// same role rules as the sidebar. A field officer searches their own pages and
// districts only, because their API access ends there.
import * as RadixDialog from '@radix-ui/react-dialog'
import {
  AlertTriangle, ArrowRight, CornerDownLeft, FilePlus2, History, KeyRound, LogOut, MapPin, PanelLeft, Search, Siren, SunMoon, UserPlus,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import { searchablePages } from '@/components/shell/navigation'
import { useAuth } from '@/context/AuthContext'
import { useOptionalTheme } from '@/context/ThemeContext'
import { useDebounce } from '@/hooks/useDebounce'
import { useHazardEvents, useHierarchy } from '@/hooks/useGeovision'
import { useOfficerProfile } from '@/hooks/useOfficer'
import { useAlertList } from '@/hooks/useOperations'
import { useMyPages } from '@/hooks/usePagePermissions'
import { cn } from '@/lib/cn'
import { links } from '@/lib/intelligence'
import { districtName } from '@/lib/officer'
import { readRecent, rememberRecent, type PaletteTarget } from '@/lib/paletteRecent'
import { isAdmin, isFieldOfficer } from '@/lib/roles'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import { openEvent, openRegion } from '@/store/intelligenceDrawer'
import { useSidebarStore } from '@/store/sidebar'

type Group = 'Recent' | 'Districts' | 'Provinces' | 'Events' | 'Alerts' | 'Pages' | 'Actions'

interface Item {
  id: string
  group: Group
  label: string
  hint?: string
  icon: ReactNode
  /** Where it leads. Items with a target are listed under Recent next time. */
  target?: PaletteTarget
  /** What it does, for an item that is not a place. */
  run?: () => void
  /** Secondary destinations shown on the active row. */
  extra?: Array<{ label: string; href: string }>
}

const GROUP_ORDER: Group[] = ['Recent', 'Districts', 'Provinces', 'Events', 'Alerts', 'Pages', 'Actions']
/** Capped so a one-letter query stays readable. */
const GROUP_LIMIT: Partial<Record<Group, number>> = { Pages: 12 }

const page = (href: string): PaletteTarget => ({ kind: 'page', href })
const ICON = 'h-4 w-4'

export function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return fields.some((f) => (f ?? '').toLowerCase().includes(q))
}

/** Opens the palette from anywhere: a custom event, so the header button needs no shared state. */
export const OPEN_PALETTE_EVENT = 'gv:open-command-palette'

export default function CommandPalette() {
  const [open, setOpen] = useState(false)
  const { user } = useAuth()

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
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

  const close = () => setOpen(false)
  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      {/* Mounted only while open, so the search data is requested on first use
          rather than by every page that renders the shell. */}
      {open && (isFieldOfficer(user?.role) ? <OfficerPalette close={close} /> : <StaffPalette close={close} />)}
    </RadixDialog.Root>
  )
}

/** Pages and actions, which every role has some of. */
function useCommonItems(query: string): Item[] {
  const { user, logout } = useAuth()
  const { keys: allowedPages } = useMyPages()
  const router = useRouter()
  const theme = useOptionalTheme()
  const toggleSidebar = useSidebarStore((s) => s.toggle)

  return useMemo(() => {
    const pages: Item[] = searchablePages(user?.role, allowedPages).map((p) => ({
      id: `n:${p.href}`, group: 'Pages', label: p.name, hint: p.description, icon: <p.icon className={ICON} />, target: page(p.href),
    }))
    const actions: Item[] = []
    const add = (id: string, label: string, icon: ReactNode, run: () => void) => actions.push({ id: `x:${id}`, group: 'Actions', label, icon, run })
    if (isAdmin(user?.role)) add('create-user', 'Create a user', <UserPlus className={ICON} />, () => router.push('/admin/users/?new=1'))
    if (isFieldOfficer(user?.role)) add('new-report', 'File a new report', <FilePlus2 className={ICON} />, () => router.push('/officer/reports/?new=1'))
    if (theme) {
      for (const t of ['light', 'dark', 'system'] as const) {
        if (t !== theme.theme) add(`theme-${t}`, `Switch to the ${t} theme`, <SunMoon className={ICON} />, () => theme.setTheme(t))
      }
    }
    add('sidebar', 'Collapse or expand the sidebar', <PanelLeft className={ICON} />, toggleSidebar)
    add('password', 'Change your password', <KeyRound className={ICON} />, () => router.push('/change-password/'))
    add('logout', 'Log out', <LogOut className={ICON} />, logout)
    return [...pages, ...actions].filter((i) => matches(query, i.label, i.hint))
  }, [query, user?.role, allowedPages, router, theme, toggleSidebar, logout])
}

function OfficerPalette({ close }: { close: () => void }) {
  const [query, setQuery] = useState('')
  const search = useDebounce(query)
  const profile = useOfficerProfile()
  const common = useCommonItems(search)
  const items = useMemo<Item[]>(
    () => [
      ...(profile.data?.districts ?? [])
        .filter((d) => matches(search, d.district, d.province))
        .map((d): Item => ({
          id: `d:${d.region_id}`, group: 'Districts', label: districtName(d), hint: 'Your district', icon: <MapPin className={ICON} />,
          target: page(`/officer/district/?region=${encodeURIComponent(d.region_id)}`),
        })),
      ...common,
    ],
    [search, profile.data, common]
  )
  return <PaletteView query={query} setQuery={setQuery} search={search} items={items} loading={profile.isLoading} close={close} placeholder="Search your pages, districts and actions" />
}

function StaffPalette({ close }: { close: () => void }) {
  const [query, setQuery] = useState('')
  const search = useDebounce(query)
  const setProvince = useGeovisionFilters((s) => s.setProvince)
  const router = useRouter()
  const hierarchy = useHierarchy()
  const events = useHazardEvents('open')
  const alerts = useAlertList({ status: 'active', limit: 500 })
  const common = useCommonItems(search)

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    const q = search.trim()
    if (q) {
      for (const r of hierarchy.data?.regions ?? []) {
        if (!matches(q, r.district, r.name, r.region_id)) continue
        out.push({
          id: `d:${r.region_id}`,
          group: 'Districts',
          label: r.district ?? r.name,
          hint: r.province ?? 'Province unknown',
          icon: <MapPin className={ICON} />,
          target: { kind: 'region', id: r.region_id },
          extra: [
            { label: 'Risk', href: links.risk(r.region_id) },
            { label: 'Map', href: links.map(r.region_id) },
            { label: 'Report', href: links.report(r.region_id) },
          ],
        })
      }
      for (const p of hierarchy.data?.provinces ?? []) {
        if (!matches(q, p.province)) continue
        out.push({
          id: `p:${p.province}`,
          group: 'Provinces',
          label: p.province,
          hint: `${p.districts.length} districts`,
          icon: <MapPin className={ICON} />,
          run: () => {
            setProvince(p.province)
            router.push('/geovision/')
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
          icon: <Siren className={ICON} />,
          run: () => openEvent(e.event_id),
        })
      }
      for (const a of alerts.data?.alerts ?? []) {
        if (!matches(q, a.district, a.region_name, a.province, a.alert_id, a.hazard)) continue
        out.push({
          id: `a:${a.alert_id}`,
          group: 'Alerts',
          label: `${hazardLabel(a.hazard)} · ${a.region_name ?? a.district ?? a.region_id}`,
          hint: `${severityLabel(a.severity)} · ${a.alert_id}`,
          icon: <AlertTriangle className={ICON} />,
          target: page(links.alerts({ alert: a.alert_id })),
        })
      }
    }
    // Pages that no menu lists.
    const more: Array<[string, string, string]> = [
      ['Risk Index', '/geovision/risk-index/', 'Multi-hazard risk by district'],
      ['Situation Center', links.situation(), 'Events, hotspots, ranking'],
      ['Report builder', '/geovision/reports/', 'Generate a district report'],
    ]
    for (const [label, href, hint] of more) {
      if (matches(q, label, hint)) out.push({ id: `q:${label}`, group: 'Pages', label, hint, icon: <ArrowRight className={ICON} />, target: page(href) })
    }
    // The menu's own pages come before the extra ones.
    return [...common, ...out]
  }, [search, hierarchy.data, events.data, alerts.data, common, router, setProvince])

  return (
    <PaletteView
      query={query}
      setQuery={setQuery}
      search={search}
      items={items}
      loading={hierarchy.isLoading || events.isLoading || alerts.isLoading}
      close={close}
      placeholder="Search pages, districts, alerts and actions"
    />
  )
}

function PaletteView({ query, setQuery, search, items: found, loading, close, placeholder }: {
  query: string
  setQuery: (query: string) => void
  /** The query the items answer; it follows `query` after a short pause. */
  search: string
  items: Item[]
  loading: boolean
  close: () => void
  placeholder: string
}) {
  const { user } = useAuth()
  const router = useRouter()
  const username = user?.username ?? ''
  const [active, setActive] = useState(0)
  // Enter pressed before the results caught up with the typing.
  const [pendingEnter, setPendingEnter] = useState(false)
  const listRef = useRef<HTMLUListElement>(null)
  const settled = query === search

  const items = useMemo(() => {
    const reachable = new Set(found.map((i) => i.id))
    const recent: Item[] = search.trim()
      ? []
      : readRecent(username)
          // A page this account may no longer open is not offered again.
          .filter((r) => !r.id.startsWith('n:') || reachable.has(r.id))
          .map((r) => ({ ...r, group: 'Recent', icon: <History className={ICON} /> }))
    const listed = new Set(recent.map((r) => r.id))
    const all = [...recent, ...found.filter((i) => !listed.has(i.id))]
    // A name that matches comes before a description that merely mentions the words.
    const q = search.trim().toLowerCase()
    const rank = (i: Item) => (i.label.toLowerCase().startsWith(q) ? 0 : i.label.toLowerCase().includes(q) ? 1 : 2)
    if (q) all.sort((a, b) => rank(a) - rank(b))
    return GROUP_ORDER.flatMap((g) => all.filter((i) => i.group === g).slice(0, GROUP_LIMIT[g] ?? 8))
  }, [found, search, username])

  useEffect(() => setActive(0), [search])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const go = (href: string) => {
    close()
    router.push(href)
  }
  const choose = (item: Item | undefined) => {
    if (!item) return
    if (item.target) rememberRecent(username, { id: item.id, label: item.label, hint: item.hint, target: item.target })
    if (item.target?.kind === 'page') return go(item.target.href)
    close()
    if (item.target?.kind === 'region') openRegion(item.target.id)
    else item.run?.()
  }
  const chooseRef = useRef(choose)
  chooseRef.current = choose
  useEffect(() => {
    if (!pendingEnter || !settled) return
    setPendingEnter(false)
    chooseRef.current(items[0])
  }, [pendingEnter, settled, items])

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(items.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (settled) choose(items[active])
      else setPendingEnter(true)
    }
  }

  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="gv-overlay fixed inset-0 z-modal bg-black/40" />
      <RadixDialog.Content
        onKeyDown={onKeyDown}
        className="gv-dialog fixed inset-x-3 top-[10vh] z-modal mx-auto flex max-h-[75vh] max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl focus:outline-none"
      >
        <RadixDialog.Title className="sr-only">Search and commands</RadixDialog.Title>
        <RadixDialog.Description className="sr-only">Use the arrow keys to move, Enter to open and Escape to close.</RadixDialog.Description>
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="h-[18px] w-[18px] shrink-0 text-content-subtle" aria-hidden="true" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            value={query}
            onChange={(e) => {
              setPendingEnter(false)
              setQuery(e.target.value)
            }}
            placeholder={placeholder}
            aria-label="Search"
            aria-controls="gv-palette-results"
            aria-activedescendant={items[active] ? `gv-palette-${active}` : undefined}
            className="h-12 min-w-0 flex-1 bg-transparent text-sm text-content placeholder:text-content-subtle focus-visible:outline-none"
          />
          <kbd className="hidden rounded border border-line px-1.5 text-micro text-content-subtle sm:inline">Esc</kbd>
        </div>
        <ul id="gv-palette-results" ref={listRef} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <li className="px-4 py-8 text-center text-sm text-content-muted">
              {!settled || (loading && search.trim()) ? 'Searching' : `Nothing matches “${search}”.`}
            </li>
          ) : (
            items.map((item, i) => {
              const isActive = i === active
              return (
                <li key={item.id} role="presentation">
                  {(i === 0 || items[i - 1].group !== item.group) && (
                    <p className="px-2.5 pb-1 pt-2.5 text-micro font-medium uppercase text-content-subtle">{item.group}</p>
                  )}
                  <div
                    id={`gv-palette-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={isActive}
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(item)}
                    className={cn('flex cursor-pointer items-center gap-3 rounded px-2.5 py-2', isActive && 'bg-surface-sunken')}
                  >
                    <span className={cn('shrink-0', isActive ? 'text-brand' : 'text-content-subtle')} aria-hidden="true">{item.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-content">{item.label}</span>
                      {item.hint && <span className="block truncate text-caption text-content-muted">{item.hint}</span>}
                    </span>
                    {isActive && item.extra && (
                      <span className="hidden shrink-0 gap-1 sm:flex">
                        {item.extra.map((x) => (
                          <button
                            key={x.label}
                            type="button"
                            tabIndex={-1}
                            onClick={(e: MouseEvent) => {
                              e.stopPropagation()
                              go(x.href)
                            }}
                            className="rounded border border-line bg-surface px-1.5 py-0.5 text-micro text-content-muted hover:text-content"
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
        <p aria-hidden="true" className="hidden gap-4 border-t border-line-subtle px-4 py-2 text-caption text-content-subtle sm:flex">
          <span>↑↓ to move</span>
          <span>Enter to open</span>
          <span>Esc to close</span>
        </p>
      </RadixDialog.Content>
    </RadixDialog.Portal>
  )
}
