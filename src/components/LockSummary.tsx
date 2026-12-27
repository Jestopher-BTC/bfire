import { formatSatsWithUsd } from '../lib/btcPrice'
import { forfeitLabelFor } from '../lib/forfeitRegistry'
import { MAX_TRADE_TIMEOUT_SEC } from '../protocol/tradeRuntime'
import type { Listing, Payoff, Role } from '../types'
import { listingForfeitAddress } from './ForfeitBeneficiary'

/** Plain length of the trade window, for example "48 hours" or "5 days". */
export function tradeWindowLabel(timeoutSec: number): string {
  const hours = Math.max(1, Math.round(Math.min(timeoutSec, MAX_TRADE_TIMEOUT_SEC) / 3600))
  if (hours <= 72) return `${hours} hour${hours === 1 ? '' : 's'}`
  return `${Math.floor(hours / 24)} days`
}

export function DeadlineNote({ listing }: { listing: Pick<Listing, 'timeoutSec' | 'forfeit' | 'forfeitAddress'> }) {
  return (
    <p className="deadline-note" data-deadline-note="true">
      <strong>You have {tradeWindowLabel(listing.timeoutSec)} to finish after the seller accepts.</strong> If time runs
      out, both people lose everything they locked. Those sats go to {forfeitLabelFor(listingForfeitAddress(listing))}.
    </p>
  )
}

/** The full amount this person must lock, shown before they start a trade. */
export function LockSummary({ listing, payoff, role }: { listing: Listing; payoff: Payoff; role: Role }) {
  const buyer = role === 'buyer'
  return (
    <div className="panel stack lock-summary" data-lock-summary="true">
      <p className="lock-summary-total">
        You lock <strong>{formatSatsWithUsd(buyer ? payoff.buyerLock : payoff.sellerBond)}</strong>
      </p>
      <p>
        {buyer
          ? `${formatSatsWithUsd(payoff.priceSats)} is the price. ${formatSatsWithUsd(payoff.buyerBond)} is a deposit that you get back when the trade finishes.`
          : 'This is a deposit that you get back when the trade finishes.'}
      </p>
      <p className="muted">
        {buyer
          ? `The seller also locks a ${formatSatsWithUsd(payoff.sellerBond)} deposit.`
          : `The buyer locks ${formatSatsWithUsd(payoff.buyerLock)}.`}
      </p>
      <DeadlineNote listing={listing} />
    </div>
  )
}
