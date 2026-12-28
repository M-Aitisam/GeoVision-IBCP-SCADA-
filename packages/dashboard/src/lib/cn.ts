// packages/dashboard/src/lib/cn.ts
import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge only knows Tailwind's default scale. Without this, the custom
// sizes in tailwind.config.js (`text-label`, `text-caption`, ...) are taken for
// text COLOURS, so `cn('text-label', 'text-content-muted')` silently dropped
// the font size and the element fell back to 16px. Keep this list in step with
// theme.extend.fontSize.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['micro', 'caption', 'label', 'h1', 'h2', 'h3', 'metric', 'metric-lg', 'display', 'display-sm'] }],
    },
  },
})

/**
 * Merge class names, letting later Tailwind utilities win over earlier ones.
 *
 * Plain concatenation leaves both `px-3` and `px-6` in the string and the
 * winner is then decided by stylesheet order, not by call order — which makes
 * a component's `className` prop unreliable for overriding its own defaults.
 * twMerge resolves the conflict in favour of the caller.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
