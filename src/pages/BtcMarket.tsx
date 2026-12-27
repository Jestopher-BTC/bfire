import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { PriceAmount } from '../components/PriceAmount'
import { listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
import { listingCoverImage } from '../protocol/listing'
import { ShelterCallout, EscrowSeals } from '../components/EscrowSeals'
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
import { LocationBar } from '../components/LocationBar'

export function BtcMarketPage() {
  const { listings, refreshListings, trades, sandbox } = useAppState()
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

  const goods = useMemo(() => {
    return listings.filter((item) => {
      if (isBtcListing(item)) return false
      if (!sandbox && item.sample) return false
      if (!listingVisibleOnMarket(item)) return false
      if (listingHiddenByLiveUserTrade(item, trades)) return false
      return true
    }).slice(0, 3)
  }, [listings, sandbox, trades])

  return (
    <section className="stack market-page">
      <header className="page-head">
        <div>
          <p className="kicker">Trading post · Bitcoin offers</p>
          <h1>Buy/Sell BTC</h1>
          <p>
            Post or take a Bitcoin offer. Zelle is the default payment method. Both sides still lock a refundable deposit,
            then finish the fiat payment in the trade chat.
          </p>
        </div>
        <div className="hero-actions">
          <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
            Refresh
          </button>
          <Link className="primary tap" to="/btc/new">
            Post an offer
          </Link>
        </div>
      </header>

      <ShelterCallout />

      <LocationBar
        shown={visible.length}
        total={visible.length}
        filterActive={false}
        filterSummary=""
        onShowAll={() => undefined}
      />

      <div className="market-toolbar">
        <div className="filter-pills" role="group" aria-label="Offer side">
          {(['all', 'buy', 'sell'] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={side === item ? 'chip on tap' : 'chip tap'}
              onClick={() => setSide(item)}
            >
              {item === 'all' ? 'All sides' : btcSideLabel(item)}
            </button>
          ))}
        </div>
        <input
          className="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search offers, payment methods, or cities"
        />
      </div>
      <div className="filter-pills" role="group" aria-label="Payment method">
        <button type="button" className={rail === 'all' ? 'chip on tap' : 'chip tap'} onClick={() => setRail('all')}>
          Any payment method
        </button>
        {PAYMENT_RAILS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={rail === item.id ? 'chip on tap' : 'chip tap'}
            onClick={() => setRail(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="panel empty-market stack">
          <p>No BTC offers match those filters.</p>
          <Link className="primary tap" to="/btc/new">
            Post a BTC offer
          </Link>
        </div>
      ) : (
        <table className="offer-table">
          <thead>
            <tr>
              <th>Side</th>
              <th>Amount</th>
              <th>Premium</th>
              <th>Pay with</th>
              <th className="hide-mobile">Bond</th>
              <th className="hide-mobile">Range</th>
              <th className="hide-mobile">Location</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.id}>
                <td data-label="Side">
                  <Link to={listingSharePath(item)}>
                    <strong>{btcSideLabel(listingBtcSide(item))}</strong>
                    <div className="muted">{item.summary}</div>
                  </Link>
                </td>
                <td className="tabular" data-label="Amount">
                  <Link to={listingSharePath(item)}><PriceAmount sats={item.priceSats} compact /></Link>
                </td>
                <td className="tabular" data-label="Premium">
                  <Link to={listingSharePath(item)}>{formatPremium(item.premiumPct)}</Link>
                </td>
                <td data-label="Pay with">
                  <Link to={listingSharePath(item)}>{paymentRailLabel(listingPaymentRail(item))}</Link>
                </td>
                <td className="hide-mobile tabular">
                  <Link to={listingSharePath(item)}>{Math.round(item.bondRatio * 100)}%</Link>
                </td>
                <td className="hide-mobile tabular">
                  <Link to={listingSharePath(item)}>{formatFiatRange(item.fiatMinUsd, item.fiatMaxUsd) ?? '—'}</Link>
                </td>
                <td className="hide-mobile">
                  <Link to={listingSharePath(item)}>
                    {item.location || '—'}
                    {listingPaymentRail(item) === 'cash' && listingDistanceLabel({ ...item, fulfillment: 'meetup' }, origin, unit)
                      ? ` · ${listingDistanceLabel({ ...item, fulfillment: 'meetup' }, origin, unit)}`
                      : ''}
                  </Link>
                </td>
                <td className="offer-take">
                  <Link className="primary tap" to={listingSharePath(item)}>
                    Take offer
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {goods.length > 0 ? (
        <section className="stack">
          <div className="section-head">
            <h2>Listings</h2>
            <p className="kicker">Physical goods · both sides deposit</p>
          </div>
          <div className="listing-grid listing-strip">
            {goods.map((item) => (
              <Link key={item.id} to={listingSharePath(item)} className="listing-card protected">
                <div className="listing-card-photo">
                  <img src={listingCoverImage(item)} alt="" />
                </div>
                <div>
                  <p className="kicker">{item.location || 'Nearby'}</p>
                  <h2>{item.title}</h2>
                  <p className="price"><PriceAmount sats={item.priceSats} /></p>
                  <EscrowSeals kinds={['escrow']} />
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  )
}
