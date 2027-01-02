import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { readV03Listing } from '../../protocol/v03/listing'
import { readDeliveryListing } from '../../protocol/v03/delivery'
import { v03TradesEnabled } from '../../lib/v03Trades'
import type { Listing } from '../../types'
import { useAppState } from '../../state/AppState'
import { Amount, AmountField } from './Amount'
import { buildOfferTerms, listingPriceSats, readListingBond } from './offerTerms'
import { ConsentCard } from './ConsentCard'
import { MoneyRow } from './parts'
import { termsView } from './offerTerms'
import { errorWords } from './words'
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
  const { session, customRelays, arkWallet, arkStatus } = useAppState()
  const runtime = useV03()
  const navigate = useNavigate()
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const prefill = buyerReofferPrefill(runtime.trades, listing)
  const agreed = prefill?.price
  const [price, setPrice] = useState(agreed ?? listing.priceSats)
  const [zone, setZone] = useState('')
  const [terms, setTerms] = useState<Awaited<ReturnType<typeof buildOfferTerms>> | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const now = Math.floor(Date.now() / 1000)
  const v03 = readV03Listing(listing.event, now)
  const bond = v03?.contracts.find((item) => item.id === BOND_ESCROW_1)
  const listingBond = bond ? readListingBond(bond.params) : null
  const asked = listingPriceSats(listing.event)
  const ship = readDeliveryListing(listing.event).method === 'ship'

  useEffect(() => {
    if (agreed) setPrice(agreed)
  }, [agreed])

  useEffect(() => {
    const desk = runtime.desk
    if (!desk?.startOwnCoinRefresh) return
    desk.startOwnCoinRefresh()
    const tick = () => {
      setRefreshing(desk.refreshingCoins())
      setRefreshFailed(desk.coinRefreshFailed())
    }
    tick()
    const timer = window.setInterval(tick, 400)
    return () => window.clearInterval(timer)
  }, [runtime.desk])

  async function prepare() {
    if (!arkWallet || !session?.pubkey) {
      setError('BFire is still opening your wallet. Try again in a moment.')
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
        price,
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
      setError(errorWords(caught instanceof Error ? caught.message : 'The offer could not be prepared'))
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!runtime.desk || !terms) {
      setError('BFire is still opening your wallet. Try again in a moment.')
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
      const id = await runtime.desk.offer(listing.event, terms, prefill && terms.price === prefill.price ? prefill.fromTrade : undefined)
      navigate(`/v03/${id}`)
    } catch (caught) {
      setError(errorWords(caught instanceof Error ? caught.message : 'The offer could not be sent'))
    } finally {
      setBusy(false)
    }
  }

  if (!listingBond) {
    return <p className="error">This item cannot be bought here now. Ask the seller to list it again.</p>
  }

  // The lock takes the money without a question, so it must be there before the offer. An unknown balance does not block.
  const needed = terms ? termsView(terms).buyerLocks : 0
  const balance = arkStatus?.balanceSats
  const short = balance !== undefined && balance < needed

  if (review && terms && short) {
    return (
      <div className="stack" data-v03-offer="true" data-v03-add-money="true">
        <h2>Add money to make this offer</h2>
        <p>You need the money in BFire before you send the offer. It stays yours until the seller says yes.</p>
        <dl className="panel money-lines">
          <MoneyRow label="You need" sats={needed} total />
          <MoneyRow label="In your wallet now" sats={balance} />
        </dl>
        <Link className="primary tap" to="/wallet"><span>Add <Amount sats={needed - balance} /></span></Link>
        <p className="muted">Then come back to this item and send your offer.</p>
        <button type="button" className="quiet-link tap" onClick={() => { setReview(false); setTerms(null) }}>Change the offer</button>
      </div>
    )
  }

  return (
    <div className="stack" data-v03-offer="true">
      {!review ? (
        <>
          {refreshing ? <p className="notice" data-v03-refreshing-coins="true">Refreshing your coins…</p> : null}
          {refreshFailed && !refreshing ? <p className="muted" data-v03-refresh-fallback="true">Your coins were not refreshed. Deadline extensions may be shorter.</p> : null}
          {agreed ? <p className="notice" data-v03-reoffer-prefill="true">The seller now asks <Amount sats={agreed} />. Nothing is held until this new offer locks.</p> : null}
          <AmountField sats={price} onChange={setPrice} />
          {!agreed && asked && price !== asked ? <p className="notice">The seller asks <Amount sats={asked} />.</p> : null}
          {ship ? (
            <label>
              Where does it go?
              <input value={zone} onChange={(event) => setZone(event.target.value)} placeholder="State or ZIP code" />
              <span className="muted">You send the full address after the money is locked.</span>
            </label>
          ) : null}
          <button type="button" className="primary tap" disabled={busy || !price} onClick={() => void prepare()}>
            {busy ? 'One moment…' : 'Review my offer'}
          </button>
        </>
      ) : terms ? (
        <>
          {refreshing ? <p className="notice" data-v03-refreshing-coins="true">Refreshing your coins…</p> : null}
          {refreshFailed && !refreshing ? <p className="muted" data-v03-refresh-fallback="true">Your coins were not refreshed. Deadline extensions may be shorter.</p> : null}
          <h2>Offer <Amount sats={terms.price} />?</h2>
          <ConsentCard terms={terms} role="buyer" now={now} />
          <button type="button" className="primary tap" data-v03-offer-confirm="true" disabled={busy} onClick={() => void send()}>
            {busy ? 'Sending…' : 'Send offer'}
          </button>
          <button type="button" className="quiet-link tap" onClick={() => { setReview(false); setTerms(null) }}>Change the offer</button>
        </>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </div>
  )
}
