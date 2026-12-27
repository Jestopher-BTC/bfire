import { formatSats } from '../lib/format'
import { formatAmount, usePriceUnit } from '../lib/priceUnit'
import { useBtcPrice } from '../state/BtcPrice'

/** Shows one currency. Use `both` where sats are about to move, so the exact amount is visible. */
export function PriceAmount({ sats, both = false, className }: { sats: number; both?: boolean; className?: string }) {
  const { usdPerBtc } = useBtcPrice()
  const unit = usePriceUnit()
  const main = formatAmount(sats, usdPerBtc, unit)
  const exact = formatSats(sats)
  return (
    <span className={className ? `price-amount ${className}` : 'price-amount'} title={exact}>
      <span className="price-main">{main}</span>
      {both && main !== exact ? <span className="price-sats">{exact}</span> : null}
    </span>
  )
}
