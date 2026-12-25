// packages/dashboard/src/app/geovision/risk-index/components/RiskTable.tsx
'use client'

// Sortable, filterable table of every assessed district. 119 rows is well
// within what the browser should sort and filter itself; server-side paging
// would add latency for no gain at this size.
import { useMemo, useState } from 'react'

import { Field, Input, Select } from '@/components/ui/Field'
import SeverityBadge from '@/components/ui/SeverityBadge'
import SortableTable, { type Column } from '@/components/ui/SortableTable'
import { useDebounce } from '@/hooks/useDebounce'
import { NOT_SCORED, type RiskRow } from '@/lib/riskIndex'
import { hazardLabel, RISK_LEVELS, severityLabel } from '@/lib/severity'

function score(value: number | null, level: string | null) {
  if (value === null) {
    return <span className="text-caption text-content-subtle">{level ? severityLabel(level) : 'Not assessed'}</span>
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="gv-numeric">{Math.round(value)}</span>
      {level && <SeverityBadge level={level} />}
    </span>
  )
}

export default function RiskTable({
  rows,
  hazard = 'multi_hazard',
  levels = RISK_LEVELS,
  onSelect,
}: {
  rows: RiskRow[]
  hazard?: string
  levels?: readonly string[]
  onSelect: (id: string) => void
}) {
  const isMulti = hazard === 'multi_hazard'
  const name = hazardLabel(hazard)
  const [province, setProvince] = useState('')
  const [level, setLevel] = useState('')
  const [query, setQuery] = useState('')
  const search = useDebounce(query)

  const provinces = useMemo(
    () => Array.from(new Set(rows.map((r) => r.province).filter(Boolean) as string[])).sort(),
    [rows]
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (province && r.province !== province) return false
      if (level === NOT_SCORED ? r.riskScore !== null : level && r.riskLevel !== level) return false
      if (q && !`${r.name} ${r.district ?? ''} ${r.province ?? ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [rows, province, level, search])

  const place: Column<RiskRow>[] = [
    {
      key: 'name',
      header: 'District',
      render: (r) => <span className="font-medium">{r.name}</span>,
      sortValue: (r) => r.name,
    },
    { key: 'province', header: 'Province', render: (r) => r.province ?? '—', sortValue: (r) => r.province },
  ]
  const columns: Column<RiskRow>[] = isMulti
    ? [
        ...place,
        {
          key: 'drought',
          header: 'Drought hazard',
          render: (r) => score(r.droughtScore, r.droughtLevel),
          sortValue: (r) => r.droughtScore,
        },
        {
          key: 'flood',
          header: 'Flood hazard',
          render: (r) => score(r.floodScore, r.floodLevel),
          sortValue: (r) => r.floodScore,
        },
        {
          key: 'risk',
          header: 'Risk',
          render: (r) => score(r.riskScore, r.riskLevel),
          sortValue: (r) => r.riskScore,
        },
        {
          key: 'action',
          header: 'Recommended action',
          render: (r) => r.action ?? <span className="text-content-subtle">None (not scored)</span>,
        },
      ]
    : [
        ...place,
        {
          key: 'risk',
          header: name,
          render: (r) => score(r.riskScore, r.riskLevel),
          sortValue: (r) => r.riskScore,
        },
        {
          key: 'driver',
          header: 'Primary driver',
          render: (r) => r.primaryDriver ?? <span className="text-content-subtle">—</span>,
          sortValue: (r) => r.primaryDriver,
        },
        {
          key: 'confidence',
          header: 'Confidence',
          render: (r) =>
            r.confidence !== null ? <span className="gv-numeric">{Math.round(r.confidence * 100)}%</span> : <span className="text-content-subtle">—</span>,
          sortValue: (r) => r.confidence,
        },
        {
          key: 'reason',
          header: 'Reason',
          render: (r) => <span className="text-caption text-content-muted">{r.riskReason ?? '—'}</span>,
        },
      ]

  return (
    <div className="space-y-3">
      <div className="grid gap-3 px-4 pt-3 sm:grid-cols-3">
        <Field label="Search district">
          {({ id }) => <Input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="District or province" />}
        </Field>
        <Field label="Province">
          {({ id }) => (
            <Select id={id} value={province} onChange={(e) => setProvince(e.target.value)}>
              <option value="">All provinces</option>
              {provinces.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={isMulti ? 'Risk level' : 'Level'}>
          {({ id }) => (
            <Select id={id} value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">All levels</option>
              {[...levels].reverse().map((l) => (
                <option key={l} value={l}>
                  {severityLabel(l)}
                </option>
              ))}
              <option value={NOT_SCORED}>Not scored (insufficient data)</option>
            </Select>
          )}
        </Field>
      </div>
      <p className="px-4 text-caption text-content-subtle" aria-live="polite">
        {filtered.length} of {rows.length} districts. Scores run 0–100, where higher means more severe.
      </p>
      <SortableTable
        rows={filtered}
        columns={columns}
        rowKey={(r) => r.regionId}
        initialSort={{ key: 'risk', direction: 'desc' }}
        caption={`${name} by district`}
        onRowClick={(r) => onSelect(r.regionId)}
        empty={<p className="px-4 pb-4 text-caption text-content-subtle">No districts match these filters.</p>}
      />
    </div>
  )
}
