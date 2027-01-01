import type { Listing } from '../../types'
import { useV03 } from './runtime'
import { V03TradeRow } from './TradesList'

export function V03ListingOffers({ listing }: { listing: Listing }) {
  const runtime = useV03()
  const rows = runtime.trades.filter(({ record }) => {
    const event = record.listing as { tags?: string[][] } | undefined
    return event?.tags?.some((tag) => tag[0] === 'd' && tag[1] === listing.d)
  })
  if (rows.length === 0) return null
  return (
    <section className="trade-group" data-v03-listing-offers="true">
      <h2>Offers and trades</h2>
      {rows.map((summary) => <V03TradeRow key={summary.record.id} summary={summary} />)}
    </section>
  )
}
