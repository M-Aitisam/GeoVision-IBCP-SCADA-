// packages/dashboard/src/app/admin/components/DeleteUserDialog.tsx
'use client'

// Delete confirmation for an account.
//
// The username has to be typed to arm the button, rather than a plain
// "Are you sure?". The rows in this table look alike, and a misplaced click on
// the wrong row is the realistic failure here. Typing the name forces the eye
// back to which row this is.
//
// The delete is permanent: the account, its sessions and its district
// assignments are removed and the username can be used again. The dialog says
// so plainly. What survives is the USER DELETED entry in the audit log.
import { useEffect, useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Textarea } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useDeleteUser } from '@/hooks/useOperations'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

export default function DeleteUserDialog({
  user,
  onClose,
}: {
  user: AdminUser | null
  onClose: () => void
}) {
  const remove = useDeleteUser()
  const toast = useToast()
  const [typed, setTyped] = useState('')
  const [reason, setReason] = useState('')

  useEffect(() => {
    setTyped('')
    setReason('')
  }, [user])

  if (!user) return null

  const armed = typed.trim() === user.username

  async function confirm() {
    if (!user || !armed) return
    try {
      await remove.mutateAsync({ userId: user.id, reason: reason.trim() || undefined })
      toast.success(
        'Account deleted permanently',
        `${user.username} is signed out everywhere and removed. The username can be used again; the deletion is recorded in the audit log.`
      )
      onClose()
    } catch (error) {
      // The server refuses to delete your own account and the last
      // administrator. Both arrive as a 400 carrying the reason.
      toast.error('Delete failed', apiErrorMessage(error))
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Permanently delete ${user.username}?`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={confirm} disabled={!armed} loading={remove.isPending}>
            Delete account
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-caption leading-relaxed text-content-muted">
          The account is removed for good: it is signed out immediately, its
          district assignments and sessions are deleted, and it{' '}
          <strong>cannot be restored</strong>. The username becomes free for a
          new account. A <strong>USER DELETED</strong> entry (who, when, role,
          districts and your reason) stays in the audit log.
        </p>
        <Field label="Reason (optional, kept in the audit log)">
          {({ id }) => (
            <Textarea id={id} value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} />
          )}
        </Field>
        <Field label={`Type ${user.username} to confirm`}>
          {({ id }) => (
            <Input
              id={id}
              value={typed}
              autoComplete="off"
              placeholder={user.username}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Modal>
  )
}
