// packages/dashboard/src/app/admin/components/DeleteUserDialog.tsx
'use client'

// Delete confirmation for an account.
//
// The username has to be typed to arm the button, rather than a plain
// "Are you sure?". The rows in this table look alike — same shape, same
// buttons, differing by a word — and a misplaced click on the wrong row is
// the realistic failure here, not a user who genuinely did not mean to
// delete anybody. Typing the name forces the eye back to which row this is.
//
// The delete itself is soft: the server keeps the row and marks it, so this
// is recoverable. The dialog says so, because a confirmation that implies
// something is unrecoverable when it is not teaches people to distrust it.
import { useEffect, useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Field'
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

  useEffect(() => setTyped(''), [user])

  if (!user) return null

  const armed = typed.trim() === user.username

  async function confirm() {
    if (!user || !armed) return
    try {
      await remove.mutateAsync(user.id)
      toast.success(
        'Account deleted',
        `${user.username} is signed out everywhere and hidden from the list. It can be restored.`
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
      title={`Delete ${user.username}?`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={confirm}
            disabled={!armed}
            loading={remove.isPending}
          >
            Delete account
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-caption leading-relaxed text-content-muted">
          They are signed out immediately and the account disappears from this
          list. Nothing is erased — the record is kept so the audit log still
          makes sense, and a super administrator can restore it from{' '}
          <strong>Deleted accounts</strong>.
        </p>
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
