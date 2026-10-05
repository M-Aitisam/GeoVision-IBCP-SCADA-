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

// jsdom cannot navigate, so any assignment to location.href prints a long
// "Not implemented: navigation" stack to stderr. The axios interceptor does
// exactly that on a 401, which several page tests provoke deliberately, so the
// suite was emitting a wall of noise for behaviour that is working correctly.
//
// Replaced with a plain object carrying the same shape, so the interceptor's
// pathname checks still read sensibly and a test can assert on `href` if it
// ever needs to.
if (typeof window !== 'undefined') {
  const stub = {
    href: 'http://localhost/',
    pathname: '/',
    search: '',
    hash: '',
    origin: 'http://localhost',
    protocol: 'http:',
    host: 'localhost',
    hostname: 'localhost',
    port: '',
    assign: () => {},
    replace: () => {},
    reload: () => {},
    toString: () => 'http://localhost/',
  }
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: stub as unknown as Location,
  })
}

// jsdom ships no canvas implementation, so getContext throws a long
// "Not implemented" stack. HeroCanvas is written to cope with a null context
// (that is one of its tests), so the correct stub is one that returns null
// quietly rather than installing the heavyweight `canvas` package for a
// decorative background.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as unknown as HTMLCanvasElement['getContext']
}

if (!global.ResizeObserver) {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
