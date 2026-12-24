import { useMemo, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppState, publishListingEvent } from '../state/AppState'
import { buildListingEvent, listingFromEvent } from '../protocol/listing'
import { DEFAULT_BOND_RATIO, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC } from '../protocol/constants'
import { encodeGeohash } from '../lib/geohash'

const CITIES: Record<string, { lat: number; lon: number }> = {
  'San Francisco': { lat: 37.77, lon: -122.42 },
  Brooklyn: { lat: 40.68, lon: -73.94 },
  Austin: { lat: 30.27, lon: -97.74 },
  Lisbon: { lat: 38.72, lon: -9.14 },
  Berlin: { lat: 52.52, lon: 13.4 },
  Tokyo: { lat: 35.68, lon: 139.69 },
}

export function SellPage() {
  const { session, addLocalListing, signInEphemeral } = useAppState()
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [description, setDescription] = useState('')
  const [priceSats, setPriceSats] = useState(50000)
  const [location, setLocation] = useState('San Francisco')
  const [bondRatio, setBondRatio] = useState(DEFAULT_BOND_RATIO)
  const [timeoutSec, setTimeoutSec] = useState(DEFAULT_TIMEOUT_SEC)
  const [forfeit, setForfeit] = useState(DEFAULT_FORFEIT)
  const [expirationHours, setExpirationHours] = useState(168)
  const [category, setCategory] = useState('goods')
  const [status, setStatus] = useState('')
  const geohash = useMemo(() => {
    const city = CITIES[location] ?? CITIES['San Francisco']
    return encodeGeohash(city.lat, city.lon, 5)
  }, [location])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    let active = session
    if (!active) {
      active = await signInEphemeral()
    }
    if (!active) {
      setStatus('Sign in first.')
      return
    }

    const draft = {
      title,
      summary,
      description,
      priceSats,
      geohash,
      location,
      bondRatio,
      timeoutSec,
      forfeit,
      expirationHours,
      image: '/listings/camera.svg',
      category,
    }

    let signed
    if (active.secretHex) {
      signed = buildListingEvent(draft, active.secretHex)
    } else if (window.nostr) {
      const unsigned = buildListingEvent(draft, '11'.repeat(32))
      signed = (await window.nostr.signEvent({
        kind: unsigned.kind,
        created_at: unsigned.created_at,
        tags: unsigned.tags,
        content: unsigned.content,
      })) as typeof unsigned
    } else {
      setStatus('This signer cannot publish from the browser yet. Use a one-tap ephemeral key.')
      return
    }

    const listing = listingFromEvent(signed, false)
    if (!listing) {
      setStatus('Could not build a valid NIP-99 event.')
      return
    }
    addLocalListing(listing)
    const note = await publishListingEvent(listing)
    setStatus(note)
    navigate(`/item/${listing.naddr}`)
  }

  return (
    <section className="stack narrow">
      <p className="eyebrow">NIP-99 composer</p>
      <h1>List a physical item</h1>
      <p className="muted">
        The event is kind 30402 with coarse geohash, sats price, bond ratio, timeout T, forfeit address, NIP-70 lock, and NIP-40 expiration.
      </p>
      <form className="form" onSubmit={(e) => void onSubmit(e)}>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label>
          Summary
          <input value={summary} onChange={(e) => setSummary(e.target.value)} required />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} required />
        </label>
        <label>
          Price in sats
          <input type="number" min={1000} value={priceSats} onChange={(e) => setPriceSats(Number(e.target.value))} />
        </label>
        <label>
          City
          <select value={location} onChange={(e) => setLocation(e.target.value)}>
            {Object.keys(CITIES).map((city) => (
              <option key={city}>{city}</option>
            ))}
          </select>
        </label>
        <p className="muted">Coarse geohash {geohash}</p>
        <label>
          Bond ratio
          <input type="number" min={0.5} max={2} step={0.1} value={bondRatio} onChange={(e) => setBondRatio(Number(e.target.value))} />
        </label>
        <label>
          Timeout T (seconds)
          <input type="number" min={600} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
        </label>
        <label>
          Donation / forfeit address
          <input value={forfeit} onChange={(e) => setForfeit(e.target.value)} />
        </label>
        <label>
          Listing expiration (hours)
          <input type="number" min={1} value={expirationHours} onChange={(e) => setExpirationHours(Number(e.target.value))} />
        </label>
        <label>
          Category
          <input value={category} onChange={(e) => setCategory(e.target.value)} />
        </label>
        <button className="primary" type="submit">
          Publish listing
        </button>
      </form>
      {status ? <p>{status}</p> : null}
    </section>
  )
}
