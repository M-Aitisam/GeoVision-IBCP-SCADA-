'use client'

// Whether the desktop sidebar is collapsed to icons. A store rather than
// component state because every page mounts its own shell: the choice has to
// survive a navigation without a flash of the other width.
import { useEffect } from 'react'
import { create } from 'zustand'

const KEY = 'gv.sidebar.collapsed'

interface SidebarState {
  collapsed: boolean
  loaded: boolean
  toggle: () => void
}

export const useSidebarStore = create<SidebarState>((set, get) => ({
  collapsed: false,
  loaded: false,
  toggle: () => {
    const collapsed = !get().collapsed
    set({ collapsed })
    try {
      window.localStorage.setItem(KEY, collapsed ? '1' : '0')
    } catch {
      // Storage blocked: the choice lasts until the tab is closed.
    }
  },
}))

export function useSidebar(): SidebarState {
  const state = useSidebarStore()
  const { loaded } = state
  // After mount, so the first client render matches the static HTML.
  useEffect(() => {
    if (loaded) return
    let collapsed = false
    try {
      collapsed = window.localStorage.getItem(KEY) === '1'
    } catch {
      // Storage blocked: start expanded.
    }
    useSidebarStore.setState({ collapsed, loaded: true })
  }, [loaded])
  return state
}
