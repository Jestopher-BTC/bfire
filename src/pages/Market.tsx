import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { formatSats } from '../lib/format'
import { listingIdFromShareInput, listingSharePath } from '../lib/lightning'
import { listingHiddenByLiveUserTrade, listingVisibleOnMarket } from '../lib/markListingSold'
import { sampleListings } from '../sandbox/samples'

export function MarketPage() {
  const { listings, refreshListings, startTrade, trades, sandbox } = useAppState()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [shareLink, setShareLink] = useState('')
  const [linkError, setLinkError] = useState('')
  const [demoBusy, setDemoBusy] = useState(false)

  const visible = useMemo(() => {
    return listings.filter((item) => {
      const hay = `${item.title} ${item.summary} ${item.location}`.toLowerCase()
      if (query && !hay.includes(query.toLowerCase())) return false
      if (!sandbox && item.sample) return false
      if (!listingVisibleOnMarket(item)) return false
      return !listingHiddenByLiveUserTrade(item, trades)
    })
  }, [listings, query, sandbox, trades])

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

  async function startDemo() {
    const listing = sampleListings()[0]
    if (!listing) return
    setDemoBusy(true)
    try {
      const stored = await startTrade(listing, { demo: true, userRole: 'buyer' })
      navigate(`/trades/${stored.id}`)
    } finally {
      setDemoBusy(false)
    }
  }

  return (
    <section className="stack">
      <div className="hero-panel">
        <h1>Buy and sell physical stuff with Bitcoin—no middleman.</h1>
        <p>Both buyer and seller lock a refundable deposit so nobody gets scammed.</p>
        <div className="hero-actions">
          <Link className="primary tap" to="/sell">
            Sell an Item
          </Link>
          <a className="ghost tap" href="#listings">
            Browse Listings
          </a>
        </div>
      </div>

      <form className="panel share-box" onSubmit={openShareLink}>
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

      <article className="panel demo-card">
        <p className="kicker">New here?</p>
        <h2>Try the 60-Second Interactive Demo</h2>
        <p>
          Click through a pretend trade step by step. No real sats needed. After both deposits lock, try a partial refund
          or canceling together for a full refund.
        </p>
        <button type="button" className="primary tap" onClick={() => void startDemo()} disabled={demoBusy}>
          {demoBusy ? 'Starting demo…' : 'Start the demo'}
        </button>
      </article>

      <div id="listings" className="stack">
        <div className="section-head">
          <h2>Browse listings</h2>
          <button type="button" className="ghost tap" onClick={() => void refreshListings()}>
            Refresh
          </button>
        </div>
        <input
          className="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search items or cities"
        />
        {visible.length === 0 ? (
          query ? (
            <p>No listings match that search. Try another word, or sell something yourself.</p>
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
            {visible.map((item) => (
              <Link key={item.id} to={listingSharePath(item)} className="listing-card">
                <img src={item.image || '/listings/camera.svg'} alt="" />
                <div>
                  <p className="kicker">{item.location || 'Nearby'}</p>
                  <h2>{item.title}</h2>
                  <p>{item.summary}</p>
                  <p className="price">{formatSats(item.priceSats)}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
