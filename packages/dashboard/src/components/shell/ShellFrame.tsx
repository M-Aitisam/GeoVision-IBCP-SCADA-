'use client'

// The signed-in frame, shared by AppShell and the field officer's OfficerShell:
// a 56px top bar across the full width, a sidebar that collapses from 240px to
// 56px (a drawer below lg), and the page.
//
// The two shells differ in what they fill it with (menu entries, bell, where
// the logo goes), never in how it looks.
import { m } from 'framer-motion'
import { Leaf, Menu, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import CommandPalette, { OPEN_PALETTE_EVENT } from '@/components/intelligence/CommandPalette'
import { EASE_OUT } from '@/components/motion/MotionProvider'
import ThemeToggle from '@/components/shared/ThemeToggle'
import Button from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { useSidebar } from '@/store/sidebar'
import Breadcrumb from './Breadcrumb'
import { isNavItemActive, type NavItem, type NavSection } from './navigation'
import ProfileMenu from './ProfileMenu'

const EXPANDED_PX = 240
const COLLAPSED_PX = 56

/** A count beside a menu entry, with the words a screen reader needs. */
export interface NavCount {
  count: number
  label: string
}

export interface ShellFrameProps {
  children: ReactNode
  sections: NavSection[]
  /** The sidebar's accessible name. */
  navLabel: string
  homeHref: string
  bell: ReactNode
  /** Counts by menu href; zero is not shown. */
  counts?: Record<string, NavCount>
  /** The address behind an entry, when it carries more than its path. */
  hrefFor?: (item: NavItem) => string
  /** Shown under the menu while the sidebar is expanded. */
  sidebarFooter?: ReactNode
  /** Full-bleed pages (the map) manage their own padding. */
  flush?: boolean
}

function NavList({ sections, collapsed, counts, hrefFor, label }: {
  sections: NavSection[]
  collapsed: boolean
  counts: Record<string, NavCount>
  hrefFor: (item: NavItem) => string
  label: string
}) {
  const pathname = usePathname()
  return (
    <nav aria-label={label} className="h-full overflow-y-auto overflow-x-hidden px-2 py-3">
      {sections.map((section, i) => (
        <div key={section.label} className={cn(i > 0 && 'mt-4')}>
          {collapsed ? (
            i > 0 && <div aria-hidden="true" className="mx-2 mb-3 h-px bg-line" />
          ) : (
            <p className="whitespace-nowrap px-3 pb-1.5 text-micro font-medium uppercase text-content-subtle">{section.label}</p>
          )}
          <ul className="space-y-0.5" aria-label={section.label}>
            {section.items.map((item) => {
              const active = isNavItemActive(item.href, pathname)
              const count = counts[item.href]?.count ?? 0
              return (
                <li key={item.href}>
                  <Link
                    href={hrefFor(item)}
                    title={collapsed ? item.name : item.description}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative flex h-9 items-center gap-3 whitespace-nowrap rounded px-[11px] text-sm transition-colors duration-gv ease-gv',
                      active ? 'bg-brand/10 font-semibold text-brand' : 'text-content-muted hover:bg-surface-sunken hover:text-content'
                    )}
                  >
                    {active && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-brand" />}
                    <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                    <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>{item.name}</span>
                    {count > 0 && (
                      <span
                        className={cn(
                          'gv-numeric rounded-full bg-sev-critical text-content-inverse',
                          collapsed ? 'absolute right-1 top-1 h-2 w-2 overflow-hidden text-transparent' : 'px-1.5 text-micro font-semibold leading-5'
                        )}
                      >
                        {count}
                        <span className="sr-only"> {counts[item.href].label}</span>
                      </span>
                    )}
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
  )
}

function MobileNav({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement | null>(null)
  // Focus moves into the drawer, stays there, and goes back when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLElement>('button, a')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'Tab' || !panel.current) return
      const items = panel.current.querySelectorAll<HTMLElement>('button, a[href]')
      const edge = e.shiftKey ? items[0] : items[items.length - 1]
      if (document.activeElement === edge) {
        e.preventDefault()
        ;(e.shiftKey ? items[items.length - 1] : items[0]).focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [onClose])

  return (
    <div className="fixed inset-0 z-modal lg:hidden">
      <div aria-hidden="true" onClick={onClose} className="gv-overlay absolute inset-0 bg-black/60" data-state="open" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        className="gv-drawer-left absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-line bg-surface shadow-xl"
      >
        <div className="flex h-header shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
          <span className="text-sm font-semibold">GeoVision</span>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close navigation">
            <X className="h-[18px] w-[18px]" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  )
}

export default function ShellFrame({
  children,
  sections,
  navLabel,
  homeHref,
  bell,
  counts = {},
  hrefFor = (item) => item.href,
  sidebarFooter,
  flush,
}: ShellFrameProps) {
  const pathname = usePathname()
  const { collapsed, toggle } = useSidebar()
  // Only the button animates the width; a page arriving with a collapsed
  // sidebar is simply drawn that way.
  const [animate, setAnimate] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const closeMobile = useRef(() => setMobileOpen(false)).current

  // Leaving the drawer open over the destination is the classic mobile-nav bug.
  useEffect(() => setMobileOpen(false), [pathname])

  const nav = (narrow: boolean) => <NavList sections={sections} collapsed={narrow} counts={counts} hrefFor={hrefFor} label={navLabel} />

  return (
    <div className="gv-app relative min-h-screen bg-canvas text-content">
      {/* Parked off the top edge with a transform rather than sr-only: the
          sr-only pair both set `position`, and losing that race would leave a
          visible link in the layout. */}
      <a
        href="#main"
        className="absolute left-3 top-2 z-modal -translate-y-16 rounded bg-brand px-3 py-2 text-label font-medium text-brand-fg transition-transform duration-gv ease-gv focus-visible:translate-y-0 focus-visible:shadow-lg"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-header flex h-header items-center gap-2 border-b border-line bg-surface px-2 sm:gap-3 sm:px-3">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
          <Menu className="h-[18px] w-[18px]" />
        </Button>
        <Link href={homeHref} className="flex items-center gap-2.5 rounded" aria-label="GeoVision home">
          <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand">
            <Leaf className="h-[18px] w-[18px] text-brand-fg" />
          </span>
          <span className="hidden text-base font-bold tracking-tight sm:block">GeoVision</span>
        </Link>

        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
          className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center gap-2 rounded border border-line bg-surface-raised text-sm text-content-subtle transition-colors hover:border-line-strong hover:text-content md:mx-auto md:w-full md:min-w-0 md:max-w-md md:shrink md:justify-start md:px-3"
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="sr-only flex-1 text-left md:not-sr-only md:truncate">Search pages, districts, actions</span>
          <kbd className="hidden shrink-0 rounded border border-line px-1.5 text-micro md:inline">Ctrl K</kbd>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {bell}
          <ThemeToggle />
          <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />
          <ProfileMenu />
        </div>
      </header>

      <div className="flex">
        <m.aside
          initial={false}
          animate={{ width: collapsed ? COLLAPSED_PX : EXPANDED_PX }}
          transition={{ duration: animate ? 0.2 : 0, ease: EASE_OUT }}
          className="sticky top-header hidden h-[calc(100vh-56px)] shrink-0 flex-col overflow-hidden border-r border-line bg-surface lg:flex"
        >
          <div className="min-h-0 flex-1">{nav(collapsed)}</div>
          {!collapsed && sidebarFooter}
          <div className="border-t border-line p-2">
            <button
              type="button"
              onClick={() => {
                setAnimate(true)
                toggle()
              }}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : undefined}
              className="flex h-9 w-full items-center gap-3 whitespace-nowrap rounded px-[11px] text-sm text-content-muted transition-colors hover:bg-surface-sunken hover:text-content"
            >
              {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px] shrink-0" /> : <PanelLeftClose className="h-[18px] w-[18px] shrink-0" />}
              {!collapsed && 'Collapse'}
            </button>
          </div>
        </m.aside>

        {mobileOpen && (
          <MobileNav onClose={closeMobile}>
            <div className="min-h-0 flex-1">{nav(false)}</div>
            {sidebarFooter}
          </MobileNav>
        )}

        {/* Opacity only: a transform here would become the containing block of
            every fixed-position modal, drawer and map pane inside. */}
        <m.main
          id="main"
          tabIndex={-1}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          className={cn('min-w-0 flex-1 focus:outline-none', !flush && 'p-4 lg:p-[32px]')}
        >
          <div className={cn('mx-auto w-full max-w-content', flush ? 'px-4 pt-4' : 'mb-3')}>
            <Breadcrumb />
          </div>
          {children}
        </m.main>
      </div>
      <CommandPalette />
    </div>
  )
}
