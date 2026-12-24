import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { formatDuration, formatSats } from '../lib/format'
import { nearbyPrefix } from '../lib/geohash'

export function MarketPage() {
  const { listings, relayNote, refreshListings } = useAppState()
  const [query, setQuery] = useState('')
  const [geo, setGeo] = useState('')
  const [category, setCategory] = useState('all')

  const categories = useMemo(() => ['all', ...new Set(listings.map((item) => item.category))], [listings])

  const visible = listings.filter((item) => {
    const hay = `${item.title} ${item.summary} ${item.location}`.toLowerCase()
    if (query && !hay.includes(query.toLowerCase())) return false
    if (category !== 'all' && item.category !== category) return false
    if (geo && !item.geohash.startsWith(nearbyPrefix(geo, Math.min(geo.length, 3)))) return false
    return item.status !== 'sold'
  })

  return (
    <section className="stack">
      <div className="hero-panel">
        <p className="eyebrow">Zero-server physical commerce</p>
        <h1>Buy nearby. Both sides post a bond. Honest trades settle free.</h1>
        <p>
          Listings live on Nostr. Escrow locks on Arkade. You only ever see Lightning invoices and a Lightning Address.
        </p>
        <div className="hero-actions">
          <Link className="primary" to="/sandbox">
            Run the sandbox trade
          </Link>
          <Link className="ghost" to="/sell">
            Post an item
          </Link>
        </div>
      </div>

      <div className="filters">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search items or cities" />
        <input value={geo} onChange={(e) => setGeo(e.target.value)} placeholder="Geohash prefix, e.g. 9q8" />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {categories.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <button type="button" className="ghost" onClick={() => void refreshListings()}>
          Refresh relays
        </button>
      </div>
      {visible.length === 0 ? (
        <p>No listings match these filters. Clear search, geohash, or category to see the market again.</p>
      ) : (
        <p className="muted">{relayNote}</p>
      )}

      <div className="listing-grid">
        {visible.map((item) => (
          <Link key={item.id} to={`/item/${item.naddr}`} className="listing-card">
            <img src={item.image || '/listings/camera.svg'} alt="" />
            <div>
              <p className="eyebrow">
                {item.location || item.geohash} · {item.sample ? 'Sample' : 'Live'}
              </p>
              <h2>{item.title}</h2>
              <p>{item.summary}</p>
              <dl>
                <div>
                  <dt>Price</dt>
                  <dd>{formatSats(item.priceSats)}</dd>
                </div>
                <div>
                  <dt>Bond</dt>
                  <dd>{item.bondRatio.toFixed(1)}x</dd>
                </div>
                <div>
                  <dt>Timeout</dt>
                  <dd>{formatDuration(item.timeoutSec)}</dd>
                </div>
              </dl>
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}
