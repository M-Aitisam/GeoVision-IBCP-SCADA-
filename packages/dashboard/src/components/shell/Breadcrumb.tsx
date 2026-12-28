// packages/dashboard/src/components/shell/Breadcrumb.tsx
'use client'

// The trail above every page's heading: Home > Admin > Users.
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

import { ADMIN_ITEMS, ADMIN_PAGES, ML_ITEMS, navPath, OFFICER_ITEMS } from './navigation'

export const ROOT_LABEL = 'Home'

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
  // client render. Falling through would name the root twice.
  if (path === '/') return [{ label: ROOT_LABEL }]

  // Field officers have a home of their own, and never leave /officer.
  if (path === '/officer') return [{ label: ROOT_LABEL }]
  if (path.startsWith('/officer/')) {
    const item = OFFICER_ITEMS.find((i) => i.href === path)
    return [{ label: ROOT_LABEL, href: '/officer' }, { label: item?.name ?? titleise(path) }]
  }

  // Admin pages sit under an Admin parent, so the trail reads
  // Home > Admin > Users rather than hiding the section.
  if (path.startsWith('/admin')) {
    const isRoot = path === '/admin'
    trail.push({ label: 'Admin', href: isRoot ? undefined : '/admin' })
    // ML pages: Admin > ML Intelligence > <page>.
    if (path.startsWith('/admin/model-performance')) {
      const isMlRoot = path === '/admin/model-performance'
      trail.push({ label: 'ML Intelligence', href: isMlRoot ? undefined : '/admin/model-performance' })
      if (!isMlRoot) {
        const ml = ML_ITEMS.find((i) => normalise(i.href) === path)
        trail.push({ label: ml?.name ?? titleise(path) })
      }
      return trail
    }
    if (!isRoot) {
      const item = [...ADMIN_PAGES, ...ADMIN_ITEMS].find((i) => normalise(i.href) === path)
      trail.push({ label: item?.name ?? titleise(path) })
    }
    return trail
  }

  // Everything else is matched against the sidebar, so the label in the trail
  // is the same words as the link that got the user here.
  // Plain entries first: several entries open one page with a ?view= or #hash,
  // and the trail should name the page, not whichever variant is listed first.
  const items = ADMIN_ITEMS
  const match =
    items.find((i) => !/[?#]/.test(i.href) && navPath(i.href) === path) ??
    items.find((i) => navPath(i.href) === path)
  if (match) {
    // /dashboard *is* the root crumb.
    if (path === '/dashboard') return [{ label: ROOT_LABEL }]
    return [...trail, { label: match.name }]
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
                      ? 'truncate text-label font-medium text-content'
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
