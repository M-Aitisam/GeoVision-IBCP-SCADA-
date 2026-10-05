// packages/dashboard/src/components/forecast/DroughtPrediction.tsx
'use client'

// One district's 14-day forecast: today's class, the forecast class, the
// probability of each class, confidence and provenance. The class, the
// probabilities and the dates are the backend's. `inference: live` means the
// API re-ran the model on the stored inputs for this request.
import { ArrowRight } from 'lucide-react'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { formatDay } from '@/lib/dateRange'
import { districtName, OUTLOOK_LABEL, outlook, pct, probabilityRows } from '@/lib/forecast'
import { severityColour } from '@/lib/severity'
import type { ForecastDetail } from '@/services/api/forecastApi'

export default function DroughtPrediction({ forecast }: { forecast: ForecastDetail }) {
  const direction = outlook(forecast)
  const rows = probabilityRows(forecast.probabilities)

  return (
    <div className="space-y-4">
      <div>
        <p className="text-body font-semibold text-content">{districtName(forecast)}</p>
        <p className="text-caption text-content-subtle">{forecast.province ?? 'Province unknown'}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3" aria-label="Today versus forecast">
        <div>
          <p className="text-micro uppercase tracking-wider text-content-subtle">Now ({formatDay(forecast.data_as_of)})</p>
          <SeverityBadge level={forecast.current_class_name} label={forecast.current_class_name ?? 'No data'} />
          {forecast.current_score !== null && (
            <span className="gv-numeric ml-1.5 text-caption text-content-muted">score {Math.round(forecast.current_score)}</span>
          )}
        </div>
        <ArrowRight aria-hidden="true" className="h-4 w-4 text-content-subtle" />
        <div>
          <p className="text-micro uppercase tracking-wider text-content-subtle">
            Forecast {formatDay(forecast.prediction_date)}
          </p>
          <SeverityBadge level={forecast.class_name} label={forecast.class_name} />
          <span className="ml-1.5 text-caption text-content-muted">{OUTLOOK_LABEL[direction]}</span>
        </div>
      </div>

      <div>
        <p className="mb-1.5 text-micro font-semibold uppercase tracking-wider text-content-subtle">
          Probability of each class in {forecast.horizon_days} days
        </p>
        <ul className="space-y-1.5" aria-label="Class probabilities">
          {rows.map((r) => (
            <li key={r.label} className="grid grid-cols-[5.5rem_minmax(0,1fr)_3rem] items-center gap-2 text-caption">
              <span className="text-content-muted">{r.label}</span>
              <span className="h-2.5 rounded-sm bg-surface-sunken" aria-hidden="true">
                <span
                  className="block h-full rounded-sm"
                  style={{ width: `${Math.max(r.value * 100, r.value > 0 ? 1 : 0)}%`, backgroundColor: severityColour(r.label) }}
                />
              </span>
              <span className="gv-numeric text-right text-content">{pct(r.value)}</span>
            </li>
          ))}
        </ul>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-caption">
        <dt className="text-content-subtle">Confidence</dt>
        <dd className="gv-numeric text-content">{pct(forecast.confidence)}</dd>
        <dt className="text-content-subtle">Model</dt>
        <dd className="text-content">{forecast.model_version}</dd>
        <dt className="text-content-subtle">Inference</dt>
        <dd className="text-content">
          {forecast.inference === 'live'
            ? `Live${forecast.inference_ms !== null ? ` (${forecast.inference_ms} ms)` : ''}`
            : 'Stored by the daily run'}
        </dd>
        {forecast.actual_class_name && (
          <>
            <dt className="text-content-subtle">Observed</dt>
            <dd className="text-content">{forecast.actual_class_name}</dd>
          </>
        )}
      </dl>

      {forecast.missing_inputs.length > 0 && (
        <p className="text-caption text-content-muted">
          Inputs missing for this date (the model handles them as unknown): {forecast.missing_inputs.join(', ')}.
        </p>
      )}
      <p className="text-micro text-content-subtle">{forecast.disclaimer}</p>
    </div>
  )
}
