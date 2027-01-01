import { ItemPromises } from '../components/ItemPromises'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { RebroadcastListing } from '../components/RebroadcastListing'
import { DepositLedger } from '../components/DepositLedger'
import { PriceAmount } from '../components/PriceAmount'
import { listingSharePath } from '../lib/lightning'
import {
  LIVE_LISTING_DEMO_OFFER_MESSAGE,
  LIVE_OFFER_ACCOUNT_MESSAGE,
  liveListingNeedsLiveOffer,
  liveOfferAccountReady,
  rememberOnboardingReturn,
  takeOnboardingReturn,
} from '../lib/liveOfferGate'
import { LiveOfferGate } from '../components/LiveOfferGate'
import { isOwnListing, tradesForListing } from '../lib/listingOwnership'
import { isLocallySavedListing } from '../lib/listingsStore'
import { canRebroadcastListing } from '../lib/rebroadcast'
import { isTradeFinished, tradeStatusLabel } from '../lib/tradeGuide'
import { readHiddenTradeIds } from '../lib/storage'
import { fetchListingByShareId } from '../nostr/relays'
import { findListingByShareId, isListingPubkeyHex, listingImages } from '../protocol/listing'
import { listingNetworkBlockMessage } from '../protocol/networkIsolation'
import { computePayoff } from '../protocol/payoff'
import { activeRelays } from '../nostr/relayList'
import { ForfeitBeneficiary } from '../components/ForfeitBeneficiary'
import { ShelterCallout } from '../components/EscrowSeals'
import { ListingGallery } from '../components/ListingGallery'
import { SellerReputation } from '../components/SellerReputation'
import { SellerSetupCard } from '../components/SellerSetupCard'
import { useSellerReputation } from '../hooks/useSellerReputation'
import { useCopyFeedback } from '../hooks/useCopyFeedback'
import { useActionFeedback } from '../state/ActionFeedback'
import { fulfillmentLabel } from '../lib/listingLocation'
import { listingDistanceLabel, originFromLocation } from '../lib/listingProximity'
import { loadUserLocation } from '../lib/userLocation'
import { loadDistanceUnit } from '../lib/distanceUnits'
import { defaultPracticeRole } from '../sandbox/samples'
import {
  btcSideLabel,
  formatFiatRange,
  formatPremium,
  isBtcListing,
  listingBtcSide,
  listingPaymentRail,
  listingPublisherRole,
  paymentRailLabel,
  takerRoleForListing,
} from '../lib/btcOffers'
import type { Listing } from '../types'
import { LazyV03ItemOffer, LazyV03ListingOffers } from '../components/v03/LazyBits'
import { ItemLookupSkeleton } from '../components/ListingSkeletons'

export function ItemPage() {
  const { id: itemId = '', pubkey: routePubkey = '', dTag: routeDTag = '' } = useParams()
  const id = useMemo(() => {
    if (routePubkey || routeDTag) {
      const pubkey = routePubkey.trim().toLowerCase()
      if (!isListingPubkeyHex(pubkey) || !routeDTag) return ''
      return `${pubkey}:${routeDTag}`
    }
    return itemId
  }, [itemId, routeDTag, routePubkey])
  const { listings, startTrade, customRelays, session, trades, sandbox, markListingSold, setListingRestock, relistListing, setSandbox } = useAppState()
  const navigate = useNavigate()
  const location = useLocation()
  const justPublished = Boolean((location.state as { sellerSetup?: boolean } | null)?.sellerSetup)
  const { copied, copy } = useCopyFeedback()
  const { notify } = useActionFeedback()
  const [busy, setBusy] = useState(false)
  const [fetched, setFetched] = useState<Listing | null>(null)
  const [missing, setMissing] = useState(false)
  const [buyError, setBuyError] = useState('')
  const [soldBusy, setSoldBusy] = useState(false)
  const [soldError, setSoldError] = useState('')
  const [soldDone, setSoldDone] = useState(false)
  const [restockBusy, setRestockBusy] = useState(false)
  const [restockError, setRestockError] = useState('')
  const [relistBusy, setRelistBusy] = useState(false)
  const [relistError, setRelistError] = useState('')
  const [lookupTick, setLookupTick] = useState(0)

  const cached = useMemo(() => findListingByShareId(listings, id), [id, listings])
  const listing = cached ?? fetched
  const cachedId = cached?.id
  const reputationAttached = Boolean(listing && listing.reputationAttached !== false && !listing.sample)
  const { reputation, loading: reputationLoading } = useSellerReputation(
    listing?.pubkey,
    customRelays,
    reputationAttached,
  )

  useEffect(() => {
    takeOnboardingReturn()
  }, [id])

  useEffect(() => {
    setFetched(null)
    setMissing(false)
    if (!id) {
      setMissing(true)
      return
    }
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
  }, [cachedId, customRelays, id, lookupTick])

  if (!listing && !missing) {
    return <ItemLookupSkeleton />
  }

  if (!listing) {
    return (
      <section className="stack empty-state" data-listing-missing="true">
        <h1>Listing not found</h1>
        <p className="muted">
          No relay returned this listing. Ask the seller to publish it again, then open the link once more.
        </p>
        <button
          type="button"
          className="primary tap"
          onClick={() => {
            setMissing(false)
            setLookupTick((tick) => tick + 1)
          }}
        >
          Try again
        </button>
        <Link className="quiet-link tap" to="/listings">
          Back to listings
        </Link>
      </section>
    )
  }

  const networkBlock = listing.sample ? null : listingNetworkBlockMessage(listing)
  if (networkBlock) {
    return (
      <section className="stack">
        <h1>{networkBlock}</h1>
        <p className="muted">
          This share link is for a listing on another Arkade network. It cannot be bought here.
        </p>
        <Link className="primary tap" to="/listings">
          Back to listings
        </Link>
      </section>
    )
  }

  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const share = `${window.location.origin}${listingSharePath(listing)}`
  const current = listing
  const relays = activeRelays(customRelays)
  const locallySaved = isLocallySavedListing(listing)
  const canRebroadcast = canRebroadcastListing(listing, session?.pubkey, locallySaved)
  const ownListing = isOwnListing(listing, session?.pubkey, sandbox && locallySaved)
  const hiddenTradeIds = new Set(readHiddenTradeIds())
  // Hidden trades are a local Trades-list preference; only finished trades can be hidden.
  const listingTrades = ownListing
    ? tradesForListing(trades, listing).filter((item) => !(hiddenTradeIds.has(item.id) && isTradeFinished(item.trade)))
    : []
  const canMarkSold = Boolean(
    session?.pubkey && listing.pubkey === session.pubkey && listing.status !== 'sold' && !listing.sample,
  )
  const listingUnavailable = listing.status !== 'active'
  const accountReady = liveOfferAccountReady(session)
  const liveOfferBlocked = liveListingNeedsLiveOffer(listing, sandbox, session)
  const publisherRole = listingPublisherRole(listing)
  const takerRole = listing.sample ? defaultPracticeRole(listing) : takerRoleForListing(listing)
  const viewerRole = ownListing ? publisherRole : takerRole
  const viewerBond = viewerRole === 'buyer' ? payoff.buyerBond : payoff.sellerBond
  const counterpartyRole = viewerRole === 'buyer' ? 'seller' : 'buyer'
  const counterpartyBond = counterpartyRole === 'buyer' ? payoff.buyerBond : payoff.sellerBond

  async function buy() {
    if (ownListing) return
    if (liveListingNeedsLiveOffer(current, sandbox, session)) {
      setBuyError(sandbox ? LIVE_LISTING_DEMO_OFFER_MESSAGE : LIVE_OFFER_ACCOUNT_MESSAGE)
      return
    }
    setBusy(true)
    setBuyError('')
    try {
      const stored = await startTrade(current, {
        userRole: takerRole,
      })
      navigate(`/trades/${stored.id}`)
    } catch (error) {
      setBuyError(error instanceof Error ? error.message : 'Could not start this trade.')
    } finally {
      setBusy(false)
    }
  }

  async function switchToLiveForOffer() {
    if (!liveOfferAccountReady(session)) {
      finishLiveAccountSetup()
      return
    }
    setBusy(true)
    setBuyError('')
    try {
      setSandbox(false)
    } catch (error) {
      setBuyError(error instanceof Error ? error.message : 'Could not switch to Live mode.')
    } finally {
      setBusy(false)
    }
  }

  function finishLiveAccountSetup() {
    rememberOnboardingReturn(listingSharePath(current))
    navigate('/welcome')
  }

  async function copyShareLink() {
    await copy(share)
  }

  return (
    <section className="item-layout">
      {justPublished && ownListing ? <SellerSetupCard /> : null}
      <ListingGallery images={listingImages(listing)} alt={listing.title} />
      <div className="stack">
        <div className="item-head">
          <h1>{listing.title}</h1>
          <p className="price"><PriceAmount sats={listing.priceSats} /></p>
        <p className="muted">
          {listing.location ? `${listing.location} · ` : ''}
          {isBtcListing(listing)
            ? `${paymentRailLabel(listingPaymentRail(listing))} · ${formatPremium(listing.premiumPct)} · ${Math.round(listing.bondRatio * 100)}% bond`
            : fulfillmentLabel(listing, loadDistanceUnit())}
          {(() => {
            const origin = originFromLocation(loadUserLocation())
            const unit = loadDistanceUnit()
            const distance =
              isBtcListing(listing) && listingPaymentRail(listing) === 'cash'
                ? listingDistanceLabel({ ...listing, fulfillment: 'meetup' }, origin, unit)
                : listingDistanceLabel(listing, origin, unit)
            return distance ? ` · ${distance}` : ''
          })()}
        </p>
          {ownListing || listing.scenarioBadge || isBtcListing(listing) || listing.restock ? (
            <p className="tag-row">
              {ownListing ? <span className="listing-pill">Your listing</span> : null}
              {isBtcListing(listing) ? <span className="listing-pill">{btcSideLabel(listingBtcSide(listing))}</span> : null}
              {listing.scenarioBadge ? <span className="listing-pill">{listing.scenarioBadge}</span> : null}
              {listing.restock ? <span className="listing-pill">More available</span> : null}
            </p>
          ) : null}
        </div>
        <p>{listing.description}</p>
        {isBtcListing(listing) && formatFiatRange(listing.fiatMinUsd, listing.fiatMaxUsd) ? (
          <p className="muted">Fiat range {formatFiatRange(listing.fiatMinUsd, listing.fiatMaxUsd)}</p>
        ) : null}
        <SellerReputation
          reputation={reputation}
          listingBondRatio={listing.bondRatio}
          attached={reputationAttached}
          loading={reputationLoading}
          compact
        />
        {ownListing ? (
          <>
            <div className="hero-actions">
              <button type="button" className="primary tap" onClick={() => void copyShareLink()}>
                {copied ? 'Copied ✓' : 'Copy share link'}
              </button>
            </div>
            {listing.status === 'sold' || soldDone ? (
              <p className="sold-note">This listing is marked sold and is off the market.</p>
            ) : listing.status === 'pending' ? (
              <p className="sold-note">This listing is hidden while a trade is in escrow.</p>
            ) : null}
            {session?.pubkey && listing.pubkey === session.pubkey && !listing.sample ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={Boolean(listing.restock)}
                  disabled={restockBusy}
                  onChange={(event) => {
                    const next = event.target.checked
                    setRestockBusy(true)
                    setRestockError('')
                    notify(next ? 'Keeping this listing live…' : 'Updating this listing…', 'working')
                    void setListingRestock(current, next)
                      .then(() => notify('Updated ✓'))
                      .catch((error) => {
                        const message = error instanceof Error ? error.message : 'Could not update this listing.'
                        setRestockError(message)
                        notify(message, 'error')
                      })
                      .finally(() => setRestockBusy(false))
                  }}
                />
                I have more of this item; don't remove this listing
              </label>
            ) : null}
            {restockError ? <p className="error">{restockError}</p> : null}
            {session?.pubkey && listing.pubkey === session.pubkey && listing.status !== 'sold' && !listing.sample ? (
              <button
                type="button"
                className="quiet-link tap"
                disabled={relistBusy}
                onClick={() => {
                  setRelistBusy(true)
                  setRelistError('')
                  notify('Listing this item again…', 'working')
                  void relistListing(current)
                    .then(() => notify('Listed again ✓'))
                    .catch((error) => {
                      const message = error instanceof Error ? error.message : 'Could not list this item again.'
                      setRelistError(message)
                      notify(message, 'error')
                    })
                    .finally(() => setRelistBusy(false))
                }}
              >
                {relistBusy ? 'Listing again…' : 'List again for 7 days'}
              </button>
            ) : null}
            {relistError ? <p className="error">{relistError}</p> : null}
            {canMarkSold ? (
              <button
                type="button"
                className="quiet-link tap"
                disabled={soldBusy}
                onClick={() => {
                  setSoldBusy(true)
                  setSoldError('')
                  notify('Marking listing as sold…', 'working')
                  void markListingSold(current)
                    .then(() => {
                      setSoldDone(true)
                      notify('Updated ✓')
                    })
                    .catch((error) => {
                      const message = error instanceof Error ? error.message : 'Could not mark this listing as sold.'
                      setSoldError(message)
                      notify(message, 'error')
                    })
                    .finally(() => setSoldBusy(false))
                }}
              >
                {soldBusy ? 'Marking as sold…' : soldDone ? 'Updated ✓' : 'Take it off the market'}
              </button>
            ) : null}
            {soldError ? <p className="error">{soldError}</p> : null}
            <LazyV03ListingOffers listing={listing} />
            <section className="listing-trades">
              <h2>Offers</h2>
              {listingTrades.length === 0 ? (
                <p className="muted">No offers yet. Share the link to get some.</p>
              ) : (
                listingTrades.map((item) => (
                  <Link key={item.id} to={`/trades/${item.id}`} className="panel trade-row">
                    <div className="trade-row-main">
                      <p className="kicker">{item.demo ? 'Demo' : 'Trade'}</p>
                      <h3>{item.trade.listing.title}</h3>
                      <p>{tradeStatusLabel(item.trade)}</p>
                    </div>
                    <strong><PriceAmount sats={item.trade.listing.priceSats} /></strong>
                  </Link>
                ))
              )}
            </section>
          </>
        ) : (
          <>
            {listingUnavailable ? (
              <p className="sold-note">
                {listing.status === 'sold'
                  ? 'This listing is sold and is no longer available.'
                  : 'This listing is hidden while a trade is in escrow.'}
              </p>
            ) : liveOfferBlocked ? (
              <>
                {isBtcListing(listing) ? null : <ItemPromises listing={listing} />}
                <LiveOfferGate
                  sandbox={sandbox}
                  session={session}
                  accountReady={accountReady}
                  busy={busy}
                  copied={copied}
                  onSwitchToLive={() => void switchToLiveForOffer()}
                  onFinishAccount={finishLiveAccountSetup}
                  onCopyShare={() => void copyShareLink()}
                />
              </>
            ) : (
              <LazyV03ItemOffer
                listing={listing}
                fallback={(
                  <>
                    {isBtcListing(listing) ? null : <ItemPromises listing={listing} />}
                    <div className="hero-actions item-actions">
                      <button type="button" className="primary tap" onClick={() => void buy()} disabled={busy}>
                        {busy
                          ? 'Starting…'
                          : listing.sample && defaultPracticeRole(listing) === 'seller'
                            ? 'Practice as seller'
                            : isBtcListing(listing)
                              ? listingBtcSide(listing) === 'buy'
                                ? 'Sell BTC to this buyer'
                                : 'Buy this BTC'
                              : 'Make an offer'}
                      </button>
                      <button type="button" className="ghost tap" onClick={() => void copyShareLink()}>
                        {copied ? 'Copied ✓' : 'Copy share link'}
                      </button>
                    </div>
                  </>
                )}
              />
            )}
            {buyError ? <p className="error">{buyError}</p> : null}
          </>
        )}
        <details className="panel advanced-box" data-disclosure="escrow-bond">
          <summary>How a trade works</summary>
          <ShelterCallout compact />
          <p className="kicker">You lock</p>
          <DepositLedger role={viewerRole} itemSats={listing.priceSats} bondSats={viewerBond} />
          <p className="kicker">{counterpartyRole === 'buyer' ? 'Buyer locks' : 'Seller locks'}</p>
          <DepositLedger
            role={counterpartyRole}
            itemSats={listing.priceSats}
            bondSats={counterpartyBond}
            note={
              counterpartyRole === 'buyer'
                ? 'The buyer’s bond comes back on mutual sign-off'
                : 'The seller’s matched bond comes back on mutual sign-off'
            }
          />
          <p className="muted">
            {ownListing
              ? isBtcListing(listing)
                ? 'Share this link so a counterparty can take the offer. Both sides lock a refundable deposit, then settle the fiat payment in chat.'
                : 'You lock a refundable deposit when a buyer starts a trade. Share this link so a buyer can pay the item price plus their own refundable deposit.'
              : isBtcListing(listing)
                ? `Both sides lock a refundable deposit. After deposits lock, complete the ${paymentRailLabel(listingPaymentRail(listing))} payment and confirm in chat. Mutual cancel and partial refund still work.`
                : 'You pay the item price plus a refundable deposit. After you confirm you got the item, withdraw your returned deposit now to your Lightning Address from Wallet. BFire is for active trades, not storage.'}
          </p>
        </details>
        <details className="panel advanced-box" data-disclosure="listing-protocol">
          <summary>Listing details</summary>
          <ForfeitBeneficiary listing={listing} />
          {canRebroadcast ? <RebroadcastListing listing={listing} relays={relays} /> : null}
        </details>
      </div>
    </section>
  )
}
