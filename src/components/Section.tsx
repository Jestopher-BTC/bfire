import { useState, type DetailsHTMLAttributes, type ReactNode, type SyntheticEvent } from 'react'

/** Serif section title used across Trades, Wallet, You, and trade screens. */
export function SectionHeading({
  children,
  className,
  as: Tag = 'h2',
}: {
  children: ReactNode
  className?: string
  as?: 'h2' | 'h3'
}) {
  return <Tag className={className ? `section-heading ${className}` : 'section-heading'}>{children}</Tag>
}

/** Quiet empty copy. Looks like a placeholder, not a heading. */
export function EmptyNote({
  children,
  ...props
}: {
  children: ReactNode
  'data-no-active-trades'?: string
}) {
  return (
    <p className="empty-note" {...props}>
      {children}
    </p>
  )
}

/** Full-width expandable row with a rotating chevron and optional count pill. */
export function Disclosure({
  title,
  count,
  className,
  children,
  open,
  startOpen,
  onToggle,
  ...props
}: {
  title: ReactNode
  count?: number
  open?: boolean
  startOpen?: boolean
  children: ReactNode
  onToggle?: (event: SyntheticEvent<HTMLDetailsElement>) => void
} & Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'title' | 'onToggle' | 'open'>) {
  const controlled = open !== undefined
  const [internalOpen, setInternalOpen] = useState(Boolean(startOpen))
  const expanded = controlled ? Boolean(open) : internalOpen

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (!controlled) setInternalOpen(event.currentTarget.open)
    onToggle?.(event)
  }

  return (
    <details
      {...props}
      className={className ? `disclosure ${className}` : 'disclosure'}
      open={expanded}
      onToggle={handleToggle}
    >
      <summary aria-expanded={expanded}>
        <span className="disclosure-title">{title}</span>
        {typeof count === 'number' ? (
          <span className="disclosure-count">{count}</span>
        ) : null}
      </summary>
      {children}
    </details>
  )
}
