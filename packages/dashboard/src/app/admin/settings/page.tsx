// packages/dashboard/src/app/admin/settings/page.tsx
'use client'

// Feature 1 — which pages each role can see.
//
// A matrix: one row per page key, one column per configurable role. The server
// is the authority (GET/PUT /admin/settings/role-pages, require_super_admin);
// this page edits a copy and saves the whole matrix, because a partial save
// against a stale view would reinstate whatever this tab last saw.
//
// super_admin has no column. That tier must reach everything, including this
// page — if it were configurable, one save could remove the only route back.
// The server refuses a super_admin column outright rather than ignoring it.
//
// Field officers have a dashboard of their own, so their column applies to the
// "Field officer" group only and every other cell in it is a dash.
//
// Four of the rows are sidebar-only (the District Map, Satellite,
// Data Pipeline and System Status entries, which all open a view inside
// /geovision). Hiding one removes the shortcut from the sidebar; it cannot be
// route-guarded, because there is no separate route to guard, and splitting
// /geovision into four pages to make a toggle look tidier would rebuild a
// working page. The row says so, so nobody mistakes it for a hard gate.
import { Fragment, useEffect, useMemo, useState } from 'react'
import { RotateCcw, Save } from 'lucide-react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useRolePages, useSaveRolePages } from '@/hooks/usePagePermissions'
import { pageExistsFor, RETIRED_PAGE_KEYS } from '@/lib/pagePermissions'
import { roleLabel } from '@/lib/roles'
import type { PageKeyDef, PageMatrix } from '@/lib/pagePermissions'
import { apiErrorMessage } from '@/utils/axios'
import AdminPage from '../components/AdminPage'

export default function SettingsPage() {
  return (
    <ProtectedRoute roles={['super_admin']}>
      <AdminPage title="Settings" description="Which pages each role can see.">
        <RolePagesEditor />
      </AdminPage>
    </ProtectedRoute>
  )
}

/** Deep copy, so editing a cell cannot mutate the fetched query cache. */
function cloneMatrix(matrix: PageMatrix): PageMatrix {
  return Object.fromEntries(
    Object.entries(matrix).map(([role, pages]) => [role, { ...pages }])
  )
}

function sameMatrix(a: PageMatrix, b: PageMatrix): boolean {
  return Object.keys(a).every((role) =>
    Object.keys(a[role]).every((key) => a[role][key] === b[role]?.[key])
  )
}

function RolePagesEditor() {
  const { data, isPending, isError, error, refetch } = useRolePages()
  const save = useSaveRolePages()
  const toast = useToast()

  const [draft, setDraft] = useState<PageMatrix | null>(null)

  // Adopt the server's matrix once, and again whenever a save returns a new
  // one. Keyed on the fetched object so a background refetch that changes
  // nothing does not discard edits in progress.
  useEffect(() => {
    if (data) setDraft(cloneMatrix(data.permissions))
  }, [data])

  const dirty = useMemo(
    () => Boolean(data && draft && !sameMatrix(draft, data.permissions)),
    [data, draft]
  )
  const atDefaults = useMemo(
    () => Boolean(data && draft && sameMatrix(draft, data.defaults)),
    [data, draft]
  )

  const grouped = useMemo(() => {
    if (!data) return []
    const order: string[] = []
    const byGroup = new Map<string, PageKeyDef[]>()
    // Pages retired from the UI are not offered: a toggle for a page nobody
    // can open would only confuse. Their stored values are left untouched.
    for (const page of data.pages) {
      if (RETIRED_PAGE_KEYS.has(page.key)) continue
      if (!byGroup.has(page.group)) {
        byGroup.set(page.group, [])
        order.push(page.group)
      }
      byGroup.get(page.group)!.push(page)
    }
    return order.map((group) => ({ group, pages: byGroup.get(group)! }))
  }, [data])

  if (isPending) {
    return (
      <Panel>
        <PanelHeader title="Role page access" />
        <PanelBody>
          <PanelLoading rows={6} />
        </PanelBody>
      </Panel>
    )
  }

  if (isError || !data || !draft) {
    return (
      <Panel>
        <PanelBody>
          <ErrorState
            title="Could not load the page policy"
            message={apiErrorMessage(error, 'The settings could not be read.')}
            onRetry={() => void refetch()}
          />
        </PanelBody>
      </Panel>
    )
  }

  const toggle = (role: string, key: string) =>
    setDraft((current) =>
      current
        ? { ...current, [role]: { ...current[role], [key]: !current[role][key] } }
        : current
    )

  const onSave = () => {
    save.mutate(draft, {
      onSuccess: (updated) => {
        setDraft(cloneMatrix(updated.permissions))
        toast.success('Page access saved', 'The change applies to new page loads.')
      },
      onError: (err) =>
        toast.error(
          'Could not save the page policy',
          apiErrorMessage(err, 'The change was not applied.')
        ),
    })
  }

  return (
    <>
      <Panel>
        <PanelHeader
          title="Role page access"
          subtitle={<span role="note">{grouped.reduce((n, g) => n + g.pages.length, 0)} pages × {data.roles.length} roles. Changes apply immediately.</span>}
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDraft(cloneMatrix(data.defaults))}
                // Nothing to restore when the draft already is the defaults.
                disabled={atDefaults || save.isPending}
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Reset to defaults
              </Button>
              <Button size="sm" onClick={onSave} loading={save.isPending} disabled={!dirty}>
                {!save.isPending && <Save className="h-4 w-4" aria-hidden="true" />}
                Save changes
              </Button>
            </>
          }
        />
        <PanelBody className="overflow-x-auto p-0">
          <table className="w-full min-w-max border-collapse text-sm">
            <caption className="sr-only">
              Pages by role. A checked box means the role may see the page.
            </caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="px-4 py-2 text-left text-label font-semibold uppercase tracking-wider text-content-muted">
                  Page
                </th>
                {data.roles.map((role) => (
                  <th
                    key={role}
                    scope="col"
                    className="px-4 py-2 text-center text-label font-semibold uppercase tracking-wider text-content-muted"
                  >
                    {roleLabel(role)}
                  </th>
                ))}
                <th scope="col" className="px-4 py-2 text-center text-label font-semibold uppercase tracking-wider text-content-subtle">
                  {roleLabel('super_admin')}
                </th>
              </tr>
            </thead>
            <tbody>
              {grouped.map(({ group, pages }) => (
                <Fragment key={group}>
                  <tr className="bg-surface-sunken">
                    <th
                      scope="colgroup"
                      colSpan={data.roles.length + 2}
                      className="px-4 py-1.5 text-left text-micro font-semibold uppercase tracking-widest text-content-subtle"
                    >
                      {group}
                    </th>
                  </tr>
                  {pages.map((page) => (
                    <tr key={page.key} className="border-b border-line-subtle last:border-0">
                      <th scope="row" className="px-4 py-2 text-left font-normal">
                        <span className="text-content">{page.label}</span>
                        {page.kind === 'sidebar' && (
                          <Badge className="ml-2" tone="neutral">
                            sidebar only
                          </Badge>
                        )}
                      </th>
                      {data.roles.map((role) => (
                        <td key={role} className="px-4 py-2 text-center">
                          {pageExistsFor(role, page) ? (
                            <input
                              type="checkbox"
                              checked={draft[role][page.key]}
                              onChange={() => toggle(role, page.key)}
                              disabled={save.isPending}
                              className="h-4 w-4 cursor-pointer accent-brand disabled:cursor-not-allowed"
                              aria-label={`${page.label} visible to ${role}`}
                            />
                          ) : (
                            <span className="text-content-subtle" title={`Not part of the ${roleLabel(role)} dashboard`}>–</span>
                          )}
                        </td>
                      ))}
                      <td className="px-4 py-2 text-center">
                        {/* Rendered, checked and disabled rather than left
                            blank: the column exists so it is obvious that
                            super_admin is not merely defaulted to everything
                            but cannot be changed. */}
                        <input
                          type="checkbox"
                          checked
                          disabled
                          readOnly
                          className="h-4 w-4 cursor-not-allowed opacity-50"
                          aria-label={`${page.label} is always visible to super_admin`}
                        />
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </PanelBody>
      </Panel>
    </>
  )
}
