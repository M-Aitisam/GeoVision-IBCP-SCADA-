// packages/dashboard/src/lib/urlState.ts
'use client'

// Filter state that survives a copy-pasted link (F7 step 19:
// /admin/users?role=admin, /admin/audit-logs?action=user.).
//
// Deliberately not `useSearchParams`: next.config.js uses `output: 'export'`,
// and a client component reading useSearchParams has to sit inside a Suspense
// boundary or the static build fails on that route. Reading
// `window.location.search` once and writing back with `history.replaceState`
// gives the same shareable URL with no render-blocking boundary, and
// replaceState (not pushState) keeps Back leaving the page rather than walking
// backwards through every keystroke in the search box.
import { useCallback, useEffect, useRef, useState } from 'react'

export type UrlState<K extends string> = Record<K, string>

function readParams<K extends string>(defaults: UrlState<K>): UrlState<K> {
  // Runs during the static prerender too, where there is no location.
  if (typeof window === 'undefined') return defaults
  const params = new URLSearchParams(window.location.search)
  const next = { ...defaults }
  for (const key of Object.keys(defaults) as K[]) {
    const value = params.get(key)
    if (value !== null) next[key] = value
  }
  return next
}

/**
 * State mirrored into the query string.
 *
 * Keys absent from the URL keep their default, and a value equal to its default
 * is removed from the URL rather than written as an empty parameter, so an
 * unfiltered page has a clean address.
 */
export function useUrlState<K extends string>(
  defaults: UrlState<K>
): [UrlState<K>, (patch: Partial<UrlState<K>>) => void] {
  // The defaults object is typically an inline literal, so a new reference
  // every render. Pinning it keeps the effect below from looping.
  const pinned = useRef(defaults)
  const [state, setState] = useState<UrlState<K>>(defaults)

  // Applied after mount, not in the initializer: the server-rendered HTML must
  // match the first client render, and it cannot know the query string.
  useEffect(() => {
    setState(readParams(pinned.current))
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    for (const key of Object.keys(pinned.current) as K[]) {
      if (state[key] && state[key] !== pinned.current[key]) params.set(key, state[key])
      else params.delete(key)
    }
    const query = params.toString()
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}`
    )
  }, [state])

  const update = useCallback((patch: Partial<UrlState<K>>) => {
    setState((prev) => ({ ...prev, ...patch }))
  }, [])

  return [state, update]
}
