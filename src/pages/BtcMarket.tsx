import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { listingFeedBusy, listingFeedLoadingCopy } from '../lib/listingFeed'
import { BtcOfferSkeletons } from '../components/ListingSkeletons'
import { PriceAmount } from '../components/PriceAmount'
import { listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
import { MarketTabs } from '../components/MarketTabs'
import {
  PAYMENT_RAILS,
  btcSideLabel,
  formatFiatRange,
  formatPremium,
  isBtcListing,
  listingBtcSide,
  listingPaymentRail,
  paymentRailLabel,
} from '../lib/btcOffers'
import type { BtcSide, PaymentRail } from '../types'
import { useUserLocation } from '../hooks/useUserLocation'
import { useDistanceUnit } from '../hooks/useDistanceUnit'
import { listingDistanceLabel, originFromLocation } from '../lib/listingProximity'

export function BtcMarketPage() {
  const { listings, listingFeed, refreshListings, trades, sandbox } = useAppState()
  const feedBusy = listingFeed ? listingFeedBusy(listingFeed) : false
  const { location } = useUserLocation()
  const { unit } = useDistanceUnit()
  const origin = originFromLocation(location)
  const [side, setSide] = useState<BtcSide | 'all'>('all')
  const [rail, setRail] = useState<PaymentRail | 'all'>('all')
  const [query, setQuery] = useState('')

  const visible = useMemo(() => {
    return listings.filter((item) => {
      if (!isBtcListing(item)) return false
      if (!sandbox && item.sample) return false
      if (!listingVisibleOnMarket(item)) return false
      if (listingHiddenByLiveUserTrade(item, trades)) return false
      if (side !== 'all' && listingBtcSide(item) !== side) return false
      if (rail !== 'all' && listingPaymentRail(item) !== rail) return false
      const hay = `${item.title} ${item.summary} ${item.location} ${paymentRailLabel(listingPaymentRail(item))}`.toLowerCase()
      if (query && !hay.includes(query.toLowerCase())) return false
      return true
    })
  }, [listings, query, rail, sandbox, side, trades])

  return (
    <section className="stack market-page">
      <h1 className="visually-hidden">Bitcoin offers</h1>
      <MarketTabs>
        <button type="button" className="tab-tool" onClick={() => void refreshListings()}>
          Refresh
        </button>
      </MarketTabs>
      {sandbox ? (
        <p>Pay with Zelle or another method. Both people lock a deposit, then finish the payment in chat.</p>
      ) : (
        <div className="panel stack" role="status">
          <h2>Live Bitcoin offers are paused</h2>
          <p>They return after an escrow update. You can still try one in Practice mode.</p>
        </div>
      )}

      <input
        className="search"
        aria-label="Search Bitcoin offers"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search offers or cities"
      />
      <div className="btc-filters">
        <div className="filter-pills" role="group" aria-label="Offer side">
          {(['all', 'buy', 'sell'] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={side === item}
              className={side === item ? 'chip on tap' : 'chip tap'}
              onClick={() => setSide(item)}
            >
              {item === 'all' ? 'All' : btcSideLabel(item)}
            </button>
          ))}
        </div>
        <select
          aria-label="Payment method"
          value={rail}
          onChange={(event) => setRail(event.target.value as PaymentRail | 'all')}
        >
          <option value="all">Any payment</option>
          {PAYMENT_RAILS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      {feedBusy && listingFeed ? (
        <div className="market-feed-status-row">
          <p className="muted market-feed-status" role="status" aria-live="polite">
            {listingFeedLoadingCopy(listingFeed)}
          </p>
          {listingFeed.phase === 'retrying' ? (
            <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
      {visible.length === 0 && feedBusy ? (
        <>
          <p className="visually-hidden" role="status">
            Loading Bitcoin offers from relays…
          </p>
          <BtcOfferSkeletons />
        </>
      ) : visible.length === 0 ? (
        <div className="panel empty-market stack">
          <p>No Bitcoin offers match those filters.</p>
          <Link className="primary tap" to="/btc/new">
            Post a Bitcoin offer
          </Link>
        </div>
      ) : (
        <ul className="btc-offers">
          {visible.map((item) => {
            const payment = listingPaymentRail(item)
            const distance = payment === 'cash' ? listingDistanceLabel({ ...item, fulfillment: 'meetup' }, origin, unit) : ''
            const facts = [
              `${Math.round(item.bondRatio * 100)}% deposit`,
              formatFiatRange(item.fiatMinUsd, item.fiatMaxUsd),
              item.location,
              distance,
            ].filter(Boolean)
            return (
              <li key={item.id}>
                <Link to={listingSharePath(item)}>
                  <span className="btc-offer-head">
                    <strong>
                      {btcSideLabel(listingBtcSide(item))} · {paymentRailLabel(payment)}
                    </strong>
                    <strong className="tabular">
                      <PriceAmount sats={item.priceSats} />
                    </strong>
                  </span>
                  <span className="btc-offer-head muted">
                    <span>{item.summary}</span>
                    <span className="tabular">{formatPremium(item.premiumPct)}</span>
                  </span>
                  <span className="muted">{facts.join(' · ')}</span>
                  {item.restock ? <span className="muted">More available</span> : null}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
