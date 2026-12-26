import type { ReactNode } from 'react'

export function Phase2Callout({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <aside className="docs-phase2" role="note">
      <p className="kicker">Coming next · Phase 2</p>
      <h2>{title}</h2>
      <div className="docs-phase2-body">{children}</div>
    </aside>
  )
}
