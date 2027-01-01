import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { Disclosure, SectionHeading } from './Section'

/** One line that opens in place. The value shows the current choice without a tap. */
export function SettingRow({
  id,
  title,
  value,
  warn = false,
  open,
  children,
}: {
  id?: string
  title: string
  value?: ReactNode
  warn?: boolean
  open?: boolean
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState(Boolean(open))

  function onToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    setExpanded(event.currentTarget.open)
  }

  return (
    <details className="setting-row" id={id} open={open} onToggle={onToggle}>
      <summary aria-expanded={expanded}>
        <span>{title}</span>
        {value ? <span className={warn ? 'setting-value warn' : 'setting-value'}>{value}</span> : null}
      </summary>
      <div className="setting-body stack">{children}</div>
    </details>
  )
}

export function SettingGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting-group">
      <SectionHeading>{title}</SectionHeading>
      <div className="setting-list">{children}</div>
    </section>
  )
}

/** Keeps rows most people never need out of the way. */
export function AdvancedSettings({ children, open }: { children: ReactNode; open?: boolean }) {
  return (
    <Disclosure className="advanced-settings" title="Advanced" startOpen={open}>
      <div className="stack">{children}</div>
    </Disclosure>
  )
}

/** Opens a row by id, along with any closed section around it. */
export function openSettingRow(id: string): HTMLElement | null {
  const target = document.getElementById(id)
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement) node.open = true
  }
  return target
}
