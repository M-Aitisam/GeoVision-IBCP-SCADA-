'use client'

// Dropdown menus on @radix-ui/react-dropdown-menu, which supplies arrow keys,
// type-ahead, Escape and the ARIA roles.
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

const ITEM =
  'flex w-full cursor-pointer select-none items-center gap-2.5 rounded px-2.5 py-2 text-sm text-content outline-none ' +
  'data-[highlighted]:bg-surface-sunken data-[disabled]:pointer-events-none data-[disabled]:opacity-50'

export function Menu({ trigger, children, label, className }: { trigger: ReactNode; children: ReactNode; label: string; className?: string }) {
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          className={cn('gv-menu z-modal min-w-[11rem] rounded-lg border border-line bg-surface p-1 shadow-lg', className)}
        >
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}

export function MenuItem({ icon: Icon, children, onSelect, disabled, danger, title }: {
  icon?: LucideIcon
  children: ReactNode
  onSelect: () => void
  disabled?: boolean
  danger?: boolean
  title?: string
}) {
  return (
    <Dropdown.Item onSelect={onSelect} disabled={disabled} title={title} className={cn(ITEM, danger && 'text-sev-critical')}>
      {Icon && <Icon className={cn('h-4 w-4 shrink-0', !danger && 'text-content-subtle')} aria-hidden="true" />}
      {children}
    </Dropdown.Item>
  )
}

export function MenuRadioGroup<T extends string>({ value, onChange, options }: {
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string; icon: LucideIcon }[]
}) {
  return (
    <Dropdown.RadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
      {options.map(({ value: v, label, icon: Icon }) => (
        <Dropdown.RadioItem key={v} value={v} className={cn(ITEM, v === value && 'font-medium')}>
          <Icon className={cn('h-4 w-4 shrink-0', v === value ? 'text-brand' : 'text-content-subtle')} aria-hidden="true" />
          <span className="flex-1">{label}</span>
          <Dropdown.ItemIndicator>
            <span className="block h-1.5 w-1.5 rounded-full bg-brand" />
          </Dropdown.ItemIndicator>
        </Dropdown.RadioItem>
      ))}
    </Dropdown.RadioGroup>
  )
}

export function MenuSeparator() {
  return <Dropdown.Separator className="my-1 h-px bg-line-subtle" />
}
