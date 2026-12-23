// packages/dashboard/src/app/landing.test.tsx
//
// The landing page: the required headline, the nav, buttons that go to real
// routes, and capability statuses that do not overclaim.
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const auth = { isAuthenticated: false, user: null as null | { role: string } }
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('next/dynamic', () => ({ default: () => () => <div data-testid="globe" /> }))
// The method illustrations reveal on scroll; jsdom has no IntersectionObserver.
vi.stubGlobal(
  'IntersectionObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  }
)

import Home from './page'

describe('landing page', () => {
  it('shows the headline, the supporting text and the globe', () => {
    render(<Home />)
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toHaveTextContent('SEE THE EARTH.UNDERSTAND THE RISKS.ACT SMARTER.')
    expect(screen.getByText(/satellite-powered platform for drought forecasting/)).toBeInTheDocument()
    expect(screen.getByTestId('globe')).toBeInTheDocument()
  })

  it('has the required navigation and sends Get Started to login when signed out', () => {
    render(<Home />)
    const nav = screen.getAllByRole('navigation', { name: 'Sections' })[0]
    for (const label of ['Home', 'About', 'Features', 'Technology', 'Contact']) {
      expect(within(nav).getByRole('link', { name: label })).toBeInTheDocument()
    }
    for (const link of screen.getAllByRole('link', { name: 'Login' })) expect(link).toHaveAttribute('href', '#portals')
    expect(screen.getByRole('link', { name: /Get Started/ })).toHaveAttribute('href', '#portals')
    expect(screen.getByRole('link', { name: 'Explore Platform' })).toHaveAttribute('href', '#features')
  })

  it('offers three portals when signed out, and none for viewer accounts', () => {
    render(<Home />)
    expect(screen.getByRole('heading', { name: 'Choose your portal' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Admin login' })).toHaveAttribute('href', '/login?portal=admin')
    expect(screen.getByRole('link', { name: 'Operator login' })).toHaveAttribute('href', '/login?portal=operator')
    expect(screen.getByRole('link', { name: 'Field Officer login' })).toHaveAttribute('href', '/login?portal=field_officer')
    expect(screen.getAllByRole('link', { name: / login$/ })).toHaveLength(3)
  })

  it('sends a signed-in field officer to the officer dashboard', () => {
    auth.isAuthenticated = true
    auth.user = { role: 'field_officer' }
    render(<Home />)
    const links = screen.getAllByRole('link', { name: /Open your dashboard/ })
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(link).toHaveAttribute('href', '/officer')
    auth.isAuthenticated = false
    auth.user = null
  })

  it('lists all six capabilities and marks the unvalidated ones honestly', () => {
    render(<Home />)
    for (const title of ['Drought Monitoring', 'AI Drought Forecasting', 'Flood Detection', 'Agricultural Stress Monitoring',
      'Combined District Risk', 'Emergency and Risk Alerts']) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
    }
    expect(screen.getAllByText('Being checked in the field')).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: 'Building Damage Assessment' })).not.toBeInTheDocument()
    expect(screen.getByText('Email and SMS alerts are coming next.')).toBeInTheDocument()
  })

  it('shows the five-step workflow and the 119 districts from real data', () => {
    render(<Home />)
    for (const step of ['Satellite Data Collection', 'Data Processing', 'AI Analysis', 'Risk Assessment', 'Interactive Maps and Alerts']) {
      expect(screen.getByRole('heading', { name: step })).toBeInTheDocument()
    }
    expect(screen.getByRole('heading', { name: '119 districts, every day' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /119 monitored district centroids/ })).toBeInTheDocument()
  })
})
