import { formatAmount } from '../lib/priceUnit'
import type { OfferMethod, TradeState } from '../types'
import { PriceAmount } from './PriceAmount'

export const METHOD_LABEL: Record<OfferMethod, string> = {
  meetup: 'Meetup',
  pickup: 'Pickup',
  delivery: 'Delivery',
}

/** What the buyer offers, next to what the seller asked. `asking` comes from this device's own copy of the listing. */
export function OfferReview({ trade, asking }: { trade: TradeState; asking?: { priceSats: number; bondRatio: number } | null }) {
  const { offerTerms: terms, offerMethod: method, listing } = trade
  const itemSats = terms?.itemSats ?? listing.priceSats
  const extra = terms?.extraSats ?? 0
  const lower = Boolean(asking && itemSats < asking.priceSats)
  const lowerBond = Boolean(asking && listing.bondRatio < asking.bondRatio)
  return (
    <div className="offer-review" data-offer-review="true">
      <dl className="money-lines">
        <div className="total">
          <dt>Offer</dt>
          <dd><PriceAmount sats={listing.priceSats} both /></dd>
        </div>
        {asking && itemSats !== asking.priceSats ? (
          <div>
            <dt>Asking price</dt>
            <dd><PriceAmount sats={asking.priceSats} /></dd>
          </div>
        ) : null}
        {extra ? (
          <div>
            <dt>Included for delivery</dt>
            <dd><PriceAmount sats={extra} /></dd>
          </div>
        ) : null}
        {method ? (
          <div>
            <dt>How</dt>
            <dd>{METHOD_LABEL[method]}</dd>
          </div>
        ) : null}
        {method === 'delivery' && trade.shippingZone ? (
          <div className="shipping-zone-callout" data-shipping-zone="true">
            <dt>Ships toward</dt>
            <dd>{trade.shippingZone}</dd>
          </div>
        ) : null}
        <div>
          <dt>Deposit from each side</dt>
          <dd>{Math.round(listing.bondRatio * 100)}%</dd>
        </div>
      </dl>
      {lower || lowerBond ? (
        <p className="notice" role="note">
          {lower ? `This is ${formatAmount(asking!.priceSats - itemSats)} below your asking price. ` : ''}
          {lowerBond ? `It uses a ${Math.round(listing.bondRatio * 100)}% deposit. You asked for ${Math.round(asking!.bondRatio * 100)}%.` : ''}
        </p>
      ) : null}
    </div>
  )
}
