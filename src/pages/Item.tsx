import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { RebroadcastListing } from '../components/RebroadcastListing'
import { formatSats } from '../lib/format'
import { listingSharePath } from '../lib/lightning'
import { isLocallySavedListing } from '../lib/listingsStore'
import { canRebroadcastListing } from '../lib/rebroadcast'
import { fetchListingByShareId } from '../nostr/relays'
import { findListingByShareId } from '../protocol/listing'
import { computePayoff } from '../protocol/payoff'
import { activeRelays } from '../nostr/relayList'
import type { Listing } from '../types'

export function ItemPage() {
  const { id = '' } = useParams()
  const { listings, startTrade, customRelays, session } = useAppState()
  const navigate = useNavigate()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fetched, setFetched] = useState<Listing | null>(null)
  const [missing, setMissing] = useState(false)
  const [buyError, setBuyError] = useState('')

  const cached = useMemo(() => findListingByShareId(listings, id), [id, listings])
  const listing = cached ?? fetched
  const cachedId = cached?.id

  useEffect(() => {
    setFetched(null)
    setMissing(false)
    if (cachedId) return
    let cancelled = false
    const relays = activeRelays(customRelays)
    void fetchListingByShareId(id, 8000, relays)
      .then((found) => {
        if (cancelled) return
        if (found) {
          setFetched(found)
          return
        }
        setMissing(true)
      })
      .catch(() => {
        if (!cancelled) setMissing(true)
      })
    return () => {
      cancelled = true
    }
  }, [cachedId, customRelays, id])

  if (!listing && !missing) {
    return (
      <section className="stack">
        <h1>Looking up this listing</h1>
        <p className="muted">Checking the relays for this share link…</p>
      </section>
    )
  }

  if (!listing) {
    return (
      <section className="stack">
        <h1>Listing not found</h1>
        <p className="muted">
          No relay returned this listing. Ask the seller to publish it again, then open the link once more.
        </p>
        <Link className="primary tap" to="/">
          Back home
        </Link>
      </section>
    )
  }

  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const share = `${window.location.origin}${listingSharePath(listing)}`
  const current = listing
  const relays = activeRelays(customRelays)
  const canRebroadcast = canRebroadcastListing(listing, session?.pubkey, isLocallySavedListing(listing))

  async function buy() {
    setBusy(true)
    setBuyError('')
    try {
      const stored = await startTrade(current, { userRole: 'buyer' })
      navigate(`/trades/${stored.id}`)
    } catch (error) {
      setBuyError(error instanceof Error ? error.message : 'Could not start this trade.')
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
        {buyError ? <p className="error">{buyError}</p> : null}
        {canRebroadcast ? <RebroadcastListing listing={listing} relays={relays} /> : null}
      </div>
    </section>
  )
}
