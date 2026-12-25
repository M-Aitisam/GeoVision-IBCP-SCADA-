// packages/dashboard/src/app/admin/components/OperationsPanel.tsx
'use client'

// Pipeline and model operations for operators/admins.
//
// Every action is confirmed first, and afterwards shows what the SERVER said.
// Ingestion and retraining are dispatched to GitHub Actions (the backend never
// runs them in-process); when dispatch is not configured the server returns
// the CLI command instead, and that is shown verbatim rather than reported as
// success.
//
// Backfill is intentionally not triggerable here. A full backfill runs for
// hours and spends Earth Engine quota; it is started deliberately from the
// CLI / backfill queue, not from a button.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { useToast } from '@/components/ui/Toast'
import { useAdminIngestion, useInvalidateOperational } from '@/hooks/useOperations'
import { formatDay } from '@/lib/dateRange'
import { adminApi, droughtApi } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

type ActionKey = 'ingest' | 'cycle' | 'drought' | 'retrain'

interface Outcome {
  title: string
  lines: string[]
  command?: string
  ok: boolean
}

function OutcomeBox({ outcome }: { outcome: Outcome }) {
  return (
    <div
      role="status"
      className={`space-y-1 rounded border p-3 text-caption ${outcome.ok ? 'border-sev-ok/40 bg-sev-ok-soft' : 'border-sev-watch/40 bg-sev-watch-soft'}`}
    >
      <p className="font-semibold text-content">{outcome.title}</p>
      {outcome.lines.map((l) => (
        <p key={l} className="text-content-muted">
          {l}
        </p>
      ))}
      {outcome.command && (
        <pre className="overflow-x-auto rounded bg-surface-sunken p-2 text-micro text-content">{outcome.command}</pre>
      )}
    </div>
  )
}

export default function OperationsPanel({ admin }: { admin: boolean }) {
  const ingestion = useAdminIngestion(true)
  const invalidate = useInvalidateOperational()
  const toast = useToast()
  const [confirm, setConfirm] = useState<ActionKey | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  async function run(action: ActionKey) {
    try {
      if (action === 'ingest') {
        const r = await adminApi.runIngestion()
        setOutcome({
          title: r.accepted ? 'Incremental ingestion dispatched' : 'Remote dispatch is not configured',
          lines: [r.detail],
          command: r.cli_command,
          ok: r.accepted,
        })
      } else if (action === 'cycle') {
        const r = await adminApi.runAnalyticsCycle()
        setOutcome({
          title: `Analytics cycle ${r.status}`,
          lines: [
            `Run ${r.run_id} for ${formatDay(r.reference_date)}.`,
            ...r.stages.map((s) => `${String(s.stage)}: ${String(s.status)}${s.error ? ` (${String(s.error)})` : ''}`),
          ],
          ok: r.status === 'success',
        })
      } else if (action === 'drought') {
        const r = await droughtApi.compute()
        const reasons = Object.entries(r.skipped_reasons).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
        setOutcome({
          title: `Drought scores for week ending ${formatDay(r.score_date)}`,
          lines: [
            `${r.regions_processed} of ${r.regions_considered} districts scored, ${r.regions_skipped} skipped.`,
            ...(reasons.length ? [`Skipped: ${reasons.join('; ')}`] : []),
            ...(r.note ? [r.note] : []),
          ],
          ok: r.regions_processed > 0,
        })
      } else {
        const r = await adminApi.retrain()
        setOutcome({
          title: r.accepted ? 'Retraining dispatched' : 'Remote dispatch is not configured',
          lines: [r.detail],
          command: r.cli_command,
          ok: r.accepted,
        })
      }
      await invalidate()
    } catch (error) {
      toast.error('Action failed', apiErrorMessage(error))
      throw error
    }
  }

  const actions: Array<{ key: ActionKey; label: string; detail: string; adminOnly?: boolean }> = [
    { key: 'ingest', label: 'Run incremental ingestion', detail: 'Dispatches the daily GitHub Actions workflow (new observations since the last checkpoint).' },
    { key: 'cycle', label: 'Run analytics cycle', detail: 'Recomputes features, hazard scores and alerts from stored observations. Does not contact Earth Engine.' },
    { key: 'drought', label: 'Compute drought scores', detail: 'Module 9.2 for the newest week all inputs reach. Districts with incomplete inputs are skipped.', adminOnly: true },
    { key: 'retrain', label: 'Retrain drought model', detail: 'Dispatches the ML training workflow.' },
  ]
  const confirmFor = actions.find((a) => a.key === confirm)

  return (
    <div className="space-y-4">
      <Panel flush>
        <PanelHeader title="Operations" subtitle="Each action asks for confirmation and reports the server's response" />
        <PanelBody className="space-y-3">
          <ul className="divide-y divide-line-subtle">
            {actions.map((a) => (
              <li key={a.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-content">{a.label}</p>
                  <p className="text-caption text-content-subtle">
                    {a.detail}
                    {a.adminOnly && !admin ? ' Requires the admin role.' : ''}
                  </p>
                </div>
                <Button size="sm" variant="secondary" disabled={a.adminOnly && !admin} onClick={() => setConfirm(a.key)}>
                  Run
                </Button>
              </li>
            ))}
          </ul>
          {outcome && <OutcomeBox outcome={outcome} />}
          {ingestion.data && (
            <p className="text-caption text-content-subtle">
              {ingestion.data.in_flight.length > 0
                ? `Running now: ${ingestion.data.in_flight.map((l) => l.dataset).join(', ')}.`
                : 'Nothing is running.'}{' '}
              Daily ingestion is {ingestion.data.configuration.daily_enabled ? 'on' : 'off'}.
            </p>
          )}
        </PanelBody>
      </Panel>

      {confirmFor && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={`${confirmFor.label}?`}
          confirmLabel="Run now"
          onConfirm={() => run(confirmFor.key)}
        >
          <p className="text-sm text-content-muted">{confirmFor.detail}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
