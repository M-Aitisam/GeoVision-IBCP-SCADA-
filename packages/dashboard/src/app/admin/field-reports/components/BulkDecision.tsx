'use client'

// Deciding the ticked reports together, with one note. What approving means
// depends on the reviewer: an operator sends the report on to an
// administrator, an administrator confirms it. The server checks each report.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Textarea } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useBulkDecision } from '@/hooks/useReportWorkflow'
import { apiErrorMessage } from '@/utils/axios'

/** The server's limit per request. */
export const BULK_LIMIT = 50

type Decision = 'approve' | 'reject'

const WORDS = {
  operator: {
    approve: { button: 'Approve and escalate', effect: 'They go to an administrator for the final decision.', note: true },
    reject: { button: 'Reject and close', effect: 'They are closed without going to an administrator.', note: true },
  },
  admin: {
    approve: { button: 'Confirm', effect: 'High and critical reports raise an alert for their district.', note: false },
    reject: { button: 'Reject', effect: 'They are closed as rejected.', note: true },
  },
} as const

export default function BulkDecision({ ids, admin, selectable, onSelectAll, onClear }: {
  ids: string[]
  admin: boolean
  /** How many of the reports shown this reviewer could tick. */
  selectable: number
  onSelectAll: () => void
  onClear: () => void
}) {
  const toast = useToast()
  const bulk = useBulkDecision()
  const [decision, setDecision] = useState<Decision | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string>()
  const words = WORDS[admin ? 'admin' : 'operator']
  const reports = (n: number) => `${n} report${n === 1 ? '' : 's'}`

  async function send() {
    if (!decision) return
    if (words[decision].note && !note.trim()) {
      setError('Write a note. It is recorded and shown to the officers.')
      return
    }
    try {
      const { updated, failed } = await bulk.mutateAsync({ reportIds: ids, decision, note: note.trim() || undefined })
      if (failed.length) {
        toast.error(`${updated.length} done, ${failed.length} not changed`, failed.slice(0, 3).map((f) => `${f.report_id}: ${f.detail}`).join('; '))
      } else {
        toast.success(`${reports(updated.length)} done`, words[decision].button)
      }
      setDecision(null)
      setNote('')
      onClear()
    } catch (err) {
      toast.error('Nothing was changed', apiErrorMessage(err))
    }
  }

  if (selectable === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-4 py-2.5 text-sm">
      <span className="gv-numeric mr-1 text-content-muted" role="status">{ids.length} selected</span>
      <Button size="sm" variant="ghost" onClick={onSelectAll}>Select all {Math.min(selectable, BULK_LIMIT)}</Button>
      {ids.length > 0 && <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>}
      <span className="ml-auto flex gap-2">
        {(['approve', 'reject'] as const).map((d) => (
          <Button key={d} size="sm" variant={d === 'approve' ? 'primary' : 'outline'} disabled={ids.length === 0} onClick={() => { setError(undefined); setDecision(d) }}>
            {words[d].button}
          </Button>
        ))}
      </span>
      <Modal
        open={decision !== null}
        onOpenChange={(o) => !o && !bulk.isPending && setDecision(null)}
        title={decision ? `${words[decision].button}: ${reports(ids.length)}` : ''}
        description={decision ? words[decision].effect : undefined}
        size="sm"
        footer={
          <>
            <Button variant="secondary" disabled={bulk.isPending} onClick={() => setDecision(null)}>Cancel</Button>
            <Button variant={decision === 'reject' ? 'danger' : 'primary'} loading={bulk.isPending} onClick={() => void send()}>
              {decision ? words[decision].button : ''}
            </Button>
          </>
        }
      >
        <Field label={decision && words[decision].note ? 'Note' : 'Note (optional)'} error={error} hint="Recorded on every selected report and shown to its officer.">
          {({ id, describedBy, invalid }) => (
            <Textarea id={id} aria-describedby={describedBy} aria-invalid={invalid} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          )}
        </Field>
      </Modal>
    </div>
  )
}
