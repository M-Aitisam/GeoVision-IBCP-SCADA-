'use client'

// Enabling or disabling the ticked accounts together. The server decides each
// one on its own, so a refusal costs that account and not the rest.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { useToast } from '@/components/ui/Toast'
import { useSetUserStatus } from '@/hooks/useOperations'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

const accounts = (n: number) => `${n} account${n === 1 ? '' : 's'}`

export default function BulkUserStatus({ users, onDone }: { users: AdminUser[]; onDone: () => void }) {
  const setStatus = useSetUserStatus()
  const toast = useToast()
  // What the confirmation was opened for; the list behind it may change meanwhile.
  const [pending, setPending] = useState<{ enable: boolean; users: AdminUser[] } | null>(null)
  const active = users.filter((u) => u.is_active)
  const disabled = users.filter((u) => !u.is_active)

  async function apply() {
    if (!pending) return
    const failed: string[] = []
    for (const u of pending.users) {
      try {
        await setStatus.mutateAsync({ userId: u.id, isActive: pending.enable })
      } catch (error) {
        failed.push(`${u.username}: ${apiErrorMessage(error)}`)
      }
    }
    const done = pending.users.length - failed.length
    const what = `${accounts(done)} ${pending.enable ? 'enabled' : 'disabled'}`
    if (failed.length) toast.error(`${what}, ${failed.length} not changed`, failed.slice(0, 3).join('; '))
    else toast.success(what)
    onDone()
  }

  return (
    <>
      <Button size="sm" variant="secondary" disabled={disabled.length === 0} onClick={() => setPending({ enable: true, users: disabled })}>
        Enable {disabled.length || ''}
      </Button>
      <Button size="sm" variant="secondary" disabled={active.length === 0} onClick={() => setPending({ enable: false, users: active })}>
        Disable {active.length || ''}
      </Button>
      {pending && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setPending(null)}
          title={`${pending.enable ? 'Enable' : 'Disable'} ${accounts(pending.users.length)}?`}
          description={pending.enable ? 'They will be able to sign in again.' : 'They are signed out at once and cannot sign in until enabled again.'}
          confirmLabel={`${pending.enable ? 'Enable' : 'Disable'} ${accounts(pending.users.length)}`}
          tone={pending.enable ? 'primary' : 'danger'}
          onConfirm={apply}
        >
          <p className="text-sm text-content-muted">{pending.users.map((u) => u.username).join(', ')}</p>
        </ConfirmDialog>
      )}
    </>
  )
}
