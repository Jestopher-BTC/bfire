import { useMemo } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { decode } from 'nostr-tools/nip19'
import { useAppState } from '../state/AppState'
import { formatDuration, formatSats, shortKey } from '../lib/format'
import { computePayoff } from '../protocol/payoff'

export function ItemPage() {
  const { id = '' } = useParams()
  const { listings, sandbox } = useAppState()
  const navigate = useNavigate()

  const listing = useMemo(() => {
    const direct = listings.find((item) => item.naddr === id || item.id === id || item.d === id)
    if (direct) return direct
    try {
      const decoded = decode(id)
      if (decoded.type === 'naddr') {
        return listings.find(
          (item) => item.d === decoded.data.identifier && item.pubkey === decoded.data.pubkey,
        )
      }
    } catch {
      return undefined
    }
    return undefined
  }, [id, listings])

  if (!listing) {
    return (
      <section className="stack">
        <h1>Listing not found</h1>
        <p className="muted">This naddr is not in the local cache yet. Refresh the market, or open a sample item.</p>
        <Link to="/">Back to market</Link>
      </section>
    )
  }

  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const share = `${window.location.origin}/item/${listing.naddr}`

  return (
    <section className="item-layout">
      <img className="item-hero" src={listing.image || '/listings/camera.svg'} alt="" />
      <div className="stack">
        <p className="eyebrow">
          {listing.location} · {listing.geohash} · {listing.status}
        </p>
        <h1>{listing.title}</h1>
        <p>{listing.description}</p>
        <dl className="spec-grid">
          <div>
            <dt>Price</dt>
            <dd>{formatSats(listing.priceSats)}</dd>
          </div>
          <div>
            <dt>Buyer locks</dt>
            <dd>{formatSats(payoff.buyerLock)} (2P)</dd>
          </div>
          <div>
            <dt>Seller locks</dt>
            <dd>{formatSats(payoff.sellerBond)} (1P)</dd>
          </div>
          <div>
            <dt>Timeout T</dt>
            <dd>{formatDuration(listing.timeoutSec)}</dd>
          </div>
          <div>
            <dt>Forfeit</dt>
            <dd>{listing.forfeit}</dd>
          </div>
          <div>
            <dt>Seller</dt>
            <dd>{shortKey(listing.pubkey, 10)}</dd>
          </div>
        </dl>
        <div className="hero-actions">
          <button
            type="button"
            className="primary"
            onClick={() => navigate(`/sandbox?listing=${encodeURIComponent(listing.naddr)}`)}
          >
            {sandbox ? 'Open dual-role sandbox' : 'Start trade in sandbox'}
          </button>
          <button type="button" className="ghost" onClick={() => void navigator.clipboard.writeText(share)}>
            Copy share link
          </button>
        </div>
        {!sandbox ? (
          <p className="muted">
            Live mode still uses this sandbox for the escrow walkthrough. Funded Mutinynet trades need a counterparty online and test sats.
          </p>
        ) : null}
        <p className="muted break">Shareable path: /item/{listing.naddr}</p>
      </div>
    </section>
  )
}
