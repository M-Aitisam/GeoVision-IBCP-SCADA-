// packages/dashboard/src/app/admin/components/OfficerAssignments.tsx
'use client'

// District assignment for field officer accounts, on the existing Users page.
// Accounts are still created with the existing Create user dialog (role
// "field_officer"); this panel only decides which districts each officer may
// see and report on. Saved through PUT /officer/admin/assignments/{id}
// (administrators only, audited).
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MapPin } from 'lucide-react'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Modal } from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Field'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import officerApi, { type OfficerAccount } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const KEY = ['admin', 'officers']

function AssignDialog({ officer, onClose }: { officer: OfficerAccount | null; onClose: () => void }) {
  const toast = useToast()
  const client = useQueryClient()
  const districts = useQuery({ queryKey: ['admin', 'all-districts'], queryFn: officerApi.allDistricts, staleTime: 3_600_000, enabled: !!officer })
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [forId, setForId] = useState<string | null>(null)
  if (officer && forId !== officer.id) {
    setForId(officer.id)
    setPicked(new Set(officer.districts.map((d) => d.region_id)))
    setQuery('')
  }

  const save = useMutation({
    mutationFn: () => officerApi.assign(officer!.id, Array.from(picked)),
    onSuccess: () => {
      toast.success('Districts saved', `${officer!.username} now covers ${picked.size} district${picked.size === 1 ? '' : 's'}.`)
      void client.invalidateQueries({ queryKey: KEY })
      onClose()
    },
    onError: (err) => toast.error('Not saved', apiErrorMessage(err)),
  })

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const out = new Map<string, { region_id: string; district: string | null }[]>()
    for (const d of districts.data?.districts ?? []) {
      if (q && !`${d.district} ${d.province} ${d.region_id}`.toLowerCase().includes(q)) continue
      const key = d.province ?? 'Unknown province'
      out.set(key, [...(out.get(key) ?? []), d])
    }
    return Array.from(out.entries())
  }, [districts.data, query])

  return (
    <Modal
      open={!!officer}
      onOpenChange={(o) => !o && onClose()}
      title={`Assign districts · ${officer?.full_name || officer?.username || ''}`}
      description="The officer sees data and files reports only for the districts ticked here."
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className={picked.size === 0 ? 'text-caption text-sev-critical' : 'text-caption text-content-subtle'}>
            {picked.size === 0 ? 'Select at least one district' : `${picked.size} selected (max 20)`}
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={() => save.mutate()} loading={save.isPending} disabled={picked.size === 0 || picked.size > 20}>Save</Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3 p-4">
        <Input placeholder="Search district or province" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search districts" />
        {districts.isLoading ? (
          <PanelLoading rows={6} />
        ) : districts.isError ? (
          <ErrorState message={apiErrorMessage(districts.error)} />
        ) : (
          <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
            {groups.map(([province, items]) => (
              <fieldset key={province}>
                <legend className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">{province}</legend>
                <div className="grid gap-1 sm:grid-cols-2">
                  {items.map((d) => (
                    <label key={d.region_id} className="flex items-center gap-2 rounded px-2 py-1 text-caption hover:bg-surface-sunken">
                      <input
                        type="checkbox"
                        checked={picked.has(d.region_id)}
                        onChange={(e) => {
                          const next = new Set(picked)
                          if (e.target.checked) next.add(d.region_id)
                          else next.delete(d.region_id)
                          setPicked(next)
                        }}
                      />
                      {d.district ?? d.region_id}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            {groups.length === 0 && <p className="text-caption text-content-subtle">No district matches.</p>}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default function OfficerAssignments() {
  const officers = useQuery({ queryKey: KEY, queryFn: officerApi.officers, staleTime: 60_000 })
  const [editing, setEditing] = useState<OfficerAccount | null>(null)
  const rows = officers.data?.officers ?? []

  return (
    <Panel flush>
      <PanelHeader
        title={<span className="inline-flex items-center gap-2"><MapPin className="h-4 w-4" /> Field officer districts</span>}
        subtitle="A field officer gets its district when the account is created. Change an officer's districts here."
      />
      {officers.isLoading ? (
        <PanelLoading rows={3} />
      ) : officers.isError ? (
        <ErrorState message={apiErrorMessage(officers.error)} onRetry={() => officers.refetch()} />
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-caption text-content-subtle">No field officer accounts yet.</p>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {rows.map((o) => (
            <li key={o.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0">
                <span className="block text-label font-medium">
                  {o.full_name || o.username} {!o.is_active && <Badge tone="unknown">disabled</Badge>}
                </span>
                <span className="text-caption text-content-subtle">
                  {o.districts.length ? o.districts.map((d) => d.district ?? d.region_id).join(', ') : 'No district assigned: this officer sees no data yet'}
                </span>
              </span>
              <Button size="sm" variant="secondary" onClick={() => setEditing(o)}>{o.districts.length ? 'Change districts' : 'Assign districts'}</Button>
            </li>
          ))}
        </ul>
      )}
      <AssignDialog officer={editing} onClose={() => setEditing(null)} />
    </Panel>
  )
}
