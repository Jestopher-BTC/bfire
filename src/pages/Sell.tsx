import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAppState, publishListingEvent } from '../state/AppState'
import { buildListingEvent, listingFromEvent } from '../protocol/listing'
import { DEFAULT_BOND_RATIO, DEFAULT_FORFEIT, DEFAULT_RELAYS, DEFAULT_TIMEOUT_SEC } from '../protocol/constants'
import { encodeGeohash } from '../lib/geohash'
import { isLightningAddress, listingSharePath } from '../lib/lightning'
import { formatSats } from '../lib/format'

const CITIES: Record<string, { lat: number; lon: number }> = {
  'San Francisco': { lat: 37.77, lon: -122.42 },
  Brooklyn: { lat: 40.68, lon: -73.94 },
  Austin: { lat: 30.27, lon: -97.74 },
  Lisbon: { lat: 38.72, lon: -9.14 },
  Berlin: { lat: 52.52, lon: 13.4 },
  Tokyo: { lat: 35.68, lon: 139.69 },
}

export function SellPage() {
  const { session, addLocalListing, saveLightningAddress, customRelays } = useAppState()
  const [step, setStep] = useState(1)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priceSats, setPriceSats] = useState(50000)
  const [location, setLocation] = useState('San Francisco')
  const [image, setImage] = useState('/listings/camera.svg')
  const [lud16, setLud16] = useState(session?.lud16 ?? '')
  const [status, setStatus] = useState('')
  const [share, setShare] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const geohash = useMemo(() => {
    const city = CITIES[location] ?? CITIES['San Francisco']
    return encodeGeohash(city.lat, city.lon, 5)
  }, [location])

  function onPhoto(file: File | undefined) {
    if (!file) {
      setImage('/listings/camera.svg')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setImage(reader.result)
    }
    reader.readAsDataURL(file)
  }

  async function publish() {
    setBusy(true)
    setStatus('')
    try {
      const active = await saveLightningAddress(lud16)
      const summary = description.trim().slice(0, 90) || title
      const draft = {
        title: title.trim(),
        summary,
        description: description.trim(),
        priceSats,
        geohash,
        location,
        bondRatio: DEFAULT_BOND_RATIO,
        timeoutSec: DEFAULT_TIMEOUT_SEC,
        forfeit: DEFAULT_FORFEIT,
        expirationHours: 168,
        image: image.startsWith('data:') && image.length > 180_000 ? '/listings/camera.svg' : image,
        category: 'goods',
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
        setStatus('Could not publish from this browser. Open Advanced settings if you use an external signer.')
        return
      }

      const listing = listingFromEvent(signed, false)
      if (!listing) {
        setStatus('Could not publish that listing. Check the title and price, then try again.')
        return
      }
      addLocalListing(listing)
      const note = await publishListingEvent(listing, customRelays.length ? customRelays : DEFAULT_RELAYS)
      const link = `${window.location.origin}${listingSharePath(listing)}`
      setShare(link)
      setStatus(note)
      setStep(3)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not publish.')
    } finally {
      setBusy(false)
    }
  }

  function goNext(event: FormEvent) {
    event.preventDefault()
    if (step === 1) {
      if (!title.trim() || !description.trim() || priceSats < 1000) {
        setStatus('Add a title, a short description, and a price of at least 1,000 sats.')
        return
      }
      setStatus('')
      setLud16(session?.lud16 || lud16)
      setStep(2)
      return
    }
    if (step === 2) {
      if (!isLightningAddress(lud16)) {
        setStatus('Enter a Lightning Address like you@strike.me')
        return
      }
      void publish()
    }
  }

  return (
    <section className="stack narrow">
      <p className="kicker">Step {Math.min(step, 3)} of 3</p>
      <h1>{step === 3 ? 'Share your listing' : 'Sell an item'}</h1>
      <ol className="stepper" aria-label="Sell steps">
        <li className={step >= 1 ? 'on' : ''}>Item</li>
        <li className={step >= 2 ? 'on' : ''}>Payout</li>
        <li className={step >= 3 ? 'on' : ''}>Share</li>
      </ol>

      {step === 1 ? (
        <form className="form" onSubmit={goNext}>
          <label>
            Item title
            <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="What are you selling?" />
          </label>
          <label>
            Price in sats
            <input
              type="number"
              min={1000}
              value={priceSats}
              onChange={(e) => setPriceSats(Number(e.target.value))}
            />
          </label>
          <p className="muted">{formatSats(priceSats)}</p>
          <label>
            Short description
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={5}
              required
              placeholder="Condition, what’s included, pickup or shipping."
            />
          </label>
          <label>
            Photo (optional)
            <input type="file" accept="image/*" onChange={(e) => onPhoto(e.target.files?.[0])} />
          </label>
          {image ? <img className="photo-preview" src={image} alt="" /> : null}
          <label>
            Location (optional)
            <select value={location} onChange={(e) => setLocation(e.target.value)}>
              {Object.keys(CITIES).map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <button className="primary tap" type="submit">
            Continue
          </button>
        </form>
      ) : null}

      {step === 2 ? (
        <form className="form" onSubmit={goNext}>
          <label>
            Your Lightning Address
            <input
              value={lud16}
              onChange={(e) => setLud16(e.target.value)}
              placeholder="you@strike.me"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
          <p className="muted">
            This is where you get paid, like you@strike.me. Strike, Primal, Wallet of Satoshi, Phoenix, and Zeus all
            give you one.
          </p>
          <div className="hero-actions">
            <button type="button" className="ghost tap" onClick={() => setStep(1)}>
              Back
            </button>
            <button className="primary tap" type="submit" disabled={busy}>
              {busy ? 'Publishing…' : 'Publish listing'}
            </button>
          </div>
        </form>
      ) : null}

      {step === 3 ? (
        <div className="panel stack">
          <p>Your item is listed. Copy the link and text it or post it anywhere.</p>
          <button
            type="button"
            className="primary tap"
            onClick={() => {
              void navigator.clipboard.writeText(share)
              setCopied(true)
            }}
          >
            {copied ? 'Link copied' : 'Copy Link to Share'}
          </button>
          <Link className="ghost tap" to={share.replace(window.location.origin, '')}>
            View listing
          </Link>
        </div>
      ) : null}

      {status && step !== 3 ? <p>{status}</p> : null}
    </section>
  )
}
