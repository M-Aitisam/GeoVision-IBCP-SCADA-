// packages/dashboard/src/components/ui/Toast.tsx
'use client'

// One toast system for the whole app.
//
// Toasts confirm what the SERVER did. Callers raise a success toast only after
// a successful response. Nothing in this module is optimistic.
import { AnimatePresence, m } from 'framer-motion'
import { CheckCircle2, Info, X, XCircle } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { cn } from '@/lib/cn'

export type ToastKind = 'success' | 'error' | 'info'

interface ToastItem {
  id: number
  kind: ToastKind
  title: string
  description?: string
}

interface ToastApi {
  notify: (kind: ToastKind, title: string, description?: string) => void
  success: (title: string, description?: string) => void
  error: (title: string, description?: string) => void
  info: (title: string, description?: string) => void
}

const ToastContext = createContext<ToastApi | null>(null)

// Errors stay until dismissed: an operator who looked away must still see
// that an action failed.
const AUTO_DISMISS_MS: Record<ToastKind, number | null> = {
  success: 5000,
  info: 6000,
  error: null,
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((t) => t.id !== id))
  }, [])

  const notify = useCallback(
    (kind: ToastKind, title: string, description?: string) => {
      const id = nextId.current++
      // Keep at most four on screen; the oldest scrolls away first.
      setItems((current) => [...current.slice(-3), { id, kind, title, description }])
      const ttl = AUTO_DISMISS_MS[kind]
      if (ttl) window.setTimeout(() => dismiss(id), ttl)
    },
    [dismiss]
  )

  const api = useMemo<ToastApi>(
    () => ({
      notify,
      success: (t, d) => notify('success', t, d),
      error: (t, d) => notify('error', t, d),
      info: (t, d) => notify('info', t, d),
    }),
    [notify]
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        // Polite for success/info; errors carry role="alert" individually.
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-toast flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      >
        <AnimatePresence initial={false} mode="popLayout">
        {items.map((t) => {
          const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? XCircle : Info
          return (
            <m.div
              key={t.id}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 24 }}
              role={t.kind === 'error' ? 'alert' : 'status'}
              className={cn(
                'pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-surface-raised p-3 shadow-lg',
                t.kind === 'error' ? 'border-sev-critical/40' : 'border-line'
              )}
            >
              <Icon
                aria-hidden="true"
                className={cn(
                  'mt-0.5 h-4 w-4 shrink-0',
                  t.kind === 'success' && 'text-sev-ok',
                  t.kind === 'error' && 'text-sev-critical',
                  t.kind === 'info' && 'text-accent'
                )}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-content">{t.title}</p>
                {t.description && (
                  <p className="mt-0.5 break-words text-caption text-content-muted">
                    {t.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="rounded-sm p-0.5 text-content-subtle hover:text-content"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </m.div>
          )
        })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  )
}

/** Throws outside the provider, so a missing provider fails loudly in dev. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast must be used inside <ToastProvider>')
  return api
}
