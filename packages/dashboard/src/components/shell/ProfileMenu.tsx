'use client'

// The account menu: who is signed in, their settings, and signing out.
import { ChevronDown, KeyRound, LogOut, Settings, UserRound } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { Modal } from '@/components/ui/Dialog'
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { useAuth, type User } from '@/context/AuthContext'
import { districtName } from '@/lib/officer'
import { canOperate, isFieldOfficer, isSuperAdmin, roleLabel } from '@/lib/roles'

function Avatar({ name }: { name: string }) {
  // Initials: the API holds no picture.
  return (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand text-[11px] font-semibold uppercase text-brand-fg"
    >
      {name.slice(0, 2)}
    </span>
  )
}

function ProfileDialog({ user, open, onOpenChange }: { user: User; open: boolean; onOpenChange: (open: boolean) => void }) {
  const districts = (user.districts ?? []).map(districtName).join(', ')
  const facts: [string, string][] = [
    ['Name', user.full_name || '—'],
    ['Username', user.username],
    ['Email', user.email || '—'],
    ['Role', roleLabel(user.role)],
    ['Team', user.team || '—'],
    ...(districts ? ([['District', districts]] as [string, string][]) : []),
  ]
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Your profile" size="sm">
      <dl className="space-y-3 text-sm">
        {facts.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-content-muted">{label}</dt>
            <dd className="min-w-0 break-words text-right font-medium text-content">{value}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}

export default function ProfileMenu() {
  const { user, logout } = useAuth()
  const router = useRouter()
  const [profile, setProfile] = useState(false)
  if (!user) return null
  const name = user.full_name || user.username
  const settings = isSuperAdmin(user.role) ? '/admin/settings' : canOperate(user.role) ? '/admin/alerts/settings' : null

  return (
    <>
      <Menu
        label="Account"
        className="w-60"
        trigger={
          <button
            type="button"
            className="flex h-9 items-center gap-2 rounded px-1.5 transition-colors hover:bg-surface-sunken data-[state=open]:bg-surface-sunken"
          >
            <Avatar name={name} />
            <span className="sr-only">Account:</span>
            <span className="sr-only max-w-[9rem] text-sm font-medium text-content md:not-sr-only md:truncate">{name}</span>
            <ChevronDown className="hidden h-3.5 w-3.5 text-content-subtle md:block" aria-hidden="true" />
          </button>
        }
      >
        <div className="px-2.5 py-2">
          <p className="truncate text-sm font-semibold text-content">{name}</p>
          <p className="truncate text-caption text-content-muted">
            {roleLabel(user.role)}
            {user.team ? ` · ${user.team}` : ''}
          </p>
        </div>
        <MenuSeparator />
        <MenuItem icon={UserRound} onSelect={() => (isFieldOfficer(user.role) ? router.push('/officer/profile') : setProfile(true))}>
          Profile
        </MenuItem>
        {settings && (
          <MenuItem icon={Settings} onSelect={() => router.push(settings)}>
            {isSuperAdmin(user.role) ? 'Settings' : 'Alert settings'}
          </MenuItem>
        )}
        <MenuItem icon={KeyRound} onSelect={() => router.push('/change-password')}>
          Change password
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={LogOut} onSelect={logout}>
          Log out
        </MenuItem>
      </Menu>
      <ProfileDialog user={user} open={profile} onOpenChange={setProfile} />
    </>
  )
}
