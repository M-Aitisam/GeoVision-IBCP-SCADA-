// packages/dashboard/src/app/admin/components/EditUserDialog.tsx
'use client'

// Full edit of another account: username, email, name, role and team in one
// form, backed by PUT /auth/users/{id}.
//
// It supersedes the old role-only dialog. Role lives here rather than in a
// separate control because "change this person's details" and "change this
// person's role" are the same administrative act from the user's side, and
// splitting them meant two round trips and two audit entries for one edit.
//
// Validation mirrors the server (UpdateUserRequest) through the same helpers
// the create form uses, so a mistake is caught before the round trip. The
// server stays authoritative — every rule here is enforced again there.
import { useEffect, useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useUpdateUser } from '@/hooks/useOperations'
import { emailDomainError } from '@/lib/newUser'
import { isAdmin, isSuperAdmin } from '@/lib/roles'
import type { AdminUser, UserEdit } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

const TEAMS = ['', 'geovision', 'flood', 'soil']
const USERNAME = /^[A-Za-z0-9_.-]+$/

type Errors = Partial<Record<'username' | 'email' | 'full_name', string>>

export default function EditUserDialog({
  user,
  roles,
  actorRole,
  onClose,
}: {
  user: AdminUser | null
  /** Roles this administrator may grant, as the server reported them. */
  roles: string[]
  actorRole: string | null | undefined
  onClose: () => void
}) {
  const update = useUpdateUser()
  const toast = useToast()

  const [form, setForm] = useState<Required<Omit<UserEdit, 'full_name'>> & { full_name: string }>({
    username: '',
    email: '',
    full_name: '',
    role: 'user',
    team: '',
  })
  const [errors, setErrors] = useState<Errors>({})

  // Re-seeded whenever a different account is opened, so the form never shows
  // the previous row's values for a moment.
  useEffect(() => {
    if (!user) return
    setForm({
      username: user.username,
      email: user.email,
      full_name: user.full_name ?? '',
      role: user.role,
      team: user.team ?? '',
    })
    setErrors({})
  }, [user])

  if (!user) return null

  function set(patch: Partial<typeof form>) {
    setForm((f) => ({ ...f, ...patch }))
  }

  function validate(): Errors {
    const next: Errors = {}
    const username = form.username.trim()
    if (username.length < 3 || username.length > 50) {
      next.username = 'Between 3 and 50 characters.'
    } else if (!USERNAME.test(username)) {
      next.username = 'Letters, digits, underscore, dot and hyphen only.'
    }

    const email = form.email.trim()
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      next.email = 'Enter a valid email address.'
    } else {
      const domain = emailDomainError(email)
      if (domain) next.email = domain
    }

    if (form.full_name.length > 255) next.full_name = 'At most 255 characters.'
    return next
  }

  async function save() {
    if (!user) return
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length > 0) return

    // Only what actually changed. The server treats an omitted field as
    // "leave alone", so sending the whole form would record every field as
    // edited in the audit trail even when nothing moved.
    const edit: UserEdit = {}
    if (form.username.trim() !== user.username) edit.username = form.username.trim()
    if (form.email.trim() !== user.email) edit.email = form.email.trim()
    if ((form.full_name.trim() || null) !== user.full_name) {
      edit.full_name = form.full_name.trim() || null
    }
    if (form.role !== user.role) edit.role = form.role
    if ((form.team || null) !== user.team) edit.team = form.team || null

    if (Object.keys(edit).length === 0) {
      toast.info('No changes', 'Nothing was edited.')
      onClose()
      return
    }

    try {
      await update.mutateAsync({ userId: user.id, edit })
      toast.success('Account updated', `${form.username.trim()} has been saved.`)
      onClose()
    } catch (error) {
      toast.error('Update failed', apiErrorMessage(error))
    }
  }

  // A plain admin never sees the admin tiers in this list because the server
  // only returns what the caller may grant. The current value is added so an
  // administrator's own role still displays when a super_admin opens them.
  const options = Array.from(new Set([...roles, form.role]))

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${user.username}`}
      description="Changes take effect immediately — every request re-reads the account from the database."
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={update.isPending}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Username" required error={errors.username}>
            {({ id }) => (
              <Input
                id={id}
                value={form.username}
                maxLength={50}
                onChange={(e) => set({ username: e.target.value })}
              />
            )}
          </Field>
          <Field label="Email" required error={errors.email}>
            {({ id }) => (
              <Input
                id={id}
                type="email"
                value={form.email}
                maxLength={255}
                onChange={(e) => set({ email: e.target.value })}
              />
            )}
          </Field>
        </div>

        <Field label="Full name" error={errors.full_name}>
          {({ id }) => (
            <Input
              id={id}
              value={form.full_name}
              maxLength={255}
              onChange={(e) => set({ full_name: e.target.value })}
            />
          )}
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label="Role"
            hint={
              isAdmin(user.role) && !isSuperAdmin(actorRole)
                ? 'Only a super administrator can change this.'
                : undefined
            }
          >
            {({ id }) => (
              <Select
                id={id}
                value={form.role}
                disabled={isAdmin(user.role) && !isSuperAdmin(actorRole)}
                onChange={(e) => set({ role: e.target.value })}
              >
                {options.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Team (optional)">
            {({ id }) => (
              <Select id={id} value={form.team ?? ''} onChange={(e) => set({ team: e.target.value })}>
                {TEAMS.map((t) => (
                  <option key={t} value={t}>
                    {t || 'None'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>

        {form.role !== user.role && (
          <p role="alert" className="text-caption text-sev-watch">
            Changing the role from <strong>{user.role}</strong> to{' '}
            <strong>{form.role}</strong> takes effect on this account&apos;s next
            request.
          </p>
        )}
      </div>
    </Modal>
  )
}
