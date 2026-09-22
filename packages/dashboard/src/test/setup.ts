// packages/dashboard/src/test/setup.ts
import '@testing-library/jest-dom/vitest'

// jsdom implements neither of these, and Leaflet/Recharts both reach for them
// during render. Stubbing here keeps every component test from having to.
// Guarded: a test may opt into the node environment (the PDF render test),
// where there is no window at all.
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

if (!global.ResizeObserver) {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
