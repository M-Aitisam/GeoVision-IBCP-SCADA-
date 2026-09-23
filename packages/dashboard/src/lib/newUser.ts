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

export interface NewUserForm {
  username: string
  email: string
  password: string
  full_name: string
  role: string
  team: string
}

export const EMPTY_NEW_USER: NewUserForm = {
  username: '',
  email: '',
  password: '',
  full_name: '',
  role: 'user',
  team: '',
}

/** Same pattern the server enforces: 3–50 of letters, digits, _ . - */
const USERNAME = /^[A-Za-z0-9_.-]+$/
const PASSWORD_MIN = 8
/** bcrypt truncates past 72 *bytes*, so the limit is measured in bytes. */
const PASSWORD_MAX_BYTES = 72

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

/** Field name → message, for the fields that are wrong. Empty means valid. */
export function validateNewUser(form: NewUserForm): Partial<Record<keyof NewUserForm, string>> {
  const errors: Partial<Record<keyof NewUserForm, string>> = {}

  const username = form.username.trim()
  if (username.length < 3 || username.length > 50) {
    errors.username = 'Between 3 and 50 characters.'
  } else if (!USERNAME.test(username)) {
    errors.username = 'Letters, digits, underscore, dot and hyphen only.'
  }

  const email = form.email.trim()
  // Deliberately loose: the server owns address validation, and a strict
  // pattern here would reject addresses that are actually deliverable.
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    errors.email = 'Enter a valid email address.'
  }

  if (form.password.length < PASSWORD_MIN) {
    errors.password = `At least ${PASSWORD_MIN} characters.`
  } else if (byteLength(form.password) > PASSWORD_MAX_BYTES) {
    errors.password = `At most ${PASSWORD_MAX_BYTES} bytes (accented characters count as more than one).`
  }

  if (form.full_name.length > 255) {
    errors.full_name = 'At most 255 characters.'
  }

  return errors
}

/** The request body, with blank optional fields sent as null rather than ''. */
export function toCreatePayload(form: NewUserForm) {
  return {
    username: form.username.trim(),
    email: form.email.trim(),
    password: form.password,
    full_name: form.full_name.trim() || null,
    role: form.role,
    team: form.team.trim() || null,
  }
}
