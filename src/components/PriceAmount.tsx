import { formatSats } from '../lib/format'
import { formatUsdFromSats } from '../lib/btcPrice'
import { useBtcPrice } from '../state/BtcPrice'

export function PriceAmount({
  sats,
  compact = false,
  className,
}: {
  sats: number
  compact?: boolean
  className?: string
}) {
  const { usdPerBtc } = useBtcPrice()
  const usd = formatUsdFromSats(sats, usdPerBtc, compact)
  return (
    <span className={className ? `price-amount ${className}` : 'price-amount'}>
      {usd ? <span className="price-usd">{usd}</span> : null}
      {usd ? <span className="price-sep"> · </span> : null}
      <span className={usd ? 'price-sats' : undefined}>{formatSats(sats)}</span>
    </span>
  )
}
