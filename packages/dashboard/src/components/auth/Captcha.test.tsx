// packages/dashboard/src/components/auth/Captcha.test.tsx
import { createRef } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AxiosError, AxiosHeaders } from 'axios'
import apiClient from '@/utils/axios'
import Captcha, { type CaptchaHandle } from './Captcha'

const challenge = (id: string) => ({
  data: { captcha_id: id, image: `data:image/svg+xml;base64,${id}`, expires_in: 300, length: 6 },
})

afterEach(() => vi.restoreAllMocks())

describe('Captcha', () => {
  it('shows the server image and reports a value only once the full code is typed', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(challenge('c1'))
    const onChange = vi.fn()
    render(<Captcha onChange={onChange} />)

    const img = await screen.findByRole('img', { name: /security code/i })
    expect(img).toHaveAttribute('src', 'data:image/svg+xml;base64,c1')

    const input = screen.getByRole('textbox', { name: /^security code/i })
    await userEvent.type(input, 'k7q w3')
    expect(onChange).toHaveBeenLastCalledWith(null)
    await userEvent.type(input, 'n')
    // Normalised: upper-case, spaces removed.
    expect(onChange).toHaveBeenLastCalledWith({ id: 'c1', answer: 'K7QW3N' })
  })

  it('fetches a new code on refresh and clears the old answer', async () => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValueOnce(challenge('c1'))
      .mockResolvedValueOnce(challenge('c2'))
    const onChange = vi.fn()
    render(<Captcha onChange={onChange} />)
    await screen.findByRole('img', { name: /security code/i })
    await userEvent.type(screen.getByRole('textbox', { name: /^security code/i }), 'ABCDEF')

    await userEvent.click(screen.getByRole('button', { name: /new security code/i }))
    await waitFor(() =>
      expect(screen.getByRole('img', { name: /security code/i })).toHaveAttribute(
        'src',
        'data:image/svg+xml;base64,c2'
      )
    )
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('textbox', { name: /^security code/i })).toHaveValue('')
    expect(onChange).toHaveBeenLastCalledWith(null)
  })

  it('reset() from the parent issues a new code', async () => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValueOnce(challenge('c1'))
      .mockResolvedValueOnce(challenge('c2'))
    const ref = createRef<CaptchaHandle>()
    render(<Captcha ref={ref} onChange={vi.fn()} />)
    await screen.findByRole('img', { name: /security code/i })
    await act(async () => ref.current?.reset())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })

  it('explains a load failure and never reports a value', async () => {
    const get = vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('offline'))
    const onChange = vi.fn()
    render(<Captcha onChange={onChange} />)
    // One quiet retry first, then the error with its cause.
    const alert = await screen.findByRole('alert', {}, { timeout: 4000 })
    expect(alert).toHaveTextContent(/could not be loaded/i)
    expect(alert).toHaveTextContent(/could not be reached/i)
    expect(get).toHaveBeenCalledTimes(2)
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ id: expect.anything() }))
  })

  it('recovers on its own from one dropped request', async () => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockRejectedValueOnce(new Error('cold start'))
      .mockResolvedValueOnce(challenge('c9'))
    render(<Captcha onChange={vi.fn()} />)
    const img = await screen.findByRole('img', { name: /security code/i }, { timeout: 4000 })
    expect(img).toHaveAttribute('src', 'data:image/svg+xml;base64,c9')
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not retry when rate limited, and says to wait', async () => {
    const tooMany = new AxiosError('429', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 429,
      statusText: 'Too Many Requests',
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() },
    })
    const get = vi.spyOn(apiClient, 'get').mockRejectedValue(tooMany)
    render(<Captcha onChange={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/wait a minute/i)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('disables refresh while a code is loading, so clicks cannot pile up', async () => {
    let release: (v: unknown) => void = () => {}
    vi.spyOn(apiClient, 'get').mockReturnValue(new Promise((r) => (release = r)) as never)
    render(<Captcha onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: /new security code/i })).toBeDisabled()
    await act(async () => release(challenge('c1')))
    await waitFor(() => expect(screen.getByRole('button', { name: /new security code/i })).toBeEnabled())
  })
})
