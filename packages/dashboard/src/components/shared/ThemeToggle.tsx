// packages/dashboard/src/components/shared/ThemeToggle.tsx
'use client'

import { Monitor, Moon, Sun } from 'lucide-react'

import Button from '@/components/ui/Button'
import { Menu, MenuRadioGroup } from '@/components/ui/Menu'
import { useTheme } from '@/hooks/useTheme'

export const THEME_OPTIONS = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const

export default function ThemeToggle() {
  const { theme, resolvedTheme, setTheme } = useTheme()
  const Icon = resolvedTheme === 'dark' ? Moon : Sun
  return (
    <Menu
      label="Theme"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Theme: ${theme}`} title="Theme">
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </Button>
      }
    >
      <MenuRadioGroup value={theme} onChange={setTheme} options={[...THEME_OPTIONS]} />
    </Menu>
  )
}
