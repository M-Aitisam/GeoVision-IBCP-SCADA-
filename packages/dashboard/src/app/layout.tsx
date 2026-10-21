// packages/dashboard/src/app/layout.tsx
import type { Metadata } from 'next'
import { Plus_Jakarta_Sans } from 'next/font/google'
import '../styles/tokens.css'
import './globals.css'
import '../styles/theme.css'
import { AuthProvider } from '@/context/AuthContext'
import { ThemeProvider } from '@/context/ThemeContext'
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
  title: 'IBCP-SCADA - Indus Basin Cyber-Physical System',
  description: 'Unified Mega System for Flood Management, Water Distribution, and Agricultural Intelligence',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${jakarta.variable} ${jakarta.className}`}>
        <ThemeProvider>
          <QueryProvider>
            <AuthProvider>
              <ToastProvider>
                {/* Inside AuthProvider because it reads the session, and above
                    every page because a per-page gate is one forgotten wrapper
                    away from letting a reset account walk into a wall of
                    403s. */}
                <PasswordChangeGate>{children}</PasswordChangeGate>
              </ToastProvider>
            </AuthProvider>
          </QueryProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}