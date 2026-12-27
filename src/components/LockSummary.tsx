import { forfeitLabelFor } from '../lib/forfeitRegistry'
import { MAX_TRADE_TIMEOUT_SEC } from '../protocol/constants'
import { usesStepSchedule } from '../lib/tradeSchedule'
import type { Listing } from '../types'
import { listingForfeitAddress } from './ForfeitBeneficiary'

/** Plain length of the trade window, for example "48 hours" or "5 days". */
export function tradeWindowLabel(timeoutSec: number): string {
  const hours = Math.max(1, Math.round(Math.min(timeoutSec, MAX_TRADE_TIMEOUT_SEC) / 3600))
  if (hours <= 72) return `${hours} hour${hours === 1 ? '' : 's'}`
  return `${Math.floor(hours / 24)} days`
}

export function DeadlineNote({ listing }: { listing: Pick<Listing, 'timeoutSec' | 'forfeit' | 'forfeitAddress' | 'market' | 'category' | 'event'> }) {
  if (usesStepSchedule(listing)) {
    return (
      <p className="deadline-note" data-deadline-note="true">
        The app sets a date for each step. You have {tradeWindowLabel(listing.timeoutSec)} in total after the seller
        accepts. If the trade is still open then, both people lose everything they locked. Those sats go to{' '}
        {forfeitLabelFor(listingForfeitAddress(listing))}.
      </p>
    )
  }
  return (
    <p className="deadline-note" data-deadline-note="true">
      <strong>You have {tradeWindowLabel(listing.timeoutSec)} to finish after the seller accepts.</strong> If time runs
      out, both people lose everything they locked. Those sats go to {forfeitLabelFor(listingForfeitAddress(listing))}.
    </p>
  )
}
