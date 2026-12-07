// packages/dashboard/src/app/geovision/alerts/components/AlertFilters.tsx
'use client'

// Filters for the alert feed, limited to what GET /intelligence/alerts
// actually accepts: status, severity, hazard (and limit, driven by "load
// more"). Province, district, date range and acknowledged-state filters are
// NOT offered: the endpoint has no parameter for them, and filtering one page
// of results in the browser would silently hide matching alerts beyond it.
import { Field, Select } from '@/components/ui/Field'
import { ALERT_SEVERITIES, HAZARD_LABELS, severityLabel } from '@/lib/severity'

export interface AlertFilterState {
  status: string
  severity: string
  hazard: string
}

export const DEFAULT_ALERT_FILTERS: AlertFilterState = {
  // Every alert, newest first: an empty 'active' view hid the latest alerts
  // once their validity window ended. Expired ones are labelled on the card.
  status: 'all',
  severity: '',
  hazard: '',
}

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All alerts (newest first)' },
  { value: 'active', label: 'Active (still valid)' },
  { value: 'expired', label: 'Expired' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'INVESTIGATING', label: 'Investigating' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'RESOLVED', label: 'Resolved' },
  { value: 'DISMISSED', label: 'Dismissed' },
]

export default function AlertFilters({
  value,
  onChange,
}: {
  value: AlertFilterState
  onChange: (next: AlertFilterState) => void
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Field label="Status">
        {({ id }) => (
          <Select id={id} value={value.status} onChange={(e) => onChange({ ...value, status: e.target.value })}>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Severity">
        {({ id }) => (
          <Select id={id} value={value.severity} onChange={(e) => onChange({ ...value, severity: e.target.value })}>
            <option value="">All severities</option>
            {ALERT_SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {severityLabel(s)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Alert type">
        {({ id }) => (
          <Select id={id} value={value.hazard} onChange={(e) => onChange({ ...value, hazard: e.target.value })}>
            <option value="">All types</option>
            {Object.entries(HAZARD_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  )
}
