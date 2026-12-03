// packages/dashboard/src/components/motion/motion.test.tsx
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CountUp, { easeOutCubic, motionAllowed } from './CountUp'
import Reveal from './Reveal'
import { startsNavigation } from './RouteProgress'

function click(target: Element, init: MouseEventInit = {}) {
  const e = new MouseEvent('click', { bubbles: true, button: 0, ...init })
  Object.defineProperty(e, 'target', { value: target })
  return e
}

function anchor(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement('a')
  a.href = href
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v)
  const span = document.createElement('span')
  a.appendChild(span)
  return { a, span }
}

describe('route progress', () => {
  const here = new URL('http://localhost/geovision?view=map')

  it('starts only for same-origin links to another route', () => {
    expect(startsNavigation(click(anchor('http://localhost/officer').span), here)).toBe(true)
    expect(startsNavigation(click(anchor('http://localhost/geovision?view=list').a), here)).toBe(true)
  })

  it('ignores hash links, the same URL, other origins, new tabs and modifier clicks', () => {
    expect(startsNavigation(click(anchor('http://localhost/geovision?view=map#x').a), here)).toBe(false)
    expect(startsNavigation(click(anchor('https://example.com/').a), here)).toBe(false)
    expect(startsNavigation(click(anchor('http://localhost/x', { target: '_blank' }).a), here)).toBe(false)
    expect(startsNavigation(click(anchor('http://localhost/x').a, { ctrlKey: true }), here)).toBe(false)
    expect(startsNavigation(click(document.createElement('div')), here)).toBe(false)
  })
})

describe('count-up', () => {
  it('eases from 0 to 1 and clamps', () => {
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(2)).toBe(1)
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5)
  })

  it('renders the settled value when motion is off (tests, reduced motion)', () => {
    expect(motionAllowed()).toBe(false)
    render(<CountUp value={1234} format={(n) => Math.round(n).toLocaleString('en-US')} />)
    expect(screen.getByText('1,234')).toBeInTheDocument()
  })
})

describe('reveal', () => {
  it('is visible without IntersectionObserver', () => {
    render(<Reveal>content</Reveal>)
    expect(screen.getByText('content')).toHaveAttribute('data-visible', 'true')
  })
})
