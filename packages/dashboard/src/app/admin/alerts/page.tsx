// packages/dashboard/src/app/admin/alerts/page.tsx
'use client'

// F7 — alert configuration.
//
// Two halves, and the distinction matters:
//
// **Editable.** Notification delivery: which channels the server can actually
// use, and the signed-in operator's own subscription. Both are real endpoints
// (/notifications/status, /notifications/subscription) writing to real tables.
//
// **Not editable.** Alert thresholds — persistence cycles, hysteresis margin,
// cooldown, confidence floor, severity bands — are constants in
// app/intelligence/alerts.py. There is no settings table and no endpoint, so
// they are shown read-only with the file and constant that owns each one. A
// control that appeared to save a threshold and silently did not would be worse
// than no control.
import Link from 'next/link'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useNotificationStatus } from '@/hooks/useOperations'
import { apiErrorMessage } from '@/utils/axios'
import AlertSubscription from '../../geovision/alerts/components/AlertSubscription'
import AdminNav from '../components/AdminNav'

/**
 * The alert engine's tuning constants, as documented in
 * packages/backend/docs/ALERT_ENGINE.md.
 *
 * This is a read-only mirror for operators who need to know why an alert did or
 * did not fire. It is NOT a configuration source: the backend does not read it,
 * and it is labelled as such on screen so nobody mistakes it for one.
 */
const ENGINE_CONSTANTS: Array<{
  name: string
  value: string
  constant: string
  why: string
}> = [
  {
    name: 'Persistence (slow-onset hazards)',
    value: '2 cycles',
    constant: 'PERSISTENCE_REQUIRED',
    why: 'A level must hold two cycles before alerting, so one noisy composite cannot escalate a district.',
  },
  {
    name: 'Persistence (flood, forecast)',
    value: '1 cycle',
    constant: 'PERSISTENCE_REQUIRED',
    why: 'Flood onset is sudden and a forecast’s value is lead time; a confirmation cycle would cost a day of warning.',
  },
  {
    name: 'Hysteresis margin',
    value: '8 points',
    constant: 'HYSTERESIS_MARGIN',
    why: 'A score must fall clear of the band boundary, not merely cross it, so an alert does not flap nightly.',
  },
  {
    name: 'Cooldown after resolve',
    value: '3 days',
    constant: 'COOLDOWN_DAYS',
    why: 'A resolved alert cannot immediately re-raise for the same region and hazard.',
  },
  {
    name: 'Alert expiry',
    value: '7 days',
    constant: 'DEFAULT_TTL_DAYS',
    why: 'An alert nobody refreshes goes stale rather than lingering as active forever.',
  },
  {
    name: 'Confidence floor',
    value: '0.35',
    constant: 'MIN_ALERT_CONFIDENCE',
    why: 'A score built on thin evidence is reported but never alerted on.',
  },
  {
    name: 'Forecast confidence floor',
    value: '0.55',
    constant: 'MIN_FORECAST_CONFIDENCE',
    why: 'A model’s own class probability, held to a stricter bar than data coverage.',
  },
  {
    name: 'Forecast severity floor',
    value: 'ADVISORY',
    constant: 'MIN_FORECAST_SEVERITY',
    why: 'A predicted Normal→Watch step is inside the model’s error bars.',
  },
]

const SEVERITY_BANDS: Array<{ level: string; severity: string }> = [
  { level: 'WATCH', severity: 'WATCH' },
  { level: 'MODERATE', severity: 'ADVISORY' },
  { level: 'SEVERE', severity: 'WARNING' },
  { level: 'EXTREME', severity: 'CRITICAL' },
]

const FLOOD_BANDS: Array<{ level: string; severity: string }> = [
  { level: 'MINOR', severity: 'WATCH' },
  { level: 'MODERATE', severity: 'ADVISORY' },
  { level: 'MAJOR', severity: 'WARNING' },
  { level: 'SEVERE', severity: 'CRITICAL' },
]

function AlertConfig() {
  const { user } = useAuth()
  const status = useNotificationStatus()

  return (
    <AppShell title="Alert configuration">
      <PageBody>
        <AdminNav role={user?.role} />

        <Panel flush>
          <PanelHeader
            title="Delivery channels"
            subtitle="Whether the server can actually send. GET /notifications/status"
          />
          {status.isLoading ? (
            <PanelLoading rows={3} />
          ) : status.isError ? (
            <ErrorState
              message={apiErrorMessage(status.error)}
              onRetry={() => status.refetch()}
            />
          ) : (
            <PanelBody className="space-y-2">
              <ul className="space-y-2">
                {(
                  [
                    ['Email', status.data!.channels.email],
                    ['Push (FCM)', status.data!.channels.push],
                  ] as const
                ).map(([label, channel]) => (
                  <li key={label} className="flex flex-wrap items-baseline gap-2 text-caption">
                    <span className="min-w-[7rem] font-medium text-content">{label}</span>
                    <SeverityBadge
                      level={channel.configured ? 'NORMAL' : null}
                      label={channel.configured ? 'Configured' : 'Not configured'}
                    />
                    <span className="text-content-muted">{channel.provider}</span>
                    {!channel.configured && (
                      <span className="text-content-subtle">
                        Missing:{' '}
                        {channel.missing_configuration.map((name, i) => (
                          <span key={name}>
                            <code className="rounded bg-surface-sunken px-1 py-0.5 text-micro">
                              {name}
                            </code>
                            {i < channel.missing_configuration.length - 1 ? ', ' : ''}
                          </span>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
                <li className="flex flex-wrap items-baseline gap-2 text-caption">
                  <span className="min-w-[7rem] font-medium text-content">Web</span>
                  <SeverityBadge level="NORMAL" label="Configured" />
                  <span className="text-content-muted">{status.data!.web.detail}</span>
                </li>
              </ul>
              <p className="text-caption text-content-subtle">
                Channel credentials are server-side environment variables and cannot be set from the
                browser. An unconfigured channel records deliveries as{' '}
                <code className="text-micro">skipped</code>, never as sent.
              </p>
            </PanelBody>
          )}
        </Panel>

        {/* The same panel the Alert Center uses — one subscription editor, not a
            second copy that could drift from it. */}
        <AlertSubscription />

        <Panel flush>
          <PanelHeader
            title="Alert engine thresholds"
            subtitle="Read-only — these are code constants, not settings"
          />
          <PanelBody className="space-y-3">
            <p role="note" className="rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
              These values live in{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-micro">
                packages/backend/app/intelligence/alerts.py
              </code>
              . There is no settings table and no endpoint to change them, so nothing here is
              editable. Changing one is a code change and a redeploy. The table below is a mirror
              for diagnosing why an alert did or did not fire — the backend does not read it.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[42rem] text-left text-caption">
                <caption className="sr-only">Alert engine tuning constants</caption>
                <thead>
                  <tr className="border-b border-line text-micro uppercase tracking-wider text-content-subtle">
                    <th scope="col" className="py-1.5 pr-3">Setting</th>
                    <th scope="col" className="py-1.5 pr-3">Value</th>
                    <th scope="col" className="py-1.5 pr-3">Constant</th>
                    <th scope="col" className="py-1.5 pr-3">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {ENGINE_CONSTANTS.map((c) => (
                    <tr key={c.name + c.constant} className="border-b border-line-subtle align-top">
                      <td className="py-1.5 pr-3 font-medium text-content">{c.name}</td>
                      <td className="gv-numeric py-1.5 pr-3 text-content">{c.value}</td>
                      <td className="py-1.5 pr-3">
                        <code className="text-micro text-content-muted">{c.constant}</code>
                      </td>
                      <td className="py-1.5 pr-3 text-content-muted">{c.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PanelBody>
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel flush>
            <PanelHeader title="Hazard level → alert severity" subtitle="Drought, heat and crop stress" />
            <PanelBody>
              <ul className="space-y-1.5">
                {SEVERITY_BANDS.map((b) => (
                  <li key={b.level} className="flex items-center gap-2 text-caption">
                    <SeverityBadge level={b.level} />
                    <span aria-hidden="true" className="text-content-subtle">→</span>
                    <SeverityBadge level={b.severity} />
                  </li>
                ))}
                <li className="text-caption text-content-subtle">
                  NORMAL raises no alert and closes an open one.
                </li>
              </ul>
            </PanelBody>
          </Panel>
          <Panel flush>
            <PanelHeader
              title="Flood level → alert severity"
              subtitle="Flood has its own five-band scale"
            />
            <PanelBody>
              <ul className="space-y-1.5">
                {FLOOD_BANDS.map((b) => (
                  <li key={b.level} className="flex items-center gap-2 text-caption">
                    <SeverityBadge level={b.level} />
                    <span aria-hidden="true" className="text-content-subtle">→</span>
                    <SeverityBadge level={b.severity} />
                  </li>
                ))}
                <li className="text-caption text-content-subtle">
                  NONE raises no alert and closes an open one.
                </li>
              </ul>
            </PanelBody>
          </Panel>
        </div>

        <p className="text-caption text-content-subtle">
          Alerts themselves are managed in the{' '}
          <Link href="/geovision/alerts" className="text-brand hover:underline">
            Alert Center
          </Link>
          .
        </p>
      </PageBody>
    </AppShell>
  )
}

export default function AlertConfigPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <AlertConfig />
    </ProtectedRoute>
  )
}
