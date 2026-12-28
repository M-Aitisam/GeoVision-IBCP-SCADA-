// packages/dashboard/src/app/layout.tsx
import type { Metadata } from 'next'
import { Plus_Jakarta_Sans } from 'next/font/google'
import '../styles/tokens.css'
import './globals.css'
import '../styles/theme.css'
import '../styles/motion.css'
import '../styles/design-system.css'
import SmoothScroll from '@/components/SmoothScroll'
import MotionProvider from '@/components/motion/MotionProvider'
import RouteProgress from '@/components/motion/RouteProgress'
import { AuthProvider } from '@/context/AuthContext'
import { ThemeProvider } from '@/context/ThemeContext'
import { THEME_SCRIPT } from '@/lib/themeScript'
import QueryProvider from '@/components/providers/QueryProvider'
import { ToastProvider } from '@/components/ui/Toast'
import PasswordChangeGate from '@/components/shared/PasswordChangeGate'

// Plus Jakarta Sans, self-hosted by next/font so there is no runtime request to
// Google and no layout shift while a webfont loads.
//
// The weights are the ones the type scale actually uses: 400/500 for body and
// metadata, 600/700 for titles, cards and KPI values. Shipping the full range
// would be bytes nothing references.
const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  // The CSS variable keeps its generic name so tailwind.config.js and anything
  // referencing var(--font-sans) stays correct if the face is changed again.
  variable: '--font-sans',
})

export const metadata: Metadata = {
  title: 'GeoVision AI — Satellite intelligence for Pakistan',
  description:
    'Satellite-powered drought forecasting, flood monitoring, agricultural intelligence and disaster risk assessment across 119 districts of Pakistan.',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Before first paint, or a dark-theme user sees a white flash on every load. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className={`${jakarta.variable} ${jakarta.className}`}>
        <SmoothScroll>
        <MotionProvider>
        <ThemeProvider>
          <QueryProvider>
            <AuthProvider>
              <ToastProvider>
                <RouteProgress />
                {/* Inside AuthProvider because it reads the session, and above
                    every page because a per-page gate is one forgotten wrapper
                    away from letting a reset account walk into a wall of
                    403s. */}
                <PasswordChangeGate>{children}</PasswordChangeGate>
              </ToastProvider>
            </AuthProvider>
          </QueryProvider>
        </ThemeProvider>
        </MotionProvider>
        </SmoothScroll>
      </body>
    </html>
  )
}