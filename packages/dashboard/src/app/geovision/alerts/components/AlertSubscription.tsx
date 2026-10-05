// packages/dashboard/src/app/geovision/alerts/components/AlertSubscription.tsx
'use client'

// Alert subscription preferences (§9.7).
//
// Reads and writes the caller's own delivery preferences through
//   GET  /api/v1/notifications/subscription
//   PUT  /api/v1/notifications/subscription
// and is delivered by the `notifications` stage of the analytics cascade.
//
// The panel stays honest about what it cannot do. A server with no SendGrid key
// can store an email preference but cannot send one, so the channel checkbox
// says so next to itself rather than looking functional; the backend records
// those deliveries as `skipped`, never as sent. Push is the same, and
// additionally needs a registered device, which only the mobile app can supply.
import { BellRing, Info } from 'lucide-react'
import { useEffect, useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Field, Select } from '@/components/ui/Field'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import {
  useNotificationSubscription,
  useSaveNotificationSubscription,
} from '@/hooks/useOperations'
import type { ChannelStatus, SubscriptionInput } from '@/services/api/operationsApi'
import { formatDateTime } from '@/lib/dateRange'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'

interface FormState {
  emailEnabled: boolean
  pushEnabled: boolean
  minSeverity: string
  /** null = every hazard. A Set (even empty) = only these. */
  hazards: Set<string> | null
}

export default function AlertSubscription() {
  const query = useNotificationSubscription()
  const save = useSaveNotificationSubscription()
  const toast = useToast()

  const [form, setForm] = useState<FormState | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])

  const loaded = query.data
  // Seeded from the server, then owned locally. Keyed on updated_at so a
  // successful save re-seeds but ordinary refetches do not discard typing.
  useEffect(() => {
    if (!loaded) return
    const s = loaded.subscription
    setForm({
      emailEnabled: s.email_enabled,
      pushEnabled: s.push_enabled,
      minSeverity: s.min_severity,
      hazards: s.hazards === null ? null : new Set(s.hazards),
    })
  }, [loaded?.subscription.updated_at, loaded?.subscription.exists]) // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isLoading) {
    return (
      <Panel flush>
        <PanelHeader title="Notification subscriptions" subtitle="Email and push delivery" />
        <PanelLoading rows={4} />
      </Panel>
    )
  }

  if (query.isError || !query.data || !form) {
    return (
      <Panel flush>
        <PanelHeader title="Notification subscriptions" subtitle="Email and push delivery" />
        <ErrorState
          title="Unable to load your notification preferences."
          message={apiErrorMessage(query.error)}
          onRetry={() => query.refetch()}
        />
      </Panel>
    )
  }

  const { channels, severities, hazards: availableHazards, email, subscription } = query.data

  function submit() {
    if (!form) return
    const input: SubscriptionInput = {
      email_enabled: form.emailEnabled,
      push_enabled: form.pushEnabled,
      min_severity: form.minSeverity,
      hazards: form.hazards === null ? null : Array.from(form.hazards),
      provinces: subscription.provinces,
    }
    save.mutate(input, {
      onSuccess: (data) => {
        setWarnings(data.warnings)
        if (data.warnings.length === 0) {
          toast.success('Notification preferences saved.')
        } else {
          // Saved is saved, but the caveats matter more than the confirmation.
          toast.info('Preferences saved, with limitations.', data.warnings[0])
        }
      },
      onError: (error) =>
        toast.error('Could not save your preferences.', apiErrorMessage(error)),
    })
  }

  const allHazards = form.hazards === null

  return (
    <Panel flush>
      <PanelHeader
        title="Notification subscriptions"
        subtitle={`Delivery to ${email}`}
      />
      <PanelBody className="space-y-4">
        {!subscription.exists && (
          <p role="note" className="flex gap-2.5 rounded border border-line bg-surface-sunken p-3 text-caption text-content-muted">
            <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-content-subtle" />
            <span>
              You are not subscribed. Alerts are still raised and listed on this page; nothing is sent
              anywhere until you enable a channel below.
            </span>
          </p>
        )}

        <fieldset className="space-y-3" disabled={save.isPending}>
          <legend className="sr-only">Delivery channels</legend>
          <p className="text-label font-medium text-content-muted">Channels</p>

          <ChannelToggle
            label="Email"
            checked={form.emailEnabled}
            onChange={(v) => setForm({ ...form, emailEnabled: v })}
            status={channels.email}
            unavailableHint="The server has no SendGrid credentials, so email alerts will be recorded as skipped rather than sent."
          />
          <ChannelToggle
            label="Push (mobile app)"
            checked={form.pushEnabled}
            onChange={(v) => setForm({ ...form, pushEnabled: v })}
            status={channels.push}
            unavailableHint="The server has no Firebase Cloud Messaging credentials, so push alerts will be recorded as skipped rather than sent."
            extraHint="Push also needs a device registered from the mobile app."
          />
        </fieldset>

        <Field
          label="Minimum severity"
          hint="Anything less severe than this is not delivered. It still appears in the Alert Center."
        >
          {({ id, describedBy }) => (
            <Select
              id={id}
              aria-describedby={describedBy}
              className="max-w-xs"
              value={form.minSeverity}
              disabled={save.isPending}
              onChange={(e) => setForm({ ...form, minSeverity: e.target.value })}
            >
              {severities.map((s) => (
                <option key={s} value={s}>
                  {severityLabel(s)}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <fieldset className="space-y-2" disabled={save.isPending}>
          <legend className="text-label font-medium text-content-muted">Alert types</legend>
          <label className="flex items-center gap-2 text-sm text-content">
            <input
              type="checkbox"
              className="h-3.5 w-3.5"
              checked={allHazards}
              onChange={(e) =>
                setForm({
                  ...form,
                  hazards: e.target.checked ? null : new Set(availableHazards),
                })
              }
            />
            All alert types
          </label>
          {!allHazards && (
            <div className="ml-5 flex flex-col gap-1.5">
              {availableHazards.map((hazard) => (
                <label key={hazard} className="flex items-center gap-2 text-sm text-content">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5"
                    checked={form.hazards?.has(hazard) ?? false}
                    onChange={(e) => {
                      const next = new Set(form.hazards ?? [])
                      if (e.target.checked) next.add(hazard)
                      else next.delete(hazard)
                      setForm({ ...form, hazards: next })
                    }}
                  />
                  {hazardLabel(hazard)}
                </label>
              ))}
              {form.hazards?.size === 0 && (
                // An empty selection is stored as "none", not silently widened
                // back to "all", so it has to be visible that nothing will arrive.
                <p className="text-caption text-sev-watch">
                  No alert type selected, so nothing will be delivered.
                </p>
              )}
            </div>
          )}
        </fieldset>

        {warnings.length > 0 && (
          <div role="status" className="space-y-1 rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
            <p className="font-medium">Saved, with limitations:</p>
            <ul className="list-disc space-y-0.5 pl-4 text-content-muted">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center gap-3">
          <Button onClick={submit} loading={save.isPending}>
            Save preferences
          </Button>
          {subscription.updated_at && !save.isPending && (
            <span className="text-caption text-content-subtle">
              Last saved {formatDateTime(subscription.updated_at)}
            </span>
          )}
        </div>

        <p className="flex gap-2 text-caption text-content-subtle">
          <BellRing aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Notifications are sent once per alert per severity band. An alert that stays at the same
            severity is not re-sent; an escalation is.
          </span>
        </p>
      </PanelBody>
    </Panel>
  )
}

function ChannelToggle({
  label,
  checked,
  onChange,
  status,
  unavailableHint,
  extraHint,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  status: ChannelStatus
  unavailableHint: string
  extraHint?: string
}) {
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm text-content">
        <input
          type="checkbox"
          className="h-3.5 w-3.5"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
        <span
          className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider ${
            status.configured
              ? 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok'
              : 'border-sev-unknown/30 bg-sev-unknown-soft text-sev-unknown'
          }`}
        >
          {status.configured ? 'Available' : 'Not configured'}
        </span>
      </label>
      {!status.configured && (
        <p className="ml-5 text-caption text-content-muted">
          {unavailableHint} Missing:{' '}
          {status.missing_configuration.map((name, i) => (
            <span key={name}>
              <code className="rounded bg-surface-sunken px-1 py-0.5 text-micro">{name}</code>
              {i < status.missing_configuration.length - 1 ? ', ' : ''}
            </span>
          ))}
          .
        </p>
      )}
      {extraHint && <p className="ml-5 text-caption text-content-subtle">{extraHint}</p>}
    </div>
  )
}
