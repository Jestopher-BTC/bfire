import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { PriceAmount } from '../components/PriceAmount'
import { listingIdFromShareInput, listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
import { MeetupMap } from '../components/MeetupMap'
import { MarketTabs } from '../components/MarketTabs'
import { LocationBar } from '../components/LocationBar'
import { listingMatchesFulfillment } from '../lib/listingLocation'
import {
  listingDistanceLabel,
  listingMatchesScope,
  originFromLocation,
  sortMarketListings,
  type MarketScope,
  type MarketSort,
} from '../lib/listingProximity'
import { listingCoverImage, listingImages } from '../protocol/listing'
import { isBtcListing } from '../lib/btcOffers'
import { useUserLocation } from '../hooks/useUserLocation'
import { useDistanceUnit } from '../hooks/useDistanceUnit'
import { formatRadius, nextBrowseRadiusKm } from '../lib/distanceUnits'
import type { FulfillmentKind } from '../types'

export function MarketPage() {
  const { listings, refreshListings, trades, sandbox } = useAppState()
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
  const [sort, setSort] = useState<MarketSort>(location ? 'nearest' : 'newest')

  const origin = originFromLocation(location)
  const nearbyOn = Boolean(location && prefs.scope === 'nearby')

  const baseVisible = useMemo(() => {
    return listings.filter((item) => {
      const hay = `${item.title} ${item.summary} ${item.location} ${item.scenarioBadge ?? ''}`.toLowerCase()
      if (query && !hay.includes(query.toLowerCase())) return false
      if (!sandbox && item.sample) return false
      if (isBtcListing(item)) return false
      if (!listingVisibleOnMarket(item)) return false
      if (listingHiddenByLiveUserTrade(item, trades)) return false
      return true
    })
  }, [listings, query, sandbox, trades])

  const visible = useMemo(() => {
    const filtered = baseVisible.filter((item) => {
      if (!listingMatchesFulfillment(item, fulfillment)) return false
      if (nearbyOn && !listingMatchesScope(item, 'all', origin, prefs.radiusKm)) return false
      if (kindScope !== 'all' && !listingMatchesScope(item, kindScope, origin, prefs.radiusKm)) return false
      return true
    })
    return sortMarketListings(filtered, location ? sort : sort === 'nearest' ? 'newest' : sort, origin)
  }, [baseVisible, fulfillment, nearbyOn, origin, prefs.radiusKm, kindScope, sort, location])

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
    const id = listingIdFromShareInput(shareLink)
    if (!id) {
      setLinkError('Paste a BFire link first.')
      return
    }
    setLinkError('')
    navigate(`/item/${encodeURIComponent(id)}`)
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
            <div className="filter-pills" role="group" aria-label="Sort">
              {(
                [
                  ['nearest', 'Nearest'],
                  ['newest', 'Newest'],
                  ['price', 'Price'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={sort === id ? 'chip on tap' : 'chip tap'}
                  disabled={id === 'nearest' && !location}
                  onClick={() => setSort(id)}
                >
                  {label}
                </button>
              ))}
              <button type="button" className="chip tap" onClick={() => void refreshListings()}>
                Refresh
              </button>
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
          </div>
        ) : null}
        {view === 'map' ? <MeetupMap listings={visible} center={origin ?? undefined} radiusKm={nearbyOn ? prefs.radiusKm : null} height={260} /> : null}
        {visible.length === 0 ? (
          query ? (
            <p>No listings match that search. Try another word, or sell something yourself.</p>
          ) : nearbyOn || kindScope !== 'all' ? (
            <div className="panel empty-market stack">
              <p>No listings match this location filter.</p>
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
            <div className="panel empty-market stack">
              <p>No listings are active yet.</p>
              <Link className="primary tap" to="/sell">
                Post a listing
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
                    <img src={listingCoverImage(item)} alt="" />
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
