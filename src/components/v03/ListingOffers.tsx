import { Link } from 'react-router-dom'
import { PriceAmount } from '../PriceAmount'
import { listingTitle } from './offerTerms'
import { stateWords, viewerStateOf } from './words'
import { useV03 } from './runtime'
import type { Listing } from '../../types'

export function V03ListingOffers({ listing }: { listing: Listing }) {
  const runtime = useV03()
  if (!runtime.desk) return null
  const rows = runtime.trades.filter(({ record }) => {
    const event = record.listing as { tags?: string[][] }
    return event.tags?.some((tag) => tag[0] === 'd' && tag[1] === listing.d)
  })
  return (
    <section className="listing-trades" data-v03-listing-offers="true">
      <h2>v0.3 offers</h2>
      {rows.length === 0 ? <p className="muted">No v0.3 offers yet.</p> : null}
      {rows.map(({ record, trade }) => (
        <Link key={record.id} to={`/v03/${record.id}`} className="panel trade-row">
          <div className="trade-row-main">
            <p className="kicker">{record.role}</p>
            <h3>{listingTitle(record.listing)}</h3>
            <p>{stateWords(record.role, viewerStateOf({ record, trade }))}</p>
          </div>
          <strong><PriceAmount sats={trade.offer.price} /></strong>
        </Link>
      ))}
    </section>
  )
}
