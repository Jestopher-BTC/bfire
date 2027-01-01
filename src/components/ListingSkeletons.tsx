export function ListingSkeletons({ count = 4 }: { count?: number }) {
  return (
    <div className="listing-grid" data-listing-skeletons="true" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="listing-card listing-skeleton">
          <div className="listing-card-photo">
            <span className="skeleton-block skeleton-photo" />
          </div>
          <div className="listing-card-text">
            <span className="skeleton-block" />
            <span className="skeleton-block skeleton-short" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function TradeSkeletons({ count = 2 }: { count?: number }) {
  return (
    <div className="trade-skeletons" data-trade-skeletons="true" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="turn-card trade-skeleton">
          <span className="skeleton-block skeleton-avatar" />
          <div className="listing-card-text">
            <span className="skeleton-block" />
            <span className="skeleton-block skeleton-short" />
          </div>
        </div>
      ))}
    </div>
  )
}
