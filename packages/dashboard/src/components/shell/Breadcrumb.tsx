// packages/dashboard/src/components/shell/Breadcrumb.tsx
'use client'

// The trail in the top bar: GeoVision AI / Alerts.
//
// Derived from the pathname against the navigation definition rather than from a
// prop each page passes, so a page cannot disagree with the sidebar about where
// it sits, and a new route cannot ship without a trail.
//
// Only the leading segments are links. The current page is rendered as plain
// text with aria-current, because a link to the page you are already on is a
// dead control that still takes a tab stop.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronRight } from 'lucide-react'

import { ADMIN_ITEMS, NAV_SECTIONS } from './navigation'

export const ROOT_LABEL = 'GeoVision AI'

interface Crumb {
  label: string
  href?: string
}

/** Strip the trailing slash `trailingSlash: true` adds, except on root. */
function normalise(path: string): string {
  return path !== '/' && path.endsWith('/') ? path.slice(0, -1) : path
}

/**
 * The trail for a pathname.
 *
 * Exported for testing: the mapping from URL to trail is the part worth pinning
 * down, and it needs no DOM.
 */
export function crumbsFor(pathname: string | null): Crumb[] {
  const path = normalise(pathname ?? '/')
  const trail: Crumb[] = [{ label: ROOT_LABEL, href: '/dashboard' }]

  // No segment to name: the root itself, or a null pathname during the first
  // client render. Falling through would append titleise('/'), which is the
  // product name again, giving "GeoVision AI / GeoVision AI".
  if (path === '/') return [{ label: ROOT_LABEL }]

  // Admin pages sit under an Administration parent, so the trail reads
  // GeoVision AI / Administration / Users rather than hiding the section.
  if (path.startsWith('/admin')) {
    const isRoot = path === '/admin'
    trail.push({ label: 'Administration', href: isRoot ? undefined : '/admin' })
    if (!isRoot) {
      const item = ADMIN_ITEMS.find((i) => normalise(i.href) === path)
      trail.push({ label: item?.name ?? titleise(path) })
    }
    return trail
  }

  // Everything else is matched against the sidebar, so the label in the trail
  // is the same words as the link that got the user here.
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      // Hash links (e.g. /geovision#map) point at the same page; compare paths.
      if (normalise(item.href.split('#')[0]) === path) {
        // /dashboard *is* the root crumb; a trail of "GeoVision AI / Overview"
        // would be one step of nothing.
        if (path === '/dashboard') return [{ label: ROOT_LABEL }]
        return [...trail, { label: item.name }]
      }
    }
  }

  if (path === '/dashboard') return [{ label: ROOT_LABEL }]
  return [...trail, { label: titleise(path) }]
}

/** Last path segment as words, for a route the navigation does not list. */
function titleise(path: string): string {
  const last = path.split('/').filter(Boolean).pop() ?? ''
  if (!last) return ROOT_LABEL
  const words = last.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export default function Breadcrumb() {
  const crumbs = crumbsFor(usePathname())

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1
          return (
            <li key={`${crumb.label}-${i}`} className="flex min-w-0 items-center gap-1">
              {i > 0 && (
                <ChevronRight
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-content-subtle"
                />
              )}
              {last || !crumb.href ? (
                <span
                  aria-current={last ? 'page' : undefined}
                  className={
                    last
                      ? 'truncate text-sm font-semibold tracking-tight text-content'
                      : 'truncate text-label text-content-muted'
                  }
                >
                  {crumb.label}
                </span>
              ) : (
                <Link
                  href={crumb.href}
                  className="truncate text-label text-content-muted transition-colors duration-gv ease-gv hover:text-content"
                >
                  {crumb.label}
                </Link>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
