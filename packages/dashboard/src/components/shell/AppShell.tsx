// packages/dashboard/src/components/shell/AppShell.tsx
'use client'

// The signed-in application frame: a persistent left rail, a thin top bar, and
// a scrolling content region.
//
// The rail is vertical rather than a top nav because the primary surface is a
// map. Horizontal space is worth more than vertical space to a marketing page;
// for a full-bleed map the reverse is true, and a 56px top bar plus a 240px
// rail leaves the map the whole remaining rectangle.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState, type ReactNode } from 'react'
import { Leaf, LogOut, Menu, Search, X } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useMyPages } from '@/hooks/usePagePermissions'
import { useReportNotifications } from '@/hooks/useReportWorkflow'
import { cn } from '@/lib/cn'
import ThemeToggle from '@/components/shared/ThemeToggle'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import CommandPalette, { OPEN_PALETTE_EVENT } from '@/components/intelligence/CommandPalette'
import IntelligenceDrawer from '@/components/intelligence/IntelligenceDrawer'
import Breadcrumb from './Breadcrumb'
import NotificationBell from './NotificationBell'
import { isNavItemActive, visibleSections } from './navigation'

export interface AppShellProps {
  children: ReactNode
  /** Page title shown in the top bar. */
  title?: string
  /** Right-aligned page-level controls. */
  actions?: ReactNode
  /** Full-bleed pages (the map) manage their own scrolling and padding. */
  flush?: boolean
}

export default function AppShell({ children, title, actions, flush }: AppShellProps) {
  const { user, logout } = useAuth()
  const pathname = usePathname()
  const [mobileOpen, setMobileOpen] = useState(false)

  // The sidebar is the first place a configured restriction shows: a page
  // hidden from this role is simply not listed. The route guard is what
  // handles someone typing the URL anyway.
  const { keys: allowedPages } = useMyPages()
  const sections = visibleSections(user?.role, allowedPages)
  // Reports waiting for this reviewer; the same polled answer the bell shows.
  const pending = useReportNotifications(Boolean(user)).data?.pending ?? 0

  // Close the mobile drawer on navigation; leaving it open over the destination
  // is the classic mobile-nav bug.
  useEffect(() => {
    setMobileOpen(false)
  }, [pathname])

  // Escape closes the drawer, as expected of anything modal.
  useEffect(() => {
    if (!mobileOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mobileOpen])

  const isActive = (href: string) => isNavItemActive(href, pathname)

  const rail = (
    <nav aria-label="Primary" className="h-full overflow-y-auto px-3 py-4">
      <ul className="space-y-1">
        {sections.flatMap((section) => section.items).map((item) => {
          const active = isActive(item.href)
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                title={item.description}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 rounded-r border-l-[3px] px-3 py-2.5 text-sm transition-colors duration-gv ease-gv',
                  active
                    ? 'border-brand bg-brand/10 font-semibold text-brand'
                    : 'border-transparent text-content-muted hover:bg-surface-sunken hover:text-content'
                )}
              >
                <item.icon className="h-[1.125rem] w-[1.125rem] shrink-0" aria-hidden="true" />
                <span className="flex-1 truncate">{item.name}</span>
                {item.href === '/admin/field-reports' && pending > 0 && (
                  <span className="gv-numeric rounded-full bg-sev-critical px-1.5 text-micro font-semibold leading-5 text-white">
                    {pending}
                    <span className="sr-only"> waiting for you</span>
                  </span>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )

  return (
    // No texture on the frame itself. A grid stretched behind the entire app
    // reads as an empty screen with a pattern on it — the eye registers the
    // repetition, not the content. Texture now belongs to specific surfaces
    // that earn it (the dashboard hero, empty states), where it has edges and
    // reads as deliberate.
    <div className="gv-app relative flex min-h-screen bg-canvas text-content">
      {/* Keyboard users land here first; without it the only way past 40-odd
          rail links is to tab through all of them on every page.
          Parked off the top edge with a transform rather than `sr-only` +
          `focus:not-sr-only`: those two both set `position`, so which one wins
          depends on Tailwind's utility ordering, and losing that race puts a
          visible link in the layout on every page. A transform cannot collide
          with anything. */}
      <a
        href="#main"
        className="absolute left-3 top-3 z-modal -translate-y-16 rounded bg-brand px-3 py-2 text-label font-medium text-brand-fg shadow-lg transition-transform duration-gv ease-gv focus-visible:translate-y-0"
      >
        Skip to content
      </a>

      {/* Desktop rail */}
      <aside className="sticky top-0 z-drawer hidden h-screen w-sidebar shrink-0 flex-col border-r border-line bg-surface lg:flex">
        <Link href="/" className="flex h-header shrink-0 items-center gap-2.5 border-b border-line px-4">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand to-accent shadow-sm"
          >
            <Leaf className="h-4 w-4 text-white" />
          </span>
          <span className="text-base font-bold tracking-tight">GeoVision</span>
        </Link>
        <div className="min-h-0 flex-1">{rail}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-drawer lg:hidden">
          <button
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="gv-overlay absolute inset-0 bg-black/60"
            data-state="open"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="gv-drawer-left absolute inset-y-0 left-0 flex w-sidebar flex-col border-r border-line bg-surface shadow-lg"
          >
            <div className="flex h-header shrink-0 items-center justify-between border-b border-line px-3">
              <span className="text-sm font-semibold">GeoVision</span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1">{rail}</div>
          </div>
        </div>
      )}

      {/* Content column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-header flex h-header shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
          >
            <Menu className="h-4 w-4" />
          </Button>

          {/* The trail replaces the bare page title: it names the page *and*
              where it sits, and it is derived from the route rather than from
              the `title` prop, so it cannot disagree with the sidebar. `title`
              is still honoured for the document heading below. */}
          <Breadcrumb />
          {title && <h1 className="sr-only">{title}</h1>}

          <div className="ml-auto flex items-center gap-1.5">
            {/* Global search / command palette (Ctrl+K). */}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
              aria-label="Search districts, events, alerts and pages (Ctrl+K)"
              className="flex h-8 items-center gap-2 rounded border border-line bg-surface-raised px-2 text-caption text-content-subtle transition-colors hover:border-line-strong hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand md:w-56"
            >
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden flex-1 truncate whitespace-nowrap text-left md:inline">Search district, event…</span>
              <kbd className="hidden shrink-0 whitespace-nowrap rounded border border-line px-1 text-micro md:inline">Ctrl K</kbd>
            </button>
            {actions}
            {actions && <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />}
            <NotificationBell />
            <ThemeToggle />
            {user && (
              <>
                {/* A rule, so the account cluster reads as one group rather than
                    as two more buttons in the same row of controls. */}
                <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />
                <div className="hidden items-center gap-2 sm:flex">
                  {/* Initials stand in for an avatar; the API exposes no image. */}
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-[10px] font-semibold uppercase text-content-muted ring-1 ring-inset ring-line"
                  >
                    {(user.full_name || user.username).slice(0, 2)}
                  </span>
                  <span className="min-w-0 leading-tight">
                    <span className="block max-w-[12rem] truncate text-label font-medium text-content">
                      {user.full_name || user.username}
                    </span>
                    {/* Role is shown, not merely enforced: an operator should be
                        able to tell at a glance why a control is missing. */}
                    <span className="block text-micro uppercase tracking-wider text-content-subtle">
                      {user.role}
                      {user.team ? ` · ${user.team}` : ''}
                    </span>
                  </span>
                </div>
                {/* The badge carries the role on narrow viewports, where the
                    text block above is hidden. */}
                <Badge tone="brand" className="sm:hidden">
                  {user.role}
                </Badge>
                <Button variant="ghost" size="icon" onClick={logout} aria-label="Sign out">
                  <LogOut className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
        </header>

        <main id="main" className={cn('min-w-0 flex-1', flush ? '' : 'p-4 lg:p-6')}>
          {children}
        </main>
        {/* Mounted once per page: the drawer any module can open, and Ctrl+K. */}
        <IntelligenceDrawer />
        <CommandPalette />
      </div>
    </div>
  )
}
