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
import { Leaf, LogOut, Menu, PanelLeftClose, PanelLeft, Search, X } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useMyPages } from '@/hooks/usePagePermissions'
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
  // The rail rests as an icon strip and opens when the pointer is over it.
  //
  // `pinnedOpen` is the explicit choice made with the button at its foot, and it
  // wins: someone who pinned it open does not want it closing when the pointer
  // leaves. `hovered` is the transient state. The reserved width in the layout
  // follows `pinnedOpen` alone, so the opened rail floats over the content
  // instead of reflowing the whole page every time the pointer crosses it.
  // Open by default: the menu is short, and labels read better than icons.
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [hovered, setHovered] = useState(false)
  const expanded = pinnedOpen || hovered
  const [mobileOpen, setMobileOpen] = useState(false)

  // The sidebar is the first place a configured restriction shows: a page
  // hidden from this role is simply not listed. The route guard is what
  // handles someone typing the URL anyway.
  const { keys: allowedPages } = useMyPages()
  const sections = visibleSections(user?.role, allowedPages)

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
    <nav aria-label="Primary" className="flex h-full flex-col gap-3 overflow-y-auto py-3">
      {sections.map((section, i) => (
        <div key={section.label}>
          {/* A fading hairline between groups. Collapsed, the labels are gone
              and the rule is the only thing still separating the groups, so it
              is drawn in both states. */}
          {i > 0 && <div className="gv-rule mx-3 mb-2.5" aria-hidden="true" />}
          {expanded && (
            <p className="px-4 pb-2 text-micro font-semibold uppercase tracking-wider text-content-subtle">
              {section.label}
            </p>
          )}
          <ul className="space-y-0.5 px-2">
            {section.items.map((item) => {
              const active = isActive(item.href)
              return (
                <li key={item.name}>
                  <Link
                    href={item.href}
                    // The description doubles as the tooltip while the rail is an icon strip, so
                    // an icon-only rail is still identifiable.
                    title={expanded ? item.description : item.name + ' - ' + item.description}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group relative flex items-center gap-3 rounded px-3 py-2 text-sm transition-colors duration-gv ease-gv',
                      active
                        ? 'bg-brand/10 font-semibold text-brand'
                        : 'text-content-muted hover:bg-surface-sunken hover:text-content',
                      !expanded && 'justify-center px-0'
                    )}
                  >
                    {/* Active marker on the rail edge, legible even collapsed. */}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-brand"
                      />
                    )}
                    <item.icon className="h-[1.125rem] w-[1.125rem] shrink-0" aria-hidden="true" />
                    {expanded && <span className="truncate">{item.name}</span>}
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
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

      {/* Desktop rail.
          The <aside> reserves the resting width; the panel inside it is the
          thing that grows. Separating the two is what lets the opened rail
          float over the content rather than pushing every page sideways each
          time the pointer crosses it.
          Focus opens it too: a rail that only responds to hover is unusable
          with a keyboard, where the labels would never appear at all. */}
      <aside
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocusCapture={() => setHovered(true)}
        onBlurCapture={(e) => {
          // Only close once focus has actually left the rail, not while it is
          // moving between two links inside it.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHovered(false)
        }}
        className={cn(
          // Above the header (z-header) so the opened panel is not clipped by it.
          'sticky top-0 z-drawer hidden h-screen shrink-0 lg:block',
          pinnedOpen ? 'w-sidebar' : 'w-sidebar-collapsed'
        )}
      >
        <div
          className={cn(
            'absolute inset-y-0 left-0 flex flex-col overflow-hidden border-r border-line bg-surface',
            'transition-[width] duration-gv ease-gv',
            expanded ? 'w-sidebar' : 'w-sidebar-collapsed',
            // The shadow appears only while it is genuinely overhanging the
            // content, so a pinned-open rail stays flat against the page.
            !pinnedOpen && hovered && 'shadow-lg'
          )}
        >
        <div
          className={cn(
            'flex h-header shrink-0 items-center gap-2 border-b border-line px-3',
            !expanded && 'justify-center px-0'
          )}
        >
          <Link href="/" className="flex items-center gap-2.5 overflow-hidden">
            {/* The mark reads as an instrument badge rather than a flat initial
                tile: a hairline ring and the accent-to-brand sweep tie it to the
                hero, and the brackets are the same registration motif the
                landing page uses. */}
            <span
              aria-hidden="true"
              className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand to-accent shadow-sm"
            >
              <Leaf className="h-4 w-4 text-white" />
            </span>
            {expanded && (
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold leading-tight tracking-tight">
                  GeoVision
                </span>
                <span className="block truncate text-micro text-content-subtle">
                  Drought monitoring
                </span>
              </span>
            )}
          </Link>
        </div>

        <div className="min-h-0 flex-1">{rail}</div>

        <div className="shrink-0 border-t border-line p-2">
          {/* Pins the rail open so it stops closing when the pointer leaves.
              Kept because hover is not available on a touch screen, where this
              button is the only way to read the labels. */}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setPinnedOpen((p) => !p)}
            aria-pressed={pinnedOpen}
            aria-label={pinnedOpen ? 'Unpin sidebar' : 'Keep sidebar open'}
            className="w-full justify-center"
          >
            {pinnedOpen ? (
              <>
                <PanelLeftClose className="h-4 w-4" />
                <span>Unpin</span>
              </>
            ) : expanded ? (
              <>
                <PanelLeft className="h-4 w-4" />
                <span>Keep open</span>
              </>
            ) : (
              <PanelLeft className="h-4 w-4" />
            )}
          </Button>
        </div>
        </div>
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
        <header className="sticky top-0 z-header flex h-header shrink-0 items-center gap-3 border-b border-line bg-surface/90 px-3 backdrop-blur">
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
