import { useState } from 'react'
import { LineIcon } from './LineIcon'
import {
  TIER_NEW,
  bondUnlockExplanation,
  listingBondBelowVerifiedTier,
  type ReputationSnapshot,
} from '../protocol/reputation'

export function SellerReputation({
  reputation,
  listingBondRatio,
  attached = true,
  loading = false,
  compact = false,
}: {
  reputation: ReputationSnapshot
  listingBondRatio: number
  attached?: boolean
  loading?: boolean
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const displayTier = attached ? reputation.tier : TIER_NEW
  const requiredBond = attached ? reputation.tier.bondRatio : 1
  const underbonded = listingBondBelowVerifiedTier(listingBondRatio, requiredBond)
  const positive = reputation.reviews.filter((item) => item.review.rating === 'positive').length
  const negative = reputation.reviews.filter((item) => item.review.rating === 'negative').length

  const fresh = !attached || reputation.uniqueCounterparties === 0
  const counts = loading
    ? 'Checking finished trades…'
    : !attached
      ? 'Trades without a public record'
      : reputation.uniqueCounterparties === 0
        ? 'No finished trades yet'
        : `${reputation.uniqueCounterparties} finished trade${reputation.uniqueCounterparties === 1 ? '' : 's'} · ${positive} positive · ${negative} negative`

  return (
    <section className="seller-reputation stack" data-reputation={attached ? displayTier.name : 'anonymous'}>
      <div className="seller-line">
        <LineIcon name="person" />
        <div>
          <strong>{fresh ? 'New seller' : displayTier.badge}</strong>
          {loading ? <span className="skeleton-block skeleton-short reputation-skeleton" aria-hidden="true" /> : null}
          <p className="muted reputation-counts">{counts}</p>
        </div>
      </div>
      {attached && !compact ? (
        <p className="muted">{bondUnlockExplanation(reputation.tier, reputation.uniqueCounterparties)}</p>
      ) : null}
      {underbonded ? (
        <p className="bond-warning" role="status">
          This listing asks for a {Math.round(listingBondRatio * 100)}% bond, which is lower than this seller’s verified
          tier allows. Treat the deposit as unverified.
        </p>
      ) : null}
      {attached && reputation.reviews.length ? (
        <div className="reputation-reviews">
          <button type="button" className="ghost tap" onClick={() => setOpen((value) => !value)}>
            {open ? 'Hide recent reviews' : `Show recent reviews (${reputation.reviews.length})`}
          </button>
          {open ? (
            <ul className="review-list">
              {reputation.reviews.slice(0, 8).map((item) => (
                <li key={item.review.event.id} className="review-item">
                  <div className="review-meta">
                    <span className={`review-pill ${item.qualified ? 'verified' : 'new'}`}>{item.reviewerLabel}</span>
                    <span className={item.review.rating === 'positive' ? 'review-positive' : 'review-negative'}>
                      {item.review.rating === 'positive' ? 'Positive' : 'Negative'}
                    </span>
                  </div>
                  {item.review.content ? <p>{item.review.content}</p> : <p className="muted">No written note.</p>}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
