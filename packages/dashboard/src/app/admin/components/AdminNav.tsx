// packages/dashboard/src/app/admin/components/AdminNav.tsx
'use client'

// Sub-navigation shared by every /admin page, so the six routes read as one
// section rather than six unrelated screens.
//
// The entries mirror components/shell/navigation.ts ADMIN_ITEMS — one source for
// the sidebar and this strip would be ideal, and it is: this imports from there
// rather than restating the list.
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { ADMIN_ITEMS } from '@/components/shell/navigation'
import { useMyPages } from '@/hooks/usePagePermissions'
import { cn } from '@/lib/cn'
import { pageAllowed, pageKeyForHref } from '@/lib/pagePermissions'
import { roleSatisfies } from '@/lib/roles'

export default function AdminNav({ role }: { role: string | null | undefined }) {
  const pathname = usePathname()
  // Same hierarchy the sidebar uses: a literal includes() left a super_admin
  // matching none of these entries, so every /admin page rendered with an
  // empty sub-navigation.
  // Filtered by the configured page policy as well as the role ladder, so a
  // page hidden from this role does not reappear as a tab here after being
  // removed from the sidebar.
  const { keys: allowedPages } = useMyPages()
  const items = ADMIN_ITEMS.filter(
    (item) =>
      roleSatisfies(role, item.roles) &&
      pageAllowed(role, pageKeyForHref(item.href), allowedPages)
  )

  return (
    <nav aria-label="Administration sections" className="-mx-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 px-1">
        {items.map((item) => {
          // Trailing slashes: next.config.js uses `trailingSlash`, so the live
          // pathname is "/admin/users/" while href is "/admin/users".
          const here = pathname.replace(/\/$/, '') === item.href.replace(/\/$/, '')
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={here ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1.5 text-caption transition-colors duration-gv ease-gv',
                  here
                    ? 'border-brand/40 bg-brand-soft font-semibold text-brand'
                    : 'border-line bg-surface text-content-muted hover:border-line-strong hover:text-content'
                )}
              >
                <item.icon className="h-3.5 w-3.5" aria-hidden="true" />
                {item.name}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
