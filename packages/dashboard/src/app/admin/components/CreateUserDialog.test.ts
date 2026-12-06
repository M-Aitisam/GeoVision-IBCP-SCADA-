// packages/dashboard/src/app/admin/components/CreateUserDialog.test.ts
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it } from 'vitest'
import { fieldForServerError } from './CreateUserDialog'

function refused(status: number, detail: unknown) {
  const config = { headers: {} } as InternalAxiosRequestConfig
  const res = { status, statusText: '', data: { detail }, headers: {}, config } as AxiosResponse
  return new AxiosError('failed', String(status), config, null, res)
}

describe('fieldForServerError', () => {
  it('pins a refused create to the field to fix', () => {
    expect(fieldForServerError(refused(400, 'Username already exists'), 'Username already exists')).toBe('username')
    expect(fieldForServerError(refused(400, 'Email already exists'), 'Email already exists')).toBe('email')
    expect(fieldForServerError(refused(422, 'unknown district: X'), 'unknown district: X')).toBe('region_id')
    expect(
      fieldForServerError(
        refused(422, [{ loc: ['body', 'password'], msg: 'Value error, password must not contain the username' }]),
        'Value error, password must not contain the username'
      )
    ).toBe('password')
  })

  it('leaves session and server problems to the toast', () => {
    expect(fieldForServerError(refused(401, 'Could not validate credentials'), 'x username')).toBeNull()
    expect(fieldForServerError(refused(500, 'boom'), 'username')).toBeNull()
    expect(fieldForServerError(new Error('network'), 'username')).toBeNull()
  })
})
