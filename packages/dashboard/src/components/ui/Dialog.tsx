// packages/dashboard/src/components/ui/Dialog.tsx
'use client'

// Modal and confirmation dialogs on @radix-ui/react-dialog (already a
// dependency), which supplies focus trapping, Escape-to-close, scroll locking
// and aria wiring. Hand-rolled modals rarely get all four right.
import * as RadixDialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import Button from './Button'

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="gv-overlay fixed inset-0 z-modal bg-black/50" />
        <RadixDialog.Content
          className={cn(
            'gv-dialog fixed z-modal flex max-h-[90vh] flex-col rounded border border-line bg-surface shadow-xl focus:outline-none',
            // Bottom sheet on phones, centred dialog from sm up.
            'inset-x-0 bottom-0 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2',
            'w-full',
            size === 'sm' && 'sm:w-[28rem]',
            size === 'md' && 'sm:w-[40rem]',
            size === 'lg' && 'sm:w-[56rem]'
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line-subtle px-4 py-3">
            <div className="min-w-0">
              <RadixDialog.Title className="text-sm font-semibold text-content">
                {title}
              </RadixDialog.Title>
              {description ? (
                <RadixDialog.Description className="mt-0.5 text-caption text-content-subtle">
                  {description}
                </RadixDialog.Description>
              ) : (
                <RadixDialog.Description className="sr-only">Dialog</RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close
              className="rounded-sm p-1 text-content-subtle hover:bg-surface-sunken hover:text-content"
              aria-label="Close"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </RadixDialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
          {footer && (
            <div className="flex justify-end gap-2 border-t border-line-subtle px-4 py-3">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/**
 * Confirmation for consequential actions. `onConfirm` may be async; the
 * dialog stays open with a spinner until it settles, and closes only on
 * success. A failure leaves the dialog open so the user can retry or cancel.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  tone = 'primary',
  onConfirm,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  confirmLabel?: string
  tone?: 'primary' | 'danger'
  onConfirm: () => Promise<unknown> | unknown
  children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)

  async function handleConfirm() {
    setBusy(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch {
      // The caller reports the error (toast); keep the dialog open.
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={handleConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children ?? <p className="text-sm text-content-muted">This action cannot be undone from here.</p>}
    </Modal>
  )
}
