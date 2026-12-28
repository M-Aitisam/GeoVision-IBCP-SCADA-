// packages/dashboard/tailwind.config.js
//
// Semantic tokens only. Components should reach for `bg-surface`, `text-muted`
// or `border-strong` rather than `bg-slate-900` — a palette change then happens
// in one CSS file instead of across a hundred class strings.
//
// Every colour is `hsl(var(--token) / <alpha-value>)` so opacity modifiers keep
// working: `bg-surface/60` is only composable if the value is not a fixed hex.
//
// The default Tailwind palette is deliberately left intact. The existing
// GeoVision components are built on slate/emerald/amber classes and work
// correctly; this config is additive so nothing has to be migrated in one
// sweep, and nothing that already works breaks.

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ['class', '[data-theme="dark"]'],
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        canvas: 'hsl(var(--gv-canvas) / <alpha-value>)',
        surface: {
          DEFAULT: 'hsl(var(--gv-surface) / <alpha-value>)',
          raised: 'hsl(var(--gv-surface-raised) / <alpha-value>)',
          sunken: 'hsl(var(--gv-surface-sunken) / <alpha-value>)',
        },
        line: {
          DEFAULT: 'hsl(var(--gv-border) / <alpha-value>)',
          strong: 'hsl(var(--gv-border-strong) / <alpha-value>)',
          subtle: 'hsl(var(--gv-border-subtle) / <alpha-value>)',
        },
        content: {
          DEFAULT: 'hsl(var(--gv-text) / <alpha-value>)',
          muted: 'hsl(var(--gv-text-muted) / <alpha-value>)',
          subtle: 'hsl(var(--gv-text-subtle) / <alpha-value>)',
          inverse: 'hsl(var(--gv-text-inverse) / <alpha-value>)',
        },
        brand: {
          DEFAULT: 'hsl(var(--gv-primary) / <alpha-value>)',
          hover: 'hsl(var(--gv-primary-hover) / <alpha-value>)',
          fg: 'hsl(var(--gv-primary-fg) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'hsl(var(--gv-accent) / <alpha-value>)',
          soft: 'hsl(var(--gv-accent-soft) / <alpha-value>)',
        },
        // Domain identity — never used to signal severity.
        domain: {
          disaster: 'hsl(var(--gv-domain-disaster) / <alpha-value>)',
          agriculture: 'hsl(var(--gv-domain-agriculture) / <alpha-value>)',
          water: 'hsl(var(--gv-domain-water) / <alpha-value>)',
        },
        // Severity scale. `unknown` is grey, never green.
        sev: {
          ok: 'hsl(var(--gv-ok) / <alpha-value>)',
          'ok-soft': 'hsl(var(--gv-ok-soft) / <alpha-value>)',
          watch: 'hsl(var(--gv-watch) / <alpha-value>)',
          'watch-soft': 'hsl(var(--gv-watch-soft) / <alpha-value>)',
          high: 'hsl(var(--gv-high) / <alpha-value>)',
          'high-soft': 'hsl(var(--gv-high-soft) / <alpha-value>)',
          critical: 'hsl(var(--gv-critical) / <alpha-value>)',
          'critical-soft': 'hsl(var(--gv-critical-soft) / <alpha-value>)',
          unknown: 'hsl(var(--gv-unknown) / <alpha-value>)',
          'unknown-soft': 'hsl(var(--gv-unknown-soft) / <alpha-value>)',
        },
      },
      borderRadius: {
        DEFAULT: 'var(--gv-radius)',
        sm: 'var(--gv-radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--gv-radius-lg)',
        xl: 'var(--radius-xl)',
      },
      boxShadow: {
        sm: 'var(--gv-shadow-sm)',
        DEFAULT: 'var(--gv-shadow)',
        md: 'var(--shadow-md)',
        lg: 'var(--gv-shadow-lg)',
        xl: 'var(--shadow-xl)',
      },
      fontFamily: {
        // Plus Jakarta Sans, loaded in layout.tsx via next/font. The fallback
        // stack is a real one: if the webfont fails the page still sets in a
        // humanist sans rather than dropping to a serif.
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'monospace',
        ],
      },
      fontSize: {
        // Operational scale. Dense by design: a command centre trades
        // whitespace for information, and 11-13px is the working range for
        // labels and table cells at desk viewing distance.
        //
        // The signed-in app renders at an 80% root size (see tokens.css), so
        // every rem-based size shrinks with it. The small sizes carry a pixel
        // floor so dense labels stay legible instead of dropping to 8px. On
        // the landing page (16px root) the floors never bind.
        micro: ['max(0.625rem, 11px)', { lineHeight: '0.875rem', letterSpacing: '0.06em' }],
        caption: ['max(0.6875rem, 12px)', { lineHeight: '1rem' }],
        label: ['max(0.75rem, 12.5px)', { lineHeight: '1.125rem' }],
        xs: ['max(0.75rem, 12px)', { lineHeight: '1rem' }],
        sm: ['max(0.875rem, 13px)', { lineHeight: '1.25rem' }],
        // The heading scale from styles/design-system.css.
        h1: ['var(--font-h1)', { lineHeight: '1.2', fontWeight: '700', letterSpacing: '-0.02em' }],
        h2: ['var(--font-h2)', { lineHeight: '1.3', fontWeight: '600' }],
        h3: ['var(--font-h3)', { lineHeight: '1.4', fontWeight: '600' }],
        // Named steps for the product type scale. Sizes are expressed in rem
        // against the app's 80% root (see tokens.css), so the rendered pixel
        // value is the blueprint's figure: page-title at 2rem x 0.8 x 16px =
        // 25.6px, section at 1.5rem -> 19.2px, card at 1rem -> 12.8px. On the
        // landing page, which keeps the full root size, they render larger.
        'page-title': ['2rem', { lineHeight: '2.375rem', fontWeight: '700', letterSpacing: '-0.025em' }],
        section: ['1.5rem', { lineHeight: '1.875rem', fontWeight: '700', letterSpacing: '-0.015em' }],
        'card-title': ['1rem', { lineHeight: '1.375rem', fontWeight: '600' }],
        body: ['0.9375rem', { lineHeight: '1.5rem', fontWeight: '400' }],
        nav: ['0.875rem', { lineHeight: '1.25rem', fontWeight: '600' }],
        metric: ['1.75rem', { lineHeight: '2rem', letterSpacing: '-0.02em' }],
        'metric-lg': ['2.5rem', { lineHeight: '2.75rem', letterSpacing: '-0.03em' }],
        display: ['clamp(2.5rem, 6vw, 4.5rem)', { lineHeight: '1.04', letterSpacing: '-0.035em' }],
        'display-sm': ['clamp(1.75rem, 3.5vw, 2.5rem)', { lineHeight: '1.15', letterSpacing: '-0.02em' }],
      },
      spacing: {
        // Shell geometry, in px: the app's root size is 90%, so 3.5rem would
        // come out at 50px.
        header: '56px',
        sidebar: '240px',
        'sidebar-collapsed': '56px',
      },
      transitionTimingFunction: {
        gv: 'var(--gv-ease)',
      },
      transitionDuration: {
        gv: 'var(--gv-duration)',
      },
      zIndex: {
        map: '0',
        panel: '10',
        header: '30',
        drawer: '40',
        modal: '50',
        toast: '60',
      },
      maxWidth: {
        shell: '120rem',
        content: '1440px',
      },
    },
  },
  plugins: [],
}
