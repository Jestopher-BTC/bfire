import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { formatSats } from '../lib/format'
import { listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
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

export function BtcMarketPage() {
  const { listings, refreshListings, trades, sandbox } = useAppState()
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
    <section className="stack">
      <div className="hero-panel compact">
        <h1>Buy/Sell BTC</h1>
        <p>
          Post or take a Bitcoin offer. Zelle is the default payment method. Both sides still lock a refundable deposit,
          then finish the fiat payment in the trade chat.
        </p>
        <div className="hero-actions">
          <Link className="primary tap" to="/btc/new">
            Post an offer
          </Link>
          <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
            Refresh
          </button>
        </div>
      </div>

      <input
        className="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search offers, rails, or cities"
      />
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
      <div className="filter-pills" role="group" aria-label="Payment rail">
        <button type="button" className={rail === 'all' ? 'chip on tap' : 'chip tap'} onClick={() => setRail('all')}>
          All rails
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
              <th>Rail</th>
              <th className="hide-mobile">Bond</th>
              <th className="hide-mobile">Range</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.id}>
                <td>
                  <Link to={listingSharePath(item)}>
                    <strong>{btcSideLabel(listingBtcSide(item))}</strong>
                    <div className="muted">{item.summary}</div>
                  </Link>
                </td>
                <td className="tabular">
                  <Link to={listingSharePath(item)}>{formatSats(item.priceSats)}</Link>
                </td>
                <td>
                  <Link to={listingSharePath(item)}>{formatPremium(item.premiumPct)}</Link>
                </td>
                <td>
                  <Link to={listingSharePath(item)}>{paymentRailLabel(listingPaymentRail(item))}</Link>
                </td>
                <td className="hide-mobile tabular">
                  <Link to={listingSharePath(item)}>{Math.round(item.bondRatio * 100)}%</Link>
                </td>
                <td className="hide-mobile">
                  <Link to={listingSharePath(item)}>{formatFiatRange(item.fiatMinUsd, item.fiatMaxUsd) ?? '—'}</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
