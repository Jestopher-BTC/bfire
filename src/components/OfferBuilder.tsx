import { useEffect, useState } from 'react'
import { isBtcListing } from '../lib/btcOffers'
import { formatAmount } from '../lib/priceUnit'
import { defaultHandoffMode } from '../lib/tradeGuide'
import { listingFulfillment } from '../lib/listingLocation'
import { MIN_OFFER_SATS, SHIPPING_ZONE_MAX_LEN, trimShippingZone } from '../protocol/offerTerms'
import { bondAmounts } from '../protocol/payoff'
import type { Listing, OfferMethod, OfferTerms } from '../types'
import { AmountStepper } from './AmountStepper'
import { LineIcon, type LineIconName } from './LineIcon'
import { DeadlineNote } from './LockSummary'
import { PriceAmount } from './PriceAmount'

export interface OfferDraft {
  terms: OfferTerms
  method: OfferMethod | null
  message: string
  shippingZone?: string
}

const METHODS: { id: OfferMethod; label: string; icon: LineIconName; hint: string }[] = [
  { id: 'meetup', label: 'Meetup', icon: 'pin', hint: 'You agree on a public place in chat.' },
  { id: 'pickup', label: 'Pickup', icon: 'home', hint: 'You go to the seller. They share the address after you both lock.' },
  { id: 'delivery', label: 'Delivery', icon: 'truck', hint: 'You share your address privately after you both lock.' },
]

function startMethod(listing: Listing): OfferMethod | null {
  const kind = listingFulfillment(listing)
  if (kind === 'digital') return null
  if (kind === 'shipping') return 'delivery'
  if (kind === 'meetup') return 'meetup'
  return defaultHandoffMode(listing) === 'ship' ? 'delivery' : 'meetup'
}

function offListing(listing: Listing, method: OfferMethod | null): string {
  const kind = listingFulfillment(listing)
  if (kind === 'meetup' && method === 'delivery') return ' This listing is meetup only, so the seller must agree to deliver.'
  if (kind === 'shipping' && method && method !== 'delivery') return ' This listing ships only, so the seller must agree to meet.'
  return ''
}

/** The buyer's whole offer on one screen: how, how much, and the deposit. */
export function OfferBuilder({
  listing,
  advisedBond = 1,
  busy,
  onSend,
  onDraftChange,
}: {
  listing: Listing
  /** The deposit that suits this seller's record. */
  advisedBond?: number
  busy: boolean
  onSend: (draft: OfferDraft) => void
  onDraftChange?: (draft: Pick<OfferDraft, 'method'>) => void
}) {
  const [method, setMethod] = useState(() => startMethod(listing))
  const [itemSats, setItemSats] = useState(listing.priceSats)
  const [deliverySats, setDeliverySats] = useState(0)
  const [bondRatio, setBondRatio] = useState(listing.bondRatio)
  const [message, setMessage] = useState('')
  const [shippingZone, setShippingZone] = useState('')
  const btc = isBtcListing(listing)
  useEffect(() => {
    onDraftChange?.({ method })
  }, [method, onDraftChange])
  const extraSats = method === 'delivery' ? deliverySats : 0
  const total = itemSats + extraSats
  const { buyerBond, buyerLock } = bondAmounts(total, bondRatio)
  const bonds = [...new Set([1, 0.5, 0.25, listing.bondRatio])].sort((a, b) => b - a)

  return (
    <form
      className="offer-builder"
      data-offer-builder="true"
      onSubmit={(event) => {
        event.preventDefault()
        onSend({
          terms: { itemSats, extraSats, bondRatio },
          method,
          message: message.trim(),
          ...(method === 'delivery' && trimShippingZone(shippingZone)
            ? { shippingZone: trimShippingZone(shippingZone) }
            : {}),
        })
      }}
    >
      {method && !btc ? (
        <section>
          <h2>How do you want to get it?</h2>
          <div className="method-picker" role="group" aria-label="How do you want to get it?">
            {METHODS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={method === item.id ? 'pick on' : 'pick'}
                aria-pressed={method === item.id}
                onClick={() => setMethod(item.id)}
              >
                <LineIcon name={item.icon} />
                {item.label}
              </button>
            ))}
          </div>
          <p className="muted">
            {METHODS.find((item) => item.id === method)?.hint}
            {offListing(listing, method)}
          </p>
        </section>
      ) : null}

      {btc ? null : (
        <section>
          <h2>What will you pay?</h2>
          <AmountStepper
            label="For the item"
            hint={`They ask ${formatAmount(listing.priceSats)}`}
            sats={itemSats}
            min={Math.min(MIN_OFFER_SATS, listing.priceSats)}
            onChange={setItemSats}
          />
          {method === 'delivery' ? (
            <AmountStepper
              label="Extra for delivery"
              hint="Postage and their time"
              sats={deliverySats}
              min={0}
              step={5}
              onChange={setDeliverySats}
            />
          ) : null}
          {method === 'delivery' ? (
            <label>
              ZIP / city / state / country (optional)
              <input
                aria-label="ZIP / city / state / country (optional)"
                value={shippingZone}
                maxLength={SHIPPING_ZONE_MAX_LEN}
                onChange={(event) => setShippingZone(event.target.value)}
                placeholder="90210, CA, US"
                autoComplete="off"
              />
              <span className="muted">
                Helps the seller estimate shipping before accepting. Exact street address is only shared after both deposits lock.
              </span>
            </label>
          ) : null}
        </section>
      )}

      {btc ? null : (
        <section>
          <div>
            <h2>Deposit from each side</h2>
            <p className="muted">You both get it back when you finish.</p>
          </div>
          <div className="bond-picker" role="group" aria-label="Deposit from each side">
            {bonds.map((ratio) => (
              <button
                key={ratio}
                type="button"
                className={bondRatio === ratio ? 'pick on' : 'pick'}
                aria-pressed={bondRatio === ratio}
                onClick={() => setBondRatio(ratio)}
              >
                {Math.round(ratio * 100)}%{ratio === advisedBond ? ', advised' : ''}
              </button>
            ))}
          </div>
          <p className="muted">
            {bondRatio >= advisedBond
              ? advisedBond === 1
                ? 'Best with a new seller. It gives them a strong reason to deliver.'
                : 'This suits the seller’s record of finished trades.'
              : 'You lock less, but the seller has less to lose. They must agree to it.'}
          </p>
        </section>
      )}

      <label>
        Message
        <textarea
          rows={2}
          maxLength={2000}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Say hello, or ask a question"
        />
      </label>

      <dl className="money-lines" data-offer-total="true">
        <div className="total">
          <dt>You pay the seller</dt>
          <dd><PriceAmount sats={total} /></dd>
        </div>
        <div>
          <dt>Your deposit, returned</dt>
          <dd><PriceAmount sats={buyerBond} /></dd>
        </div>
        <div>
          <dt>You lock if they accept</dt>
          <dd><PriceAmount sats={buyerLock} both /></dd>
        </div>
      </dl>
      <DeadlineNote listing={listing} />

      <div className="action-bar">
        <button type="submit" className="primary tap" disabled={busy}>
          {busy ? 'Sending…' : 'Send offer'}
        </button>
        <p className="muted">Free to send. You lock nothing until they accept.</p>
      </div>
    </form>
  )
}
