// packages/dashboard/src/app/admin/audit-logs/page.tsx
'use client'

// F7 — audit log viewer.
//
// Reads GET /intelligence/audit-logs, which serves `gv_audit_logs`. That table
// has been written since the intelligence layer shipped but was never exposed,
// which is why this page did not exist before.
//
// Admin only, matching the server (require_admin): the log names who did what,
// and reading a colleague's actions is a different privilege from running a
// pipeline.
//
// Paging is server-side, not client-side. The log grows without bound, so
// filtering a downloaded page would hide matching entries — the exact failure the
// Alert Center's filters avoid for the same reason. The filter dropdowns are
// populated from the distinct values the endpoint reports, so they offer what the
// data actually contains rather than a hardcoded list that drifts.
import { useState } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import FilterBar from '@/components/ui/FilterBar'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAuditLogs } from '@/hooks/useOperations'
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'
import { formatDateTime } from '@/lib/dateRange'
import { useUrlState } from '@/lib/urlState'
import { apiErrorMessage } from '@/utils/axios'
import AdminNav from '../components/AdminNav'

const PAGE = 100

// Mirrored into the query string, so "everything this actor did last week" is a
// link a colleague can open. The page offset is not: it is a position in a log
// that grows, and a shared link to "page 3" would point somewhere else tomorrow.
const DEFAULT_FILTERS = { actor: '', action: '', since: '', until: '' }

/** Action families, so "everything the alert engine did" is one selection. */
function families(actions: string[]): string[] {
  return Array.from(
    new Set(actions.map((a) => (a.includes('.') ? `${a.split('.')[0]}.` : a)))
  ).sort()
}

function AuditLogs() {
  const { user } = useAuth()
  const toast = useToast()

  const [filters, setFilters] = useUrlState(DEFAULT_FILTERS)
  const { actor, action, since, until } = filters
  const [offset, setOffset] = useState(0)

  const query = { actor, action, since, until, limit: PAGE, offset }
  const logs = useAuditLogs(query, true)

  function change(patch: Partial<typeof DEFAULT_FILTERS>) {
    // Any filter change invalidates the current page position.
    setFilters(patch)
    setOffset(0)
  }

  const entries = logs.data?.entries ?? []
  const total = logs.data?.total ?? 0
  const shownFrom = total === 0 ? 0 : offset + 1
  const shownTo = offset + entries.length

  function exportCsv() {
    if (entries.length === 0) {
      toast.info('Nothing to export.', 'No entry matches the current filters.')
      return
    }
    const csv = toCsv(entries, [
      { header: 'occurred_at', value: (e) => e.occurred_at },
      { header: 'actor', value: (e) => e.actor },
      { header: 'actor_role', value: (e) => e.actor_role },
      { header: 'action', value: (e) => e.action },
      { header: 'entity_type', value: (e) => e.entity_type },
      { header: 'entity_id', value: (e) => e.entity_id },
      { header: 'outcome', value: (e) => e.outcome },
      { header: 'detail', value: (e) => (e.detail ? JSON.stringify(e.detail) : '') },
    ])
    // Named for the page that was exported, so two exports are not confused.
    downloadCsv(csvFileName(`audit-logs-${offset}-${shownTo}`), csv)
    toast.success(`Exported ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}.`)
  }

  return (
    <AppShell title="Audit logs">
      <PageBody>
        <AdminNav role={user?.role} />

        <FilterBar
          actions={
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={!actor && !action && !since && !until}
                onClick={() => change(DEFAULT_FILTERS)}
              >
                Clear filters
              </Button>
              <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!logs.data}>
                Export this page
              </Button>
            </>
          }
          summary={
            <>
              {logs.data
                ? total === 0
                  ? 'No matching entries'
                  : `Showing ${shownFrom}–${shownTo} of ${total.toLocaleString('en-US')}`
                : 'Loading…'}
              {logs.isFetching ? ' · refreshing…' : ''}
            </>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Actor">
              {({ id }) => (
                <Select
                  id={id}
                  value={actor}
                  onChange={(e) => change({ actor: e.target.value })}
                >
                  <option value="">Anyone</option>
                  {(logs.data?.actors ?? []).map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Action" hint="Matches by prefix, so a family selects all of it.">
              {({ id, describedBy }) => (
                <Select
                  id={id}
                  aria-describedby={describedBy}
                  value={action}
                  onChange={(e) => change({ action: e.target.value })}
                >
                  <option value="">All actions</option>
                  {families(logs.data?.actions ?? []).map((f) => (
                    <option key={f} value={f}>
                      {f}*
                    </option>
                  ))}
                  {(logs.data?.actions ?? []).map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="From">
              {({ id }) => (
                <Input
                  id={id}
                  type="date"
                  value={since}
                  max={until || undefined}
                  onChange={(e) => change({ since: e.target.value })}
                />
              )}
            </Field>
            <Field label="To">
              {({ id }) => (
                <Input
                  id={id}
                  type="date"
                  value={until}
                  min={since || undefined}
                  onChange={(e) => change({ until: e.target.value })}
                />
              )}
            </Field>
          </div>
        </FilterBar>

        <Panel flush>
          <PanelHeader
            title="Recorded actions"
            subtitle="Newest first. Written by the backend, not the browser."
          />
          {logs.isLoading ? (
            <PanelLoading rows={6} />
          ) : logs.isError ? (
            <ErrorState
              title="Unable to load the audit log."
              message={apiErrorMessage(logs.error)}
              onRetry={() => logs.refetch()}
            />
          ) : entries.length === 0 ? (
            <EmptyState
              title="No entries match these filters."
              description="Entries are written when an operator acknowledges an alert, moves it through its lifecycle, runs a cycle, computes drought scores, reviews a field report or changes a user's role."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[52rem] text-left text-caption">
                <caption className="sr-only">Audit log entries, newest first</caption>
                <thead>
                  <tr className="border-b border-line text-micro uppercase tracking-wider text-content-subtle">
                    <th scope="col" className="px-3 py-1.5">When</th>
                    <th scope="col" className="px-3 py-1.5">Actor</th>
                    <th scope="col" className="px-3 py-1.5">Action</th>
                    <th scope="col" className="px-3 py-1.5">Resource</th>
                    <th scope="col" className="px-3 py-1.5">Outcome</th>
                    <th scope="col" className="px-3 py-1.5">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr key={e.id} className="border-b border-line-subtle align-top">
                      <td className="whitespace-nowrap px-3 py-1.5 text-content">
                        {formatDateTime(e.occurred_at)}
                      </td>
                      <td className="px-3 py-1.5">
                        <span className="font-medium text-content">{e.actor ?? 'system'}</span>
                        {e.actor_role && (
                          <span className="block text-micro text-content-subtle">
                            {e.actor_role}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5">
                        {e.action === 'user.deleted' && (
                          // Permanent deletions are the one record of an
                          // account that no longer exists; label them plainly.
                          <span className="mb-0.5 block w-fit rounded-sm bg-sev-critical-soft px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wide text-sev-critical">
                            User deleted
                          </span>
                        )}
                        <code className="text-micro text-content">{e.action}</code>
                      </td>
                      <td className="px-3 py-1.5 text-content-muted">
                        {e.entity_type ?? '—'}
                        {e.entity_id && (
                          <span className="gv-numeric block text-micro text-content-subtle">
                            {e.entity_id}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5">
                        <SeverityBadge
                          level={e.outcome === 'success' ? 'NORMAL' : 'SEVERE'}
                          label={e.outcome}
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        {e.detail ? (
                          // An open dict on the backend, rendered generically
                          // rather than assuming a shape that varies by action.
                          <dl className="space-y-0.5">
                            {Object.entries(e.detail)
                              .filter(([, v]) => v !== null && v !== '')
                              .map(([k, v]) => (
                                <div key={k} className="flex gap-1.5">
                                  <dt className="text-micro text-content-subtle">{k}</dt>
                                  <dd className="max-w-[20rem] truncate text-micro text-content-muted">
                                    {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                  </dd>
                                </div>
                              ))}
                          </dl>
                        ) : (
                          <span className="text-content-subtle">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {logs.data && total > PAGE && (
            <PanelBody className="flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={offset === 0 || logs.isFetching}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE))}
              >
                Newer
              </Button>
              <span className="text-caption text-content-subtle">
                Page {Math.floor(offset / PAGE) + 1} of {Math.ceil(total / PAGE)}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={shownTo >= total || logs.isFetching}
                onClick={() => setOffset((o) => o + PAGE)}
              >
                Older
              </Button>
            </PanelBody>
          )}
        </Panel>
      </PageBody>
    </AppShell>
  )
}

export default function AuditLogsPage() {
  return (
    <ProtectedRoute roles={['admin']}>
      <AuditLogs />
    </ProtectedRoute>
  )
}
