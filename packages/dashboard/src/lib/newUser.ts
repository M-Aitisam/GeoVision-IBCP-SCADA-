// packages/dashboard/src/lib/newUser.ts
//
// Client-side validation for admin account creation. It mirrors
// RegisterRequest/CreateUserRequest in packages/backend/app/api/v1/endpoints/auth.py
// so a mistake is caught before a round trip — it does NOT replace the server's
// checks, which remain authoritative and are the reason a 400 is still handled
// at the call site.
//
// In `lib` rather than beside the page because an App Router `page.tsx` may only
// export `default` and framework names, and because the rules are worth testing
// without mounting a form.

/**
 * How the account's owner will sign in.
 *
 * `google` provisions the account with no password, which is what authorises
 * that email address for Google sign-in: the server links the Google subject id
 * on first sign-in. `password` sets a password and leaves the account
 * unclaimable by Google, which is the protection against someone who controls
 * the mailbox taking over an existing account.
 */
export type SignInMethod = 'google' | 'password'

export interface NewUserForm {
  username: string
  email: string
  signIn: SignInMethod
  password: string
  full_name: string
  role: string
  team: string
  /** The district a field officer is assigned to (region_id); '' for other roles. */
  region_id: string
}

/** The role whose accounts work in an assigned district. */
export const FIELD_OFFICER_ROLE = 'field_officer'

export const EMPTY_NEW_USER: NewUserForm = {
  username: '',
  email: '',
  // Google is the common case: this platform's users sign in with Google, and a
  // provisioned password has to be shared out of band to be useful.
  signIn: 'google',
  password: '',
  full_name: '',
  role: 'user',
  team: '',
  region_id: '',
}

import { emailError } from './emailPolicy'

/**
 * Roles an account can be created with, in dropdown order. Mirrors
 * CREATABLE_ROLES in packages/backend/app/api/v1/endpoints/auth.py. `admin`
 * and `viewer` still exist for accounts that already hold them, but new
 * accounts are not given either.
 */
export const CREATABLE_ROLES = ['super_admin', FIELD_OFFICER_ROLE, 'operator', 'user'] as const

/**
 * The create-form dropdown: CREATABLE_ROLES, in that order, narrowed to what
 * the server says this administrator may grant (a plain admin cannot create a
 * super_admin). `user`, the default, is always offered.
 */
export function creatableRoles(grantable: readonly string[] | null | undefined): string[] {
  const allowed = new Set(grantable ?? [])
  return CREATABLE_ROLES.filter((r) => r === 'user' || allowed.has(r))
}

/** Same pattern the server enforces: 3–50 of letters, digits, _ . - */
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const PASSWORD_MIN = 8

/**
 * Rules for a username being chosen. Mirrors USERNAME_PATTERN and
 * validate_new_username on the server: 3–50 characters, letters, digits and
 * _ . - only, and both letters and digits (john123, ali_99).
 */
export function usernameError(raw: string): string | null {
  const username = raw.trim()
  if (username.length < 3 || username.length > 50) return 'Between 3 and 50 characters.'
  if (!USERNAME.test(username)) return 'Letters, digits, underscore, dot and hyphen only, starting with a letter or digit.'
  if (!/[A-Za-z]/.test(username) || !/[0-9]/.test(username)) {
    return 'Must contain both letters and digits (for example: ali_99).'
  }
  return null
}

/**
 * Mirrors validate_full_name on the server: letters (any script, so Urdu
 * names work) and spaces only. Blank is allowed — the field is optional.
 */
// Built at runtime: the `u` flag is newer than this project's TS target, but
// every supported browser has it.
const FULL_NAME = new RegExp('^\\p{L}+(?: \\p{L}+)*$', 'u')

export function fullNameError(raw: string): string | null {
  const name = raw.trim().split(/\s+/).join(' ')
  if (!name) return null
  if (name.length > 100) return 'At most 100 characters.'
  if (!FULL_NAME.test(name)) return 'Letters and spaces only — no digits or special characters.'
  return null
}

/** Kept for existing callers; the full rules now live in emailPolicy. */
export function emailDomainError(email: string): string | null {
  return emailError(email)
}

/**
 * Mirrors validate_password_strength on the server: three character classes.
 * Returns an error message, or null when the password is acceptable.
 */
export function passwordStrengthError(password: string): string | null {
  const classes =
    Number(/[a-z]/.test(password)) +
    Number(/[A-Z]/.test(password)) +
    Number(/[0-9]/.test(password))
  return classes < 3
    ? 'Must mix lower case letters, upper case letters and digits.'
    : null
}
/** bcrypt truncates past 72 *bytes*, so the limit is measured in bytes. */
const PASSWORD_MAX_BYTES = 72

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

/**
 * Every rule a password must satisfy, in the order that gives the most useful
 * message: too short, too long for bcrypt, then too simple. Returns null when
 * the password is acceptable.
 *
 * Exported because the same three rules apply wherever a password is set, not
 * only when an administrator provisions an account — /change-password uses it
 * too. Restating them there would be two copies to keep in step with
 * validate_password_strength on the server, which is the one that actually
 * decides.
 */
export function passwordError(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `At least ${PASSWORD_MIN} characters.`
  if (byteLength(password) > PASSWORD_MAX_BYTES) {
    return `At most ${PASSWORD_MAX_BYTES} bytes (accented characters count as more than one).`
  }
  return passwordStrengthError(password)
}

/** Field name → message, for the fields that are wrong. Empty means valid. */
export function validateNewUser(form: NewUserForm): Partial<Record<keyof NewUserForm, string>> {
  const errors: Partial<Record<keyof NewUserForm, string>> = {}

  const username = usernameError(form.username)
  if (username) errors.username = username

  const email = emailError(form.email)
  if (email) errors.email = email

  // Only validated when a password is actually being set. A Google account is
  // provisioned without one, and demanding a password the server will discard
  // would be a field the administrator fills in for nothing.
  if (form.signIn === 'password') {
    const bad = passwordError(form.password)
    if (bad) errors.password = bad
  }

  const fullName = fullNameError(form.full_name)
  if (fullName) errors.full_name = fullName

  // Mirrors create_user on the server, which refuses a field officer without
  // a district: the officer dashboard would have nothing to show.
  if (form.role === FIELD_OFFICER_ROLE && !form.region_id) {
    errors.region_id = 'Assign a district to this field officer.'
  }

  return errors
}

/** The request body, with blank optional fields sent as null rather than ''. */
export function toCreatePayload(form: NewUserForm) {
  return {
    username: form.username.trim(),
    email: form.email.trim(),
    // Omitted entirely for a Google account. Sending '' would be rejected by
    // the server's min_length, and sending null is what marks the account as
    // password-less and therefore Google-claimable.
    password: form.signIn === 'password' ? form.password : null,
    full_name: form.full_name.trim() || null,
    role: form.role,
    team: form.team.trim() || null,
    // Only a field officer carries a district; the server refuses one on any
    // other role, so a stale selection is never sent.
    region_id: form.role === FIELD_OFFICER_ROLE ? form.region_id || null : null,
  }
}
