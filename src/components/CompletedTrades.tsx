import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { readCompletedTradesOpen, saveCompletedTradesOpen } from '../lib/tradesList'
import { Disclosure } from './Section'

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
    <Disclosure
      className="trade-group completed-trades"
      title="Completed trades"
      count={count}
      open={open}
      onToggle={onToggle}
      data-completed-trades="true"
    >
      {open ? children : null}
    </Disclosure>
  )
}
