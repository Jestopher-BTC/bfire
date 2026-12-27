import { useState } from 'react'
import { usePriceUnit } from '../lib/priceUnit'
import { useBtcPrice } from '../state/BtcPrice'

const SATS = 100_000_000

/** A plain price box. It takes dollars when a live rate is known, and sats otherwise. */
export function PriceField({ sats, onChange }: { sats: number; onChange: (sats: number) => void }) {
  const { usdPerBtc } = useBtcPrice()
  const rate = usePriceUnit() === 'usd' && usdPerBtc ? usdPerBtc : 0
  const [draft, setDraft] = useState<string | null>(null)
  const shown = !sats ? '' : rate ? ((sats / SATS) * rate).toFixed(2).replace(/\.00$/, '') : String(sats)

  return (
    <label>
      {rate ? 'Price in dollars' : 'Price in sats'}
      <input
        inputMode="decimal"
        value={draft ?? shown}
        placeholder={rate ? '25' : '25000'}
        onChange={(event) => {
          const text = event.target.value.replace(/[^\d.]/g, '')
          const typed = Number(text)
          setDraft(text)
          onChange(Number.isFinite(typed) ? Math.round(rate ? (typed / rate) * SATS : typed) : 0)
        }}
        onBlur={() => setDraft(null)}
      />
    </label>
  )
}
