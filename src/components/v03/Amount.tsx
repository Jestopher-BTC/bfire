import { formatSats } from '../../lib/format'
import { formatDollars, usePriceUnit } from '../../lib/priceUnit'
import { useBtcPrice } from '../../state/BtcPrice'
import { PriceField } from '../PriceField'

/** Both values of an amount. The unit that the person chose comes first. Dollars are approximate, sats are exact. */
function useBoth(sats: number): [string, string | null] {
  const { usdPerBtc } = useBtcPrice()
  const exact = formatSats(sats)
  const unit = usePriceUnit()
  if (!usdPerBtc) return [exact, null]
  const dollars = `~${formatDollars((sats / 100_000_000) * usdPerBtc)}`
  return unit === 'sats' ? [exact, dollars] : [dollars, exact]
}

/** An amount in v0.3 always shows dollars and sats. */
export function Amount({ sats }: { sats: number }) {
  const [first, second] = useBoth(sats)
  return <span className="price-amount">{second ? `${first} (${second})` : first}</span>
}

/** The price box, with the other unit below it while the person types. */
export function AmountField({ sats, onChange }: { sats: number; onChange: (sats: number) => void }) {
  const [, second] = useBoth(sats)
  return (
    <div className="v03-amount-field">
      <PriceField sats={sats} onChange={onChange} />
      {second && sats > 0 ? <p className="muted" data-v03-other-unit="true">{second}</p> : null}
    </div>
  )
}
