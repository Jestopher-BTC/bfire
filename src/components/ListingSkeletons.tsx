export function ListingSkeletons({ count = 4 }: { count?: number }) {
  return (
    <div className="listing-grid" data-listing-skeletons="true" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="listing-card listing-skeleton">
          <div className="listing-card-photo">
            <span className="skeleton-block skeleton-photo" />
          </div>
          <div className="listing-card-text">
            <span className="skeleton-block skeleton-title" />
            <span className="skeleton-block skeleton-price" />
            <span className="skeleton-block skeleton-short" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function BtcOfferSkeletons({ count = 4 }: { count?: number }) {
  return (
    <ul className="btc-offers" data-btc-skeletons="true" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="btc-offer-skeleton">
          <span className="btc-offer-head">
            <span className="skeleton-block skeleton-title" />
            <span className="skeleton-block skeleton-price" />
          </span>
          <span className="skeleton-block" />
          <span className="skeleton-block skeleton-short" />
        </li>
      ))}
    </ul>
  )
}

export function TradeSkeletons({ count = 2 }: { count?: number }) {
  return (
    <div className="trade-skeletons" data-trade-skeletons="true" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="turn-card trade-skeleton">
          <span className="skeleton-block skeleton-avatar" />
          <div className="listing-card-text">
            <span className="skeleton-block skeleton-title" />
            <span className="skeleton-block skeleton-short" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ItemLookupSkeleton() {
  return (
    <section className="item-layout" data-item-skeleton="true" aria-busy="true">
      <span className="skeleton-block skeleton-hero" aria-hidden="true" />
      <div className="stack" aria-hidden="true">
        <span className="skeleton-block skeleton-title" />
        <span className="skeleton-block skeleton-price" />
        <span className="skeleton-block skeleton-short" />
        <span className="skeleton-block" />
        <span className="skeleton-block" />
        <span className="skeleton-block skeleton-short" />
      </div>
      <h1 className="visually-hidden">Looking up this listing</h1>
      <p className="visually-hidden">Checking the relays for this share link…</p>
    </section>
  )
}

export function TradeScreenSkeleton({ label = 'Opening your trade…' }: { label?: string }) {
  return (
    <section className="stack trade-screen-skeleton" data-trade-screen-skeleton="true" aria-busy="true">
      <div className="trade-head-item" aria-hidden="true">
        <span className="skeleton-block skeleton-avatar" />
        <div className="listing-card-text">
          <span className="skeleton-block skeleton-title" />
          <span className="skeleton-block skeleton-short" />
        </div>
      </div>
      <span className="skeleton-block skeleton-timer" aria-hidden="true" />
      <span className="skeleton-block skeleton-panel" aria-hidden="true" />
      <span className="skeleton-block skeleton-panel" aria-hidden="true" />
      <p className="visually-hidden" role="status">
        {label}
      </p>
    </section>
  )
}

export function WalletBalanceSkeleton() {
  return (
    <span className="wallet-balance-skeleton" data-wallet-balance-skeleton="true">
      <span className="skeleton-block skeleton-balance" aria-hidden="true" />
      <span className="visually-hidden">Syncing wallet balance…</span>
    </span>
  )
}

