// packages/dashboard/src/components/officer/OfficerShell.tsx
'use client'

// The field officer's frame: its own sidebar, never the national one.
//
// Deliberately simpler than AppShell: a fixed labelled rail on desktop (an
// icon strip saves space an officer on a laptop in the field does not need),
// a drawer on phones and tablets, and the assigned district always in view.
// Access is enforced by the API (field officers are confined to /officer);
// ProtectedRoute here only keeps other roles off pages that would 403.
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useState, type ReactNode } from 'react'
import {
  Bell,
  ClipboardCheck,
  ClipboardList,
  CloudSun,
  Compass,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPin,
  Menu,
  Satellite,
  Siren,
  UserRound,
  Waves,
  X,
  Sprout,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import ThemeToggle from '@/components/shared/ThemeToggle'
import Button from '@/components/ui/Button'
import { useAuth } from '@/context/AuthContext'
import { useOfficerAlerts, useOfficerProfile } from '@/hooks/useOfficer'
import { cn } from '@/lib/cn'
import { districtName, pickDistrict } from '@/lib/officer'
import { FIELD_OFFICER } from '@/lib/roles'

export interface OfficerNavItem {
  name: string
  href: string
  icon: LucideIcon
}

export const OFFICER_NAV: OfficerNavItem[] = [
  { name: 'Overview', href: '/officer', icon: LayoutDashboard },
  { name: 'My District', href: '/officer/district', icon: MapPin },
  { name: 'Risk Map', href: '/officer/map', icon: MapIcon },
  { name: 'Explore My District', href: '/officer/explore', icon: Compass },
  { name: 'My Inspections', href: '/officer/inspections', icon: ClipboardCheck },
  { name: 'Drought Monitoring', href: '/officer/drought', icon: CloudSun },
  { name: 'Flood Monitoring', href: '/officer/flood', icon: Waves },
  { name: 'Agricultural Stress', href: '/officer/agriculture', icon: Sprout },
  { name: 'Field Reports', href: '/officer/reports', icon: ClipboardList },
  { name: 'Incident Reporting', href: '/officer/incidents', icon: Siren },
  { name: 'Alerts', href: '/officer/alerts', icon: Bell },
  { name: 'My Profile', href: '/officer/profile', icon: UserRound },
]

function normalise(path: string | null): string {
  if (!path) return ''
  return path !== '/' && path.endsWith('/') ? path.slice(0, -1) : path
}

/** The district this page shows, from ?region= when it is one of the officer's. */
export function useSelectedDistrict() {
  const profile = useOfficerProfile()
  const search = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const districts = profile.data?.districts ?? []
  const regionId = pickDistrict(
    districts.map((d) => d.region_id),
    search.get('region')
  )
  const select = (id: string) => {
    const params = new URLSearchParams(search.toString())
    params.set('region', id)
    router.replace(`${pathname}?${params.toString()}`)
  }
  return {
    profile,
    districts,
    regionId,
    district: districts.find((d) => d.region_id === regionId) ?? null,
    select,
  }
}

function DistrictSwitcher() {
  const { districts, regionId, select } = useSelectedDistrict()
  if (districts.length < 2) return null
  return (
    <label className="flex items-center gap-2 text-caption text-content-muted">
      <span className="hidden sm:inline">District</span>
      <select
        value={regionId ?? ''}
        onChange={(e) => select(e.target.value)}
        className="gv-select h-8 rounded border border-line bg-surface-raised px-2 pr-7 text-caption text-content"
        aria-label="Choose district"
      >
        {districts.map((d) => (
          <option key={d.region_id} value={d.region_id}>
            {districtName(d)}
          </option>
        ))}
      </select>
    </label>
  )
}

function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = normalise(usePathname())
  const search = useSearchParams()
  const { logout } = useAuth()
  const alerts = useOfficerAlerts('open')
  const unread = alerts.data?.unread ?? 0
  const region = search.get('region')

  return (
    <nav aria-label="Field officer" className="flex h-full flex-col">
      <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
        {OFFICER_NAV.map((item) => {
          const active = pathname === item.href
          // Keep the chosen district when moving between pages.
          const href = region && item.href !== '/officer/profile' ? `${item.href}?region=${encodeURIComponent(region)}` : item.href
          return (
            <li key={item.href}>
              <Link
                href={href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex items-center gap-3 rounded px-3 py-2 text-label transition-colors duration-gv ease-gv',
                  active
                    ? 'bg-brand/10 font-medium text-brand'
                    : 'text-content-muted hover:bg-surface-sunken hover:text-content'
                )}
              >
                {active && (
                  <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-brand" />
                )}
                <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1 truncate">{item.name}</span>
                {item.href === '/officer/alerts' && unread > 0 && (
                  <span className="gv-numeric rounded-full bg-sev-high px-1.5 text-micro font-semibold text-white">
                    {unread}
                    <span className="sr-only"> unread</span>
                  </span>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
      <div className="border-t border-line p-2">
        <button
          type="button"
          onClick={logout}
          className="flex w-full items-center gap-3 rounded px-3 py-2 text-label text-content-muted transition-colors duration-gv hover:bg-surface-sunken hover:text-content"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          Logout
        </button>
      </div>
    </nav>
  )
}

function Brand() {
  const profile = useOfficerProfile()
  const districts = profile.data?.districts ?? []
  return (
    <div className="border-b border-line px-4 py-3">
      <Link href="/officer" className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-gradient-to-br from-brand to-accent ring-1 ring-inset ring-white/15"
        >
          <Satellite className="h-4 w-4 text-white" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold leading-tight">GeoVision AI</span>
          <span className="block text-micro uppercase tracking-wider text-content-subtle">Field officer</span>
        </span>
      </Link>
      <p className="mt-3 truncate text-caption text-content-muted" title={districts.map(districtName).join(', ')}>
        <MapPin className="mr-1 inline h-3 w-3 text-brand" aria-hidden="true" />
        {profile.isLoading
          ? 'Loading assignment…'
          : districts.length
            ? districts.map(districtName).join(', ')
            : 'No district assigned'}
      </p>
    </div>
  )
}

function Frame({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  const { user } = useAuth()
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="flex min-h-screen bg-canvas text-content">
      <a
        href="#officer-main"
        className="absolute left-3 top-3 z-modal -translate-y-16 rounded bg-brand px-3 py-2 text-label font-medium text-brand-fg focus-visible:translate-y-0"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line bg-surface lg:flex">
        <Brand />
        <div className="min-h-0 flex-1">
          <Rail />
        </div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-drawer lg:hidden">
          <button
            aria-label="Close navigation"
            onClick={() => setOpen(false)}
            data-state="open"
            className="gv-overlay absolute inset-0 bg-black/60"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="gv-drawer-left absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-line bg-surface shadow-lg"
          >
            <div className="flex items-start justify-between">
              <div className="min-w-0 flex-1">
                <Brand />
              </div>
              <Button variant="ghost" size="icon" className="m-2" onClick={() => setOpen(false)} aria-label="Close navigation">
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              <Rail onNavigate={() => setOpen(false)} />
            </div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-header flex h-header shrink-0 items-center gap-3 border-b border-line bg-surface/90 px-3 backdrop-blur sm:px-4">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu className="h-4 w-4" />
          </Button>
          <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
          <div className="ml-auto flex items-center gap-2">
            <DistrictSwitcher />
            {actions}
            <ThemeToggle />
            {user && (
              <span className="hidden max-w-[10rem] truncate text-caption text-content-muted md:inline">
                {user.full_name || user.username}
              </span>
            )}
          </div>
        </header>
        <main id="officer-main" className="min-w-0 flex-1 p-3 sm:p-5">
          {children}
        </main>
      </div>
    </div>
  )
}

export default function OfficerShell(props: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <ProtectedRoute roles={[FIELD_OFFICER]}>
      {/* useSearchParams under static export needs a Suspense boundary. */}
      <Suspense fallback={null}>
        <Frame {...props} />
      </Suspense>
    </ProtectedRoute>
  )
}
