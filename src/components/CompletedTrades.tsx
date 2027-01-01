import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { readCompletedTradesOpen, saveCompletedTradesOpen } from '../lib/tradesList'

export function CompletedTrades({
  count,
  storageKey,
  children,
}: {
  count: number
  storageKey: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(() => readCompletedTradesOpen(storageKey))
  if (count <= 0) return null

  function onToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    const next = event.currentTarget.open
    setOpen(next)
    saveCompletedTradesOpen(storageKey, next)
  }

  return (
    <details className="trade-group completed-trades" open={open} onToggle={onToggle} data-completed-trades="true">
      <summary>Completed trades ({count})</summary>
      {open ? children : null}
    </details>
  )
}
