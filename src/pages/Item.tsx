import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { decode } from 'nostr-tools/nip19'
import { useAppState } from '../state/AppState'
import { formatSats } from '../lib/format'
import { listingSharePath } from '../lib/lightning'
import { computePayoff } from '../protocol/payoff'

export function ItemPage() {
  const { id = '' } = useParams()
  const { listings, startTrade } = useAppState()
  const navigate = useNavigate()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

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
        <p className="muted">That link is not on this phone yet. Go home and refresh listings, or paste the link again.</p>
        <Link className="primary tap" to="/">
          Back home
        </Link>
      </section>
    )
  }

  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const share = `${window.location.origin}${listingSharePath(listing)}`
  const current = listing

  async function buy() {
    setBusy(true)
    try {
      const stored = await startTrade(current, { userRole: 'buyer' })
      navigate(`/trades/${stored.id}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="item-layout">
      <img className="item-hero" src={listing.image || '/listings/camera.svg'} alt="" />
      <div className="stack">
        <p className="kicker">{listing.location || 'Listed item'}</p>
        <h1>{listing.title}</h1>
        <p>{listing.description}</p>
        <dl className="spec-grid">
          <div>
            <dt>Price</dt>
            <dd>{formatSats(listing.priceSats)}</dd>
          </div>
          <div>
            <dt>Your refundable deposit</dt>
            <dd>{formatSats(payoff.buyerBond)}</dd>
          </div>
          <div>
            <dt>You pay now</dt>
            <dd>{formatSats(payoff.buyerLock)}</dd>
          </div>
          <div>
            <dt>Seller deposit</dt>
            <dd>{formatSats(payoff.sellerBond)}</dd>
          </div>
        </dl>
        <p className="muted">
          You pay the item price plus a refundable deposit. After you confirm you got the item, your deposit comes back
          to your Lightning Address.
        </p>
        <div className="hero-actions">
          <button type="button" className="primary tap" onClick={() => void buy()} disabled={busy}>
            {busy ? 'Starting…' : 'Buy this item'}
          </button>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              void navigator.clipboard.writeText(share)
              setCopied(true)
            }}
          >
            {copied ? 'Link copied' : 'Copy share link'}
          </button>
        </div>
      </div>
    </section>
  )
}
