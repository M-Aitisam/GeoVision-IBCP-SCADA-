// packages/dashboard/src/app/template.tsx
//
// Re-mounted on every navigation. The entrance fade belongs to the shell's
// content area (components/shell/ShellFrame.tsx): fading here as well took the
// sidebar and top bar out and back in on every click.
export default function Template({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
