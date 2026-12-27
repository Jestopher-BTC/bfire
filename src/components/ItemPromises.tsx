import { listingFulfillment } from '../lib/listingLocation'
import { STEP_TARGET_SEC, usesStepSchedule } from '../lib/tradeSchedule'
import type { Listing } from '../types'
import { LineIcon } from './LineIcon'

const DAY = 24 * 60 * 60

function handoffPromise(listing: Listing): { lead: string; rest: string } {
  const rest = 'The seller puts down a deposit to promise it.'
  if (!usesStepSchedule(listing)) return { lead: 'A fast handover.', rest }
  const kind = listingFulfillment(listing)
  if (kind === 'digital') return { lead: 'Delivered within 1 day.', rest }
  if (kind === 'meetup') return { lead: `Meet within ${STEP_TARGET_SEC.meetup.deliver / DAY} days.`, rest }
  return { lead: `Ships within ${STEP_TARGET_SEC.ship.deliver / DAY} days.`, rest }
}

/** What the buyer gets, in plain words. The lock amount and the risk appear in the offer and before any sats move. */
export function ItemPromises({ listing }: { listing: Listing }) {
  const handoff = handoffPromise(listing)
  return (
    <ul className="promises" data-item-promises="true">
      <li>
        <LineIcon name="truck" />
        <p>
          <strong>{handoff.lead}</strong> {handoff.rest}
        </p>
      </li>
      <li>
        <LineIcon name="shield" />
        <p>
          <strong>You pay when you have it.</strong> Your money waits in escrow until you say so.
        </p>
      </li>
      <li>
        <LineIcon name="return" />
        <p>
          <strong>Your deposit comes back.</strong> You put one down too, and get it back when you finish.
        </p>
      </li>
    </ul>
  )
}
