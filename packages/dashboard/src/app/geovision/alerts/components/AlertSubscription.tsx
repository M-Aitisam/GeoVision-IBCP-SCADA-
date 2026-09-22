// packages/dashboard/src/app/geovision/alerts/components/AlertSubscription.tsx
'use client'

// Alert subscription preferences.
//
// The backend has NO notification delivery: no email (SendGrid/SMTP), no push
// (FCM), no subscription table and no endpoint to store preferences. This
// panel therefore shows the preferences the module will manage, disabled, and
// says exactly what is missing. It never pretends a subscription was saved.
// Enabling it needs, at minimum:
//
//   GET  /api/v1/alerts/subscriptions            the caller's preferences
//   PUT  /api/v1/alerts/subscriptions            save them
//   an email/push delivery worker invoked by the alert engine
import { BellOff } from 'lucide-react'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ALERT_SEVERITIES, HAZARD_LABELS, severityLabel } from '@/lib/severity'

export const REQUIRED_SUBSCRIPTION_ENDPOINTS = [
  'GET /api/v1/alerts/subscriptions',
  'PUT /api/v1/alerts/subscriptions',
]

export default function AlertSubscription() {
  return (
    <Panel flush>
      <PanelHeader title="Notification subscriptions" subtitle="Email and push delivery" />
      <PanelBody className="space-y-4">
        <div role="note" className="flex gap-2.5 rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
          <BellOff aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-sev-watch" />
          <div className="space-y-1">
            <p className="font-medium">Notifications are not available yet.</p>
            <p className="text-content-muted">
              The backend has no email or push (FCM) delivery service and no endpoint to store preferences, so
              nothing here can be saved. Alerts are still raised and listed on this page. Required:{' '}
              {REQUIRED_SUBSCRIPTION_ENDPOINTS.map((e, i) => (
                <span key={e}>
                  <code className="rounded bg-surface-sunken px-1 py-0.5 text-micro">{e}</code>
                  {i < REQUIRED_SUBSCRIPTION_ENDPOINTS.length - 1 ? ', ' : ''}
                </span>
              ))}{' '}
              and a delivery worker.
            </p>
          </div>
        </div>

        <fieldset disabled aria-describedby="subscription-unavailable" className="space-y-3 opacity-60">
          <legend className="sr-only">Subscription preferences (unavailable)</legend>
          <p id="subscription-unavailable" className="sr-only">
            These controls are disabled because the backend cannot store or deliver subscriptions.
          </p>
          <div>
            <p className="mb-1.5 text-label font-medium text-content-muted">Alert types</p>
            <div className="flex flex-wrap gap-3">
              {Object.entries(HAZARD_LABELS).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-1.5 text-sm text-content">
                  <input type="checkbox" className="h-3.5 w-3.5" /> {label}
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-label font-medium text-content-muted">Minimum severity</p>
            <select className="h-9 w-full max-w-xs rounded border border-line bg-surface px-3 text-sm">
              {ALERT_SEVERITIES.map((s) => (
                <option key={s}>{severityLabel(s)}</option>
              ))}
            </select>
          </div>
          <div>
            <p className="mb-1.5 text-label font-medium text-content-muted">Channels</p>
            <div className="flex flex-wrap gap-3">
              <label className="inline-flex items-center gap-1.5 text-sm text-content">
                <input type="checkbox" className="h-3.5 w-3.5" /> Email
              </label>
              <label className="inline-flex items-center gap-1.5 text-sm text-content">
                <input type="checkbox" className="h-3.5 w-3.5" /> Push (mobile app)
              </label>
            </div>
          </div>
        </fieldset>
      </PanelBody>
    </Panel>
  )
}
