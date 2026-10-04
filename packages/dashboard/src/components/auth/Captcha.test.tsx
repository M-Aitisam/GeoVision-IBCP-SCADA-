// packages/dashboard/src/components/auth/Captcha.test.tsx
import { createRef } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
    vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('offline'))
    const onChange = vi.fn()
    render(<Captcha onChange={onChange} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/i)
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ id: expect.anything() }))
  })
})
