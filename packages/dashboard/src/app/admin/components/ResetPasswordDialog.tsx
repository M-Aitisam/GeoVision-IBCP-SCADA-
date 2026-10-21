// packages/dashboard/src/app/admin/components/ResetPasswordDialog.tsx
'use client'

// Issue a one-time password for an account.
//
// Two states in one dialog: confirm, then reveal. The reveal is the whole
// point and the reason this is not a ConfirmDialog — the generated password
// exists in that one response and nowhere else. It is not emailed, not
// logged, and not recoverable, so if this component drops it the only way
// forward is another reset.
//
// That is why the dialog cannot be dismissed by clicking away once the
// password is on screen: the administrator has to acknowledge it explicitly,
// having copied it.
import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { useToast } from '@/components/ui/Toast'
import { useResetPassword } from '@/hooks/useOperations'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

export default function ResetPasswordDialog({
  user,
  onClose,
}: {
  user: AdminUser | null
  onClose: () => void
}) {
  const reset = useResetPassword()
  const toast = useToast()
  const [issued, setIssued] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setIssued(null)
    setCopied(false)
  }, [user])

  if (!user) return null

  async function run() {
    if (!user) return
    try {
      const result = await reset.mutateAsync(user.id)
      setIssued(result.temporary_password)
    } catch (error) {
      toast.error('Reset failed', apiErrorMessage(error))
      onClose()
    }
  }

  async function copy() {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued)
      setCopied(true)
    } catch {
      // Clipboard access is refused in some browsers and over plain HTTP.
      // The password is on screen regardless, so this is not a failure worth
      // interrupting the flow for — it just stays a manual copy.
      toast.info('Copy unavailable', 'Select the password and copy it manually.')
    }
  }

  function finish() {
    setIssued(null)
    onClose()
  }

  if (issued) {
    return (
      <Modal
        open
        // Deliberately not closable by clicking away: this value cannot be
        // retrieved again, so dismissing it has to be a decision.
        onOpenChange={() => undefined}
        title={`Temporary password for ${user.username}`}
        size="sm"
        footer={
          <Button variant="primary" onClick={finish}>
            I have copied it
          </Button>
        }
      >
        <div className="space-y-3">
          <p className="text-caption leading-relaxed text-content-muted">
            Shown once. Give it to {user.full_name ?? user.username} directly —
            it is not emailed. They must set their own password before they can
            use anything else.
          </p>
          <div className="flex items-center gap-2 rounded border border-line bg-canvas p-2.5">
            <code className="flex-1 break-all font-mono text-sm text-content">{issued}</code>
            <Button size="sm" variant="secondary" onClick={copy} aria-label="Copy password">
              {copied ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>
          <p role="alert" className="text-caption text-sev-watch">
            Once this dialog closes the password cannot be shown again.
          </p>
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Reset password for ${user.username}?`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={reset.isPending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={run} loading={reset.isPending}>
            Generate password
          </Button>
        </>
      }
    >
      <p className="text-caption leading-relaxed text-content-muted">
        Their current password stops working immediately. A new one-time
        password is generated and shown to you once; they will be asked to
        choose their own the next time they sign in.
      </p>
    </Modal>
  )
}
