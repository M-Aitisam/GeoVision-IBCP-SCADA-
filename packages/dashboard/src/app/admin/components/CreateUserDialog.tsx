// packages/dashboard/src/app/admin/components/CreateUserDialog.tsx
'use client'

// F7 — admin-side account creation (POST /auth/users, require_admin).
//
// Self-signup (POST /auth/register) exists but always produces an unprivileged
// account, so provisioning a colleague as an operator previously meant asking
// them to register and then promoting them. This is the one-step path.
//
// The password is typed here and sent once over the same HTTPS call the login
// form uses. It is never stored in component state beyond the open dialog,
// never written to the URL, and never logged.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useCreateUser } from '@/hooks/useOperations'
import {
  EMPTY_NEW_USER,
  toCreatePayload,
  validateNewUser,
  type NewUserForm,
  type SignInMethod,
} from '@/lib/newUser'
import { apiErrorMessage } from '@/utils/axios'

const TEAMS = ['', 'geovision', 'flood', 'soil']

export default function CreateUserDialog({
  open,
  onOpenChange,
  roles,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  roles: string[]
}) {
  const create = useCreateUser()
  const toast = useToast()
  const [form, setForm] = useState<NewUserForm>(EMPTY_NEW_USER)
  // Errors appear after the first submit, not while the user is still typing
  // their username for the first time.
  const [submitted, setSubmitted] = useState(false)

  const errors = validateNewUser(form)
  const showErrors = submitted ? errors : {}

  function set(patch: Partial<NewUserForm>) {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function close() {
    // Cleared on close so a password never outlives the dialog.
    setForm(EMPTY_NEW_USER)
    setSubmitted(false)
    onOpenChange(false)
  }

  async function save() {
    setSubmitted(true)
    if (Object.keys(errors).length > 0) return
    try {
      const created = await create.mutateAsync(toCreatePayload(form))
      toast.success(
        'Account created',
        `${created.username} can sign in as ${created.role}.`
      )
      close()
    } catch (error) {
      // The server owns uniqueness: a duplicate username or email arrives as a
      // 400 that no amount of client validation could have predicted.
      toast.error('Could not create the account', apiErrorMessage(error))
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title="New account"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Cancel
          </Button>
          <Button onClick={save} loading={create.isPending}>
            Create account
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Username" required error={showErrors.username}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              autoComplete="off"
              value={form.username}
              onChange={(e) => set({ username: e.target.value })}
            />
          )}
        </Field>
        <Field label="Email" required error={showErrors.email}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              type="email"
              aria-describedby={describedBy}
              aria-invalid={invalid}
              autoComplete="off"
              value={form.email}
              onChange={(e) => set({ email: e.target.value })}
            />
          )}
        </Field>
        <Field label="Full name" error={showErrors.full_name}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              value={form.full_name}
              onChange={(e) => set({ full_name: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Sign-in method"
          hint={
            form.signIn === 'google'
              ? 'Authorizes this email address for Google sign-in. No password is set, and the account is linked on the first sign-in.'
              : 'Sets a password for this account. It cannot then be signed into with Google.'
          }
        >
          {({ id, describedBy }) => (
            <Select
              id={id}
              aria-describedby={describedBy}
              value={form.signIn}
              onChange={(e) => set({ signIn: e.target.value as SignInMethod })}
            >
              <option value="google">Google sign-in</option>
              <option value="password">Username and password</option>
            </Select>
          )}
        </Field>
        {/* Only rendered when a password is actually being set — see
            validateNewUser, which skips the password rules for a Google
            account. */}
        {form.signIn === 'password' && (
          <Field
            label="Temporary password"
            required
            error={showErrors.password}
            hint="Share it out of band. There is no password-reset endpoint, so a forgotten password needs a new account."
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                type="password"
                aria-describedby={describedBy}
                aria-invalid={invalid}
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => set({ password: e.target.value })}
              />
            )}
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Role">
            {({ id }) => (
              <Select id={id} value={form.role} onChange={(e) => set({ role: e.target.value })}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Team (optional)">
            {({ id }) => (
              <Select id={id} value={form.team} onChange={(e) => set({ team: e.target.value })}>
                {TEAMS.map((t) => (
                  <option key={t} value={t}>
                    {t || 'None'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {form.role === 'admin' && (
          <p role="alert" className="text-caption text-sev-high">
            An administrator can read the audit log, and manage operator, user and
            viewer accounts. Only a super administrator can manage other administrators.
          </p>
        )}
      </div>
    </Modal>
  )
}
