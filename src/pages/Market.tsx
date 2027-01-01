import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { ListingSkeletons } from '../components/ListingSkeletons'
import { FadeImage } from '../components/FadeImage'
import { listingFeedBusy, listingFeedLoadingCopy } from '../lib/listingFeed'
import { PriceAmount } from '../components/PriceAmount'
import { listingPathFromShareInput, listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
import { MeetupMap } from '../components/MeetupMap'
import { MarketTabs } from '../components/MarketTabs'
import { LocationBar } from '../components/LocationBar'
import { listingMatchesFulfillment } from '../lib/listingLocation'
import {
  listingDistanceLabel,
  listingMatchesScope,
  loadMarketSort,
  MARKET_SORT_OPTIONS,
  originFromLocation,
  parseMarketSort,
  saveMarketSort,
  sortMarketListings,
  type MarketScope,
  type MarketSort,
} from '../lib/listingProximity'
import { listingCoverImage, listingImages } from '../protocol/listing'
import { isBtcListing } from '../lib/btcOffers'
import { isPracticeFixtureListing } from '../sandbox/samples'
import { useUserLocation } from '../hooks/useUserLocation'
import { useDistanceUnit } from '../hooks/useDistanceUnit'
import { formatRadius, nextBrowseRadiusKm } from '../lib/distanceUnits'
import type { FulfillmentKind } from '../types'

export function MarketPage() {
  const { listings, listingFeed, refreshListings, trades } = useAppState()
  const feedBusy = listingFeed ? listingFeedBusy(listingFeed) : false
  const { prefs, location, setRadiusKm, setScope } = useUserLocation()
  const { unit } = useDistanceUnit()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [shareLink, setShareLink] = useState('')
  const [linkError, setLinkError] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [view, setView] = useState<'list' | 'map'>('list')
  const [fulfillment, setFulfillment] = useState<FulfillmentKind | 'all'>('all')
  const [kindScope, setKindScope] = useState<MarketScope>('all')
  const [sort, setSortState] = useState<MarketSort>(() => loadMarketSort())

  const origin = originFromLocation(location)
  const nearbyOn = Boolean(location && prefs.scope === 'nearby')
  const distanceSortNeedsLocation = sort === 'nearest' && !location

  function setSort(next: MarketSort) {
    setSortState(saveMarketSort(next))
  }

  const baseVisible = useMemo(() => {
    return listings.filter((item) => {
      const hay = `${item.title} ${item.summary} ${item.location} ${item.scenarioBadge ?? ''}`.toLowerCase()
      if (query && !hay.includes(query.toLowerCase())) return false
      if (isPracticeFixtureListing(item)) return false
      if (isBtcListing(item)) return false
      if (!listingVisibleOnMarket(item)) return false
      if (listingHiddenByLiveUserTrade(item, trades)) return false
      return true
    })
  }, [listings, query, trades])

  const visible = useMemo(() => {
    const filtered = baseVisible.filter((item) => {
      if (!listingMatchesFulfillment(item, fulfillment)) return false
      if (nearbyOn && !listingMatchesScope(item, 'all', origin, prefs.radiusKm)) return false
      if (kindScope !== 'all' && !listingMatchesScope(item, kindScope, origin, prefs.radiusKm)) return false
      return true
    })
    return sortMarketListings(filtered, sort, origin)
  }, [baseVisible, fulfillment, nearbyOn, origin, prefs.radiusKm, kindScope, sort])

  const filterActive = Boolean(
    visible.length < baseVisible.length || kindScope !== 'all' || fulfillment !== 'all',
  )
  const filterSummary = [
    nearbyOn ? `Nearby${location ? ` · ${location.label}` : ''}` : null,
    nearbyOn && prefs.radiusKm != null ? formatRadius(prefs.radiusKm, unit) : null,
    kindScope !== 'all' ? kindScope : null,
    fulfillment !== 'all' ? fulfillment : null,
  ]
    .filter(Boolean)
    .join(' · ')

  function openShareLink(event: FormEvent) {
    event.preventDefault()
    const path = listingPathFromShareInput(shareLink)
    if (!path) {
      setLinkError('Paste a BFire link first.')
      return
    }
    setLinkError('')
    navigate(path)
  }

  function showAllListings() {
    setScope('all')
    setKindScope('all')
    setFulfillment('all')
  }

  return (
    <section className="stack market-page">
      <h1 className="visually-hidden">Market</h1>

      <div id="listings" className="stack">
        <div className="market-search">
          <input
            className="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search items or cities"
            aria-label="Search items or cities"
          />
        </div>
        <MarketTabs>
          <label className="market-sort">
            <span className="visually-hidden">Sort listings</span>
            <select
              className="tap"
              aria-label="Sort listings"
              value={sort}
              onChange={(event) => setSort(parseMarketSort(event.target.value))}
            >
              {MARKET_SORT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={filterActive || filtersOpen ? 'tab-tool on' : 'tab-tool'}
            aria-expanded={filtersOpen}
            aria-controls="market-filters"
            onClick={() => setFiltersOpen((value) => !value)}
          >
            Filters
          </button>
          <button
            type="button"
            className={view === 'map' ? 'tab-tool on' : 'tab-tool'}
            aria-pressed={view === 'map'}
            onClick={() => setView((value) => (value === 'map' ? 'list' : 'map'))}
          >
            Map
          </button>
        </MarketTabs>
        {distanceSortNeedsLocation ? (
          <p className="market-sort-nudge" role="status">
            Set a <Link to="/settings#location">saved location</Link> to sort by distance. Listings stay newest-first
            until then.
          </p>
        ) : null}
        {filterActive ? (
          <div className="feed-filter-status" role="status" aria-live="polite">
            <span>
              Filtered: {filterSummary} · {visible.length} of {baseVisible.length}
            </span>
            <button type="button" className="ghost tap" onClick={showAllListings}>
              Show all
            </button>
          </div>
        ) : null}
        {filtersOpen ? (
          <div id="market-filters" className="panel stack">
            <LocationBar
              shown={visible.length}
              total={baseVisible.length}
              filterActive={false}
              filterSummary=""
              onShowAll={showAllListings}
            />
            <div className="filter-pills" role="group" aria-label="Delivery">
              {(
                [
                  ['all', 'All'],
                  ['nearby', 'Nearby pickup'],
                  ['ships', 'Ships to me'],
                  ['digital', 'Digital'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={kindScope === id ? 'chip on tap' : 'chip tap'}
                  onClick={() => setKindScope(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <form className="share-box" onSubmit={openShareLink}>
              <label>
                Have a BFire link?
                <input
                  value={shareLink}
                  onChange={(e) => setShareLink(e.target.value)}
                  placeholder="Paste the link here"
                  inputMode="url"
                />
              </label>
              <button className="ghost tap" type="submit">
                Open listing
              </button>
              {linkError ? <p className="error">{linkError}</p> : null}
            </form>
            <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
              Refresh
            </button>
          </div>
        ) : null}
        {view === 'map' ? <MeetupMap listings={visible} center={origin ?? undefined} radiusKm={nearbyOn ? prefs.radiusKm : null} height={260} /> : null}
        {feedBusy && listingFeed ? (
          <div className="market-feed-status-row" data-market-feed-status="true">
            <p className="muted market-feed-status" role="status" aria-live="polite">
              {listingFeedLoadingCopy(listingFeed)}
            </p>
            {listingFeed.phase === 'retrying' ? (
              <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
        {visible.length === 0 && feedBusy ? (
          <ListingSkeletons />
        ) : visible.length === 0 ? (
          query ? (
            <div className="panel empty-market stack">
              <p>No listings match that search. Try another word, or list something of your own.</p>
              <Link className="primary tap" to="/sell">
                Sell something
              </Link>
            </div>
          ) : nearbyOn || kindScope !== 'all' || fulfillment !== 'all' ? (
            <div className="panel empty-market stack">
              <p>No listings match these filters. Widen the search, or show everything that is for sale.</p>
              <div className="role-switch">
                {nearbyOn && prefs.radiusKm != null ? (
                  <button
                    type="button"
                    className="primary tap"
                    onClick={() => setRadiusKm(nextBrowseRadiusKm(prefs.radiusKm, unit))}
                  >
                    Expand radius
                  </button>
                ) : null}
                <button type="button" className="ghost tap" onClick={showAllListings}>
                  Show all listings
                </button>
              </div>
            </div>
          ) : (
            <div className="panel empty-market stack" data-market-empty="true">
              <p>No listings yet</p>
              <Link className="primary tap" to="/sell">
                Sell something
              </Link>
            </div>
          )
        ) : (
          <div className="listing-grid">
            {visible.map((item) => {
              const distance = listingDistanceLabel(item, origin, unit)
              return (
                <Link key={item.id} to={listingSharePath(item)} className="listing-card">
                  <div className="listing-card-photo">
                    <FadeImage src={listingCoverImage(item)} alt="" />
                    {listingImages(item).length > 1 ? (
                      <span className="photo-count-badge">{listingImages(item).length} photos</span>
                    ) : null}
                  </div>
                  <div className="listing-card-text">
                    <h2>{item.title}</h2>
                    <p className="price"><PriceAmount sats={item.priceSats} /></p>
                    <p className="muted">
                      {[item.location || 'Nearby', distance, item.scenarioBadge].filter(Boolean).join(' · ')}
                    </p>
                    {item.restock ? <p className="muted">More available</p> : null}
                  </div>
                </Link>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
