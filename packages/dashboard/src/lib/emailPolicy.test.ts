// packages/dashboard/src/lib/emailPolicy.test.ts
// Mirrors the provider-typo cases in backend tests/test_auth_validation.py.
import { describe, expect, it } from 'vitest'
import { emailError, providerTypo } from './emailPolicy'

describe('misspelled mail providers', () => {
  it.each([
    ['hasnatofficer1@gmai.com', 'gmail.com'],
    ['a@gmial.com', 'gmail.com'],
    ['a@gamil.com', 'gmail.com'],
    ['a@gmaill.com', 'gmail.com'],
    ['a@gmail.co', 'gmail.com'],
    ['a@gmail.pk', 'gmail.com'],
    ['a@gmai.com.pk', 'gmail.com'],
    ['a@hotmial.com', 'hotmail.com'],
    ['a@yaho.com', 'yahoo.com'],
    ['a@outlok.com', 'outlook.com'],
  ])('refuses %s and suggests %s', (address, suggestion) => {
    expect(emailError(address)).toContain(`did you mean ${address.split('@')[0]}@${suggestion}`)
  })

  it.each(['a@gmail.com', 'a@mail.com', 'a@email.com', 'a@ymail.com', 'a@hotmail.co.uk', 'a@pu.edu.pk', 'a@nespak.com.pk'])(
    'accepts the real domain %s',
    (address) => {
      expect(emailError(address)).toBeNull()
    }
  )

  it('is null for a domain nowhere near a provider', () => {
    expect(providerTypo('geovision.org')).toBeNull()
  })
})
