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
import { useQuery } from '@tanstack/react-query'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useCreateUser } from '@/hooks/useOperations'
import {
  EMPTY_NEW_USER,
  FIELD_OFFICER_ROLE,
  PASSWORD_RULES,
  creatableRoles,
  isDistrictRole,
  toCreatePayload,
  validateNewUser,
  type NewUserForm,
  type SignInMethod,
} from '@/lib/newUser'
import { officerApi } from '@/services/api/officerApi'
import axios from 'axios'
import { apiErrorMessage } from '@/utils/axios'
import DistrictPicker, { districtLabel } from './DistrictPicker'

const TEAMS = ['', 'geovision', 'flood', 'soil']

type FieldErrors = Partial<Record<keyof NewUserForm, string>>

/**
 * Which form field a refused create is about, read from the server's message
 * (or, for a 422, the field named in its location), so the error can be shown
 * where it is fixed. Null for anything not tied to one field (a session or
 * server problem), which is then only toasted.
 */
export function fieldForServerError(error: unknown, message: string): keyof NewUserForm | null {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status
    if (status !== 400 && status !== 422) return null
    const detail = error.response?.data?.detail
    const loc = Array.isArray(detail) ? detail[0]?.loc : null
    const named = Array.isArray(loc) ? String(loc[loc.length - 1]) : ''
    const fields: (keyof NewUserForm)[] = ['username', 'email', 'password', 'full_name', 'role', 'region_id']
    if ((fields as string[]).includes(named)) return named as keyof NewUserForm
  } else {
    return null
  }
  const text = message.toLowerCase()
  if (/district|region/.test(text)) return 'region_id'
  if (/full name/.test(text)) return 'full_name'
  if (/password/.test(text)) return 'password'
  if (/username/.test(text)) return 'username'
  if (/email/.test(text)) return 'email'
  return null
}

/** Role values are identifiers; the dropdown shows them as words. */
function roleLabel(role: string): string {
  return role === FIELD_OFFICER_ROLE ? 'field officer' : role.replace(/_/g, ' ')
}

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
  // A field's error appears once the administrator has left that field (or
  // pressed Create), not while they are still typing it for the first time.
  const [submitted, setSubmitted] = useState(false)
  const [touched, setTouched] = useState<Partial<Record<keyof NewUserForm, true>>>({})
  // What the server refused (a duplicate username, an unknown district),
  // pinned to the field it concerns and cleared as soon as that field changes.
  const [serverErrors, setServerErrors] = useState<FieldErrors>({})

  const errors = validateNewUser(form)
  const showErrors: FieldErrors = { ...serverErrors }
  for (const key of Object.keys(errors) as (keyof NewUserForm)[]) {
    if (submitted || touched[key]) showErrors[key] = errors[key]
  }
  const touch = (key: keyof NewUserForm) => () => setTouched((prev) => ({ ...prev, [key]: true }))
  const isOfficer = isDistrictRole(form.role)
  const who = form.role === FIELD_OFFICER_ROLE ? 'officer' : 'operator'
  // field officer, operator, user — narrowed to what this administrator may
  // grant. `user` is the default (EMPTY_NEW_USER). There is no super_admin
  // option: the one super administrator is the seeded account.
  const roleOptions = creatableRoles(roles)

  // The same query (and cache) the officer assignments panel uses. Only
  // fetched once Field Officer is chosen.
  const districts = useQuery({
    queryKey: ['admin', 'all-districts'],
    queryFn: officerApi.allDistricts,
    staleTime: 3_600_000,
    enabled: open && isOfficer,
  })
  const districtRows = districts.data?.districts ?? []
  const chosenDistrict = districtRows.find((d) => d.region_id === form.region_id)

  function set(patch: Partial<NewUserForm>) {
    setForm((prev) => ({ ...prev, ...patch }))
    setServerErrors((prev) => {
      const next = { ...prev }
      for (const key of Object.keys(patch) as (keyof NewUserForm)[]) delete next[key]
      return next
    })
  }

  function close() {
    // Cleared on close so a password never outlives the dialog.
    setForm(EMPTY_NEW_USER)
    setSubmitted(false)
    setTouched({})
    setServerErrors({})
    onOpenChange(false)
  }

  async function save() {
    setSubmitted(true)
    if (Object.keys(errors).length > 0) return
    try {
      const created = await create.mutateAsync(toCreatePayload(form))
      toast.success(
        'Account created',
        chosenDistrict
          ? `${created.username} can sign in as ${roleLabel(created.role)} for ${districtLabel(chosenDistrict)}.`
          : `${created.username} can sign in as ${roleLabel(created.role)}.`
      )
      close()
    } catch (error) {
      // The server owns uniqueness: a duplicate username or email arrives as a
      // 400 that no amount of client validation could have predicted. Shown on
      // the field as well as in the toast, so it is clear what to change.
      const message = apiErrorMessage(error)
      const field = fieldForServerError(error, message)
      if (field) setServerErrors({ [field]: message })
      toast.error('Could not create the account', message)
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
              onBlur={touch('username')}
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
              onBlur={touch('email')}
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
              onBlur={touch('full_name')}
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
            hint={`${PASSWORD_RULES} Share it out of band; a forgotten password is reset by an administrator.`}
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                type="password"
                aria-describedby={describedBy}
                aria-invalid={invalid}
                autoComplete="new-password"
                value={form.password}
                onBlur={touch('password')}
                onChange={(e) => set({ password: e.target.value })}
              />
            )}
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Role">
            {({ id }) => (
              <Select
                id={id}
                value={form.role}
                // Changing role drops the district: it is chosen per role.
                onChange={(e) => set({ role: e.target.value, region_id: '' })}
              >
                {roleOptions.map((r) => (
                  <option key={r} value={r}>
                    {roleLabel(r)}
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
        {isOfficer && (
          <Field
            label="Assign District"
            required
            error={showErrors.region_id}
            hint={
              chosenDistrict
                ? who === 'operator'
                  ? `This operator will triage reports, see alerts and KPIs, and be notified for ${districtLabel(chosenDistrict)} only.`
                  : `This officer will see data and alerts for ${districtLabel(chosenDistrict)} only.`
                : `Type to search, or open the list to browse. The ${who} sees only this district.`
            }
          >
            {({ id, describedBy, invalid }) => (
              <DistrictPicker
                id={id}
                describedBy={describedBy}
                invalid={invalid}
                districts={districtRows}
                value={form.region_id}
                onChange={(regionId) => set({ region_id: regionId })}
                loading={districts.isLoading}
                error={districts.isError ? `Could not load districts: ${apiErrorMessage(districts.error)}` : null}
                onRetry={() => void districts.refetch()}
              />
            )}
          </Field>
        )}
      </div>
    </Modal>
  )
}
