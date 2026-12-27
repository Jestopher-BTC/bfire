import {
  UNVERIFIED_FORFEIT_WARNING,
  displayForfeitAddress,
  forfeitLabelFor,
  isVerifiedForfeitAddress,
} from '../lib/forfeitRegistry'
import type { Listing } from '../types'

export function listingForfeitAddress(listing: Pick<Listing, 'forfeit' | 'forfeitAddress'>): string {
  return (listing.forfeitAddress || listing.forfeit || '').trim()
}

export function ForfeitBeneficiary({
  listing,
  compact = false,
}: {
  listing: Pick<Listing, 'forfeit' | 'forfeitAddress'>
  compact?: boolean
}) {
  const address = listingForfeitAddress(listing)
  const verified = isVerifiedForfeitAddress(address)
  // The listing's own label tag is seller-written, so a fake "OpenSats" label must never reach this screen.
  const label = forfeitLabelFor(address)
  const shown = displayForfeitAddress(address)

  return (
    <section className={`forfeit-beneficiary stack ${verified ? 'verified' : 'unverified'}`} data-forfeit={verified ? 'verified' : 'custom'}>
      <p className="kicker">If this trade times out</p>
      <p>
        Locked sats go to <strong>{label}</strong>
        {compact || !shown ? null : <> · {shown}</>}
      </p>
      {verified ? (
        <span className="verified-badge">Verified beneficiary</span>
      ) : (
        <p className="forfeit-warning" role="status">
          {UNVERIFIED_FORFEIT_WARNING}
        </p>
      )}
    </section>
  )
}
