import { useState } from 'react'
import { formatDollars, usePriceUnit } from '../lib/priceUnit'
import { useBtcPrice } from '../state/BtcPrice'

const SATS = 100_000_000

/** About 1 to 2% per tap, on a round number. */
function stepFor(value: number): number {
  for (const [limit, step] of [[200, 1], [1_000, 5], [5_000, 25]] as const) if (value < limit) return step
  return 100
}

/** An amount in the person's own currency. It keeps the exact sats until they change it. */
export function AmountStepper({
  label,
  hint,
  sats,
  min,
  onChange,
  step: fixedStep,
}: {
  label: string
  hint: string
  sats: number
  min: number
  onChange: (sats: number) => void
  /** Whole dollars per tap. Leave it out to scale with the amount. */
  step?: number
}) {
  const { usdPerBtc } = useBtcPrice()
  const dollars = usePriceUnit() === 'usd' && Boolean(usdPerBtc)
  const rate = dollars ? usdPerBtc! : 0
  const [draft, setDraft] = useState<string | null>(null)
  const value = dollars ? (sats / SATS) * rate : sats
  const shown = dollars ? formatDollars(value) : sats.toLocaleString('en-US')

  function set(next: number) {
    onChange(Math.max(min, Math.round(dollars ? (next / rate) * SATS : next)))
  }
  function nudge(direction: 1 | -1) {
    const step = dollars ? (fixedStep ?? stepFor(value)) : (fixedStep ?? stepFor(value / 1_000)) * 1_000
    const rounded = Math.round(value / step) * step
    // Snap an uneven amount to the grid first when that already moves the right way.
    set((rounded - value) * direction > step * 0.01 ? rounded : rounded + step * direction)
  }

  return (
    <div className="amount-stepper">
      <div>
        <strong>{label}</strong>
        <p className="muted">{hint}</p>
      </div>
      <button type="button" className="round-button" aria-label={`Lower: ${label}`} disabled={sats <= min} onClick={() => nudge(-1)}>
        −
      </button>
      <input
        aria-label={dollars ? `${label}, in dollars` : `${label}, in sats`}
        inputMode="decimal"
        value={draft ?? shown}
        onFocus={(event) => {
          setDraft(dollars ? value.toFixed(2).replace(/\.00$/, '') : String(sats))
          event.target.select()
        }}
        onChange={(event) => setDraft(event.target.value.replace(/[^\d.]/g, ''))}
        onBlur={() => {
          const typed = Number(draft)
          if (draft?.trim() && Number.isFinite(typed) && Math.abs(typed - value) >= 0.005) set(typed)
          setDraft(null)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          event.currentTarget.blur()
        }}
      />
      <button type="button" className="round-button" aria-label={`Raise: ${label}`} onClick={() => nudge(1)}>
        +
      </button>
    </div>
  )
}
