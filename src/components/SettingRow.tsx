import type { ReactNode } from 'react'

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
  return (
    <details className="setting-row" id={id} open={open}>
      <summary>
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
      <h2>{title}</h2>
      <div className="setting-list">{children}</div>
    </section>
  )
}
