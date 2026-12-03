// packages/dashboard/src/app/template.tsx
//
// Unlike layout.tsx, a template is re-mounted on every navigation, so wrapping
// the page here gives every route the same entrance: a short fade. Opacity only
// (see styles/motion.css): a transform here would become the containing block
// for every fixed-position modal, drawer and map pane on the page.
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="gv-page">{children}</div>
}
