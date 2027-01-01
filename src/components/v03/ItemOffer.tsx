import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { readV03Listing } from '../../protocol/v03/listing'
import { readDeliveryListing } from '../../protocol/v03/delivery'
import { v03TradesEnabled } from '../../lib/v03Trades'
import type { Listing } from '../../types'
import { useAppState } from '../../state/AppState'
import { buildOfferTerms, listingPriceSats, readListingBond } from './offerTerms'
import { TermsCard } from './TermsCard'
import { useV03 } from './runtime'
import { buyerReofferPrefill } from './reofferView'
import { BOND_ESCROW_1, EXPIRY_MARGIN_SEC } from '../../ark/bondEscrow1/terms'
import { earliestExpiry, longestCoinLifetimeSec, offerDeadlineError, type TimedCoin } from '../../ark/bondEscrow1/coinLifetime'
import { activeRelays } from '../../nostr/relayList'

function coinExpirySeconds(value: Date | number | null | undefined): number | null {
  if (value instanceof Date) {
    const seconds = Math.floor(value.getTime() / 1000)
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  return null
}

/** Plain message when this deadline is longer than the buyer's coins will live. */
async function buyerOfferDeadlineError(
  wallet: { getVtxos(): Promise<TimedCoin[]> } | null | undefined,
  deadline: number,
): Promise<string | null> {
  if (!wallet?.getVtxos) return null
  let coins: TimedCoin[]
  try {
    coins = await wallet.getVtxos()
  } catch {
    return null
  }
  // An offer can be made before the coins are in the wallet. Lock still checks them.
  if (coins.length === 0) return null
  const expiries = coins.map((coin) => coinExpirySeconds(coin.expiresAt))
  if (expiries.every((value) => value == null)) return offerDeadlineError(deadline, null)
  const known = expiries.filter((value): value is number => value != null)
  const lasting = known.filter((expiresAt) => expiresAt >= deadline + EXPIRY_MARGIN_SEC)
  // The desk renews old coins before the offer. A renewed coin lives for one full lifetime from now.
  const renewed = Math.floor(Date.now() / 1000) + (longestCoinLifetimeSec(coins) ?? 0)
  if (lasting.length === 0 && offerDeadlineError(deadline, renewed) === null) return null
  if (lasting.length === 0) return offerDeadlineError(deadline, Math.min(...known))
  return offerDeadlineError(deadline, earliestExpiry(lasting.map((expiresAt) => ({ expiresAt }))))
}

export function V03ItemOffer({ listing, fallback }: { listing: Listing; fallback: ReactNode }) {
  const v03 = readV03Listing(listing.event, Math.floor(Date.now() / 1000))
  if (!v03TradesEnabled() || !v03 || listing.sample) return fallback
  return <OfferFlow listing={listing} />
}

function OfferFlow({ listing }: { listing: Listing }) {
  const { session, customRelays, arkWallet } = useAppState()
  const runtime = useV03()
  const navigate = useNavigate()
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const prefill = buyerReofferPrefill(runtime.trades, listing)
  const [price, setPrice] = useState(String(prefill?.price ?? listing.priceSats))
  const [zone, setZone] = useState('')
  const [terms, setTerms] = useState<Awaited<ReturnType<typeof buildOfferTerms>> | null>(null)
  const now = Math.floor(Date.now() / 1000)
  const v03 = readV03Listing(listing.event, now)
  const bond = v03?.contracts.find((item) => item.id === BOND_ESCROW_1)
  const listingBond = bond ? readListingBond(bond.params) : null
  const asked = listingPriceSats(listing.event)
  const ship = readDeliveryListing(listing.event).method === 'ship'
  useEffect(() => {
    if (prefill) setPrice(String(prefill.price))
  }, [prefill?.price])

  async function prepare() {
    if (!arkWallet || !session?.pubkey) {
      setError('Open the live wallet before you make a v0.3 offer.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = await buildOfferTerms({
        event: listing.event,
        network: arkWallet.network === 'mutinynet' ? 'mutinynet' : 'bitcoin',
        userRelays: activeRelays(customRelays),
        buyerIdentity: session.pubkey,
        price: Number(price),
        zone: ship && zone.trim() ? zone.trim() : undefined,
      })
      const deadline = Number(next.params.deadline)
      const expiry = await buyerOfferDeadlineError(arkWallet.wallet, deadline)
      if (expiry) {
        setError(expiry)
        return
      }
      setTerms(next)
      setReview(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The terms could not be read')
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!runtime.desk || !terms) {
      setError('Open the live wallet before you make a v0.3 offer.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const deadline = Number(terms.params.deadline)
      const expiry = await buyerOfferDeadlineError(arkWallet?.wallet, deadline)
      if (expiry) {
        setError(expiry)
        return
      }
      const id = await runtime.desk.offer(
        listing.event,
        terms,
        prefill && Number(price) === prefill.price ? prefill.fromTrade : undefined,
      )
      navigate(`/v03/${id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The offer could not be sent')
    } finally {
      setBusy(false)
    }
  }

  if (!listingBond) {
    return <p className="error">This listing does not have valid v0.3 terms.</p>
  }

  return (
    <div className="stack" data-v03-offer="true">
      {!review ? (
        <>
          {prefill ? <p className="notice" data-v03-reoffer-prefill="true">This listing has an agreed re-offer at {prefill.price} sats. Deposits follow the usual listing rules. Nothing is held until this offer locks.</p> : null}
          <label>
            Offer price in sats
            <input inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} />
          </label>
          {asked && Number(price) !== asked ? <p className="notice">The listing asks {asked} sats.</p> : null}
          {ship ? (
            <label>
              Delivery zone
              <input value={zone} onChange={(event) => setZone(event.target.value)} placeholder="Region or postal prefix" />
            </label>
          ) : null}
          <button type="button" className="primary tap" disabled={busy} onClick={() => void prepare()}>
            {busy ? 'Reading the terms…' : 'Review the terms'}
          </button>
        </>
      ) : terms ? (
        <>
          <TermsCard terms={terms} role="buyer" now={now} title="Check these terms before you offer" />
          <button type="button" className="primary tap" data-v03-offer-confirm="true" disabled={busy} onClick={() => void send()}>
            {busy ? 'Sending…' : 'Send this offer'}
          </button>
          <button type="button" className="ghost tap" onClick={() => { setReview(false); setTerms(null) }}>Go back</button>
        </>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  )
}
