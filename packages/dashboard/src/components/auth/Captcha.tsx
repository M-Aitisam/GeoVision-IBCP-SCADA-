// packages/dashboard/src/components/auth/Captcha.tsx
'use client'

// Alphanumeric CAPTCHA for the sign-in and register forms.
//
// The image comes from GET /auth/captcha and is drawn on the server as vector
// strokes, so the code is not present anywhere in the page. The backend checks
// the typed answer before it looks at any credential, and every code allows
// exactly one guess — so after any failed attempt the parent calls reset() and
// the user gets a new code. Disabling the submit button here is a convenience;
// the server is the check.
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { RefreshCw } from 'lucide-react'
import { isAxiosError } from 'axios'
import apiClient from '@/utils/axios'
import { cn } from '@/lib/cn'

export interface CaptchaValue {
  id: string
  answer: string
}

export interface CaptchaHandle {
  /** Discard the current code and fetch a new one. */
  reset: () => void
}

interface Challenge {
  captcha_id: string
  image: string
  expires_in: number
  length: number
}

interface CaptchaProps {
  /** Called with the challenge id + answer once a full code is typed, else null. */
  onChange: (value: CaptchaValue | null) => void
  labelClassName?: string
  inputClassName?: string
}

// Renew a little before the server-side expiry so a code never dies on submit.
const RENEW_MARGIN_S = 15
// One quiet retry covers a serverless cold start or a dropped connection.
const RETRY_DELAY_MS = 1500

/** Why a code could not be fetched, in words the user can act on. */
export function captchaLoadError(error: unknown): { message: string; retry: boolean } {
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status === 429) {
    return {
      message: 'Too many new codes were requested. Wait a minute, then use the refresh button.',
      retry: false,
    }
  }
  if (status === undefined) {
    return {
      message: 'The server could not be reached. Check your connection, then use the refresh button.',
      retry: true,
    }
  }
  return {
    message: 'The server could not create a code. Use the refresh button to try again.',
    retry: status >= 500,
  }
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

const Captcha = forwardRef<CaptchaHandle, CaptchaProps>(function Captcha(
  { onChange, labelClassName, inputClassName },
  ref
) {
  const inputId = useId()
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [answer, setAnswer] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    // Only the latest request may land: a slow response for an older code
    // must not overwrite a newer one.
    const request = ++requestRef.current
    setLoading(true)
    setLoadError(null)
    setAnswer('')
    onChangeRef.current(null)
    try {
      let data: Challenge
      try {
        ;({ data } = await apiClient.get<Challenge>('/auth/captcha'))
      } catch (first) {
        if (!captchaLoadError(first).retry || request !== requestRef.current) throw first
        await wait(RETRY_DELAY_MS)
        if (request !== requestRef.current) return
        ;({ data } = await apiClient.get<Challenge>('/auth/captcha'))
      }
      if (request === requestRef.current) setChallenge(data)
    } catch (error) {
      if (request === requestRef.current) {
        setChallenge(null)
        setLoadError(captchaLoadError(error).message)
      }
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [])

  useImperativeHandle(ref, () => ({ reset: () => void load() }), [load])

  useEffect(() => {
    void load()
    // A plain counter, not a DOM node, so reading it at cleanup is intended.
    const requests = requestRef
    return () => {
      // Invalidate any in-flight request from this mount.
      requests.current++
    }
  }, [load])

  useEffect(() => {
    if (!challenge) return
    const ms = Math.max(challenge.expires_in - RENEW_MARGIN_S, 30) * 1000
    const timer = window.setTimeout(() => void load(), ms)
    return () => window.clearTimeout(timer)
  }, [challenge, load])

  const handleInput = (raw: string) => {
    const value = raw.replace(/\s+/g, '').toUpperCase()
    setAnswer(value)
    const complete = challenge && value.length === challenge.length
    onChangeRef.current(complete ? { id: challenge.captcha_id, answer: value } : null)
  }

  const length = challenge?.length ?? 6

  return (
    <div className="space-y-1.5">
      <label
        htmlFor={inputId}
        className={cn('block text-label font-medium text-content-muted', labelClassName)}
      >
        Security code
        <span className="ml-0.5 text-sev-critical" aria-hidden="true">
          *
        </span>
      </label>

      <div className="flex items-center gap-2">
        {/* Fixed box so the form does not jump while the image loads. */}
        <div className="flex h-16 w-[200px] max-w-full shrink items-center justify-center overflow-hidden rounded border border-line bg-[#eef2f7]">
          {challenge && !loading ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={challenge.image}
              alt="Security code: type the characters shown"
              width={200}
              height={64}
              loading="lazy"
              decoding="async"
              className="h-full w-full select-none"
              draggable={false}
            />
          ) : loadError ? (
            <span className="px-2 text-center text-caption text-sev-critical">
              Could not load the code
            </span>
          ) : (
            <RefreshCw className="h-4 w-4 animate-spin text-slate-500" aria-hidden="true" />
          )}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Get a new security code"
          title="Get a new code"
          className="rounded p-2 text-content-subtle transition-colors hover:text-content disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <input
        id={inputId}
        type="text"
        value={answer}
        onChange={(e) => handleInput(e.target.value)}
        maxLength={length + 4}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder={`Enter the ${length} characters`}
        required
        className={cn(
          'h-9 w-full rounded border border-line bg-surface px-3 text-sm uppercase tracking-[0.25em] text-content placeholder:normal-case placeholder:tracking-normal placeholder:text-content-subtle',
          inputClassName
        )}
      />
      {loadError && (
        <p role="alert" className="text-caption text-sev-critical">
          The security code could not be loaded. {loadError}
        </p>
      )}
    </div>
  )
})

export default Captcha
