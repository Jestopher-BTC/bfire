import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { publishListingEvent } from '../lib/publishListing'
import { RebroadcastListing } from '../components/RebroadcastListing'
import { assertListingFitsRelays, listingFromEvent, unsignedListingEvent } from '../protocol/listing'
import type { Listing } from '../types'
import { DEFAULT_BOND_RATIO, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC } from '../protocol/constants'
import { activeRelays } from '../nostr/relayList'
import { encodeGeohash } from '../lib/geohash'
import { isLightningAddress, listingSharePath } from '../lib/lightning'
import { formatSats } from '../lib/format'
import { compressListingPhoto } from '../lib/photo'
import {
  DEFAULT_LISTING_IMAGE,
  EMPTY_SELL_DRAFT,
  clearSellDraft,
  isSellDraftPresent,
  loadSellDraft,
  saveSellDraft,
  type SellDraft,
} from '../lib/sellDraft'
import { signEventWithSession } from '../nostr/auth'

const CITIES: Record<string, { lat: number; lon: number }> = {
  'San Francisco': { lat: 37.77, lon: -122.42 },
  Brooklyn: { lat: 40.68, lon: -73.94 },
  Austin: { lat: 30.27, lon: -97.74 },
  Lisbon: { lat: 38.72, lon: -9.14 },
  Berlin: { lat: 52.52, lon: 13.4 },
  Tokyo: { lat: 35.68, lon: 139.69 },
}

function initialDraft(sessionLud16: string): SellDraft {
  const saved = loadSellDraft()
  if (saved) {
    return { ...saved, lud16: saved.lud16 || sessionLud16 }
  }
  return { ...EMPTY_SELL_DRAFT, lud16: sessionLud16 }
}

export function SellPage() {
  const { session, addLocalListing, saveLightningAddress, customRelays } = useAppState()
  const restored = initialDraft(session?.lud16 ?? '')
  const [step, setStep] = useState(restored.step)
  const [title, setTitle] = useState(restored.title)
  const [description, setDescription] = useState(restored.description)
  const [priceSats, setPriceSats] = useState(restored.priceSats)
  const [location, setLocation] = useState(restored.location)
  const [image, setImage] = useState(restored.image)
  const [lud16, setLud16] = useState(restored.lud16)
  const [status, setStatus] = useState('')
  const [share, setShare] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [savedListing, setSavedListing] = useState<Listing | null>(null)

  const draft: SellDraft = { step, title, priceSats, description, location, image, lud16 }
  const draftPresent = isSellDraftPresent(draft)

  useEffect(() => {
    if (step === 3) return
    saveSellDraft({ step, title, priceSats, description, location, image, lud16 })
  }, [step, title, priceSats, description, location, image, lud16])

  const geohash = useMemo(() => {
    const city = CITIES[location] ?? CITIES['San Francisco']
    return encodeGeohash(city.lat, city.lon, 5)
  }, [location])

  function resetDraft() {
    clearSellDraft()
    setStep(1)
    setTitle('')
    setDescription('')
    setPriceSats(EMPTY_SELL_DRAFT.priceSats)
    setLocation(EMPTY_SELL_DRAFT.location)
    setImage(DEFAULT_LISTING_IMAGE)
    setLud16(session?.lud16 ?? '')
    setStatus('')
    setSavedListing(null)
  }

  async function onPhoto(file: File | undefined) {
    if (!file) {
      setImage(DEFAULT_LISTING_IMAGE)
      return
    }
    setPhotoBusy(true)
    setStatus('')
    try {
      setImage(await compressListingPhoto(file))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not use that photo.')
    } finally {
      setPhotoBusy(false)
    }
  }

  async function publish() {
    setBusy(true)
    setStatus('')
    try {
      const active = await saveLightningAddress(lud16)
      const summary = description.trim().slice(0, 90) || title
      const listingDraft = {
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
        image,
        category: 'goods',
        tradePubkey: active.tradePubkey,
      }

      const unsigned = unsignedListingEvent(listingDraft)
      const signed = await signEventWithSession(active, unsigned, setStatus)
      const listing = listingFromEvent(signed, false)
      if (!listing) {
        setStatus('Could not publish that listing. Check the title and price, then try again.')
        return
      }
      assertListingFitsRelays(signed)
      addLocalListing(listing)
      setSavedListing(listing)
      const published = await publishListingEvent(listing, activeRelays(customRelays))
      const link = `${window.location.origin}${listingSharePath(listing)}`
      setShare(link)
      setStatus(published.message)
      if (published.live) clearSellDraft()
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
            <input type="file" accept="image/*" onChange={(e) => void onPhoto(e.target.files?.[0])} />
          </label>
          {photoBusy ? <p className="muted">Preparing photo…</p> : null}
          {image ? <img className="photo-preview" src={image} alt="" /> : null}
          <label>
            Location (optional)
            <select value={location} onChange={(e) => setLocation(e.target.value)}>
              {Object.keys(CITIES).map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <button className="primary tap" type="submit" disabled={photoBusy}>
            Continue
          </button>
          {draftPresent ? (
            <button className="ghost tap" type="button" onClick={resetDraft}>
              Clear draft
            </button>
          ) : null}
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
          <p>{status || 'Your item is listed. Copy the link and text it or post it anywhere.'}</p>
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

      {savedListing && step === 3 ? (
        <RebroadcastListing
          listing={savedListing}
          relays={activeRelays(customRelays)}
          onResult={(result) => {
            setStatus(result.message)
            if (result.live) clearSellDraft()
          }}
        />
      ) : null}

      {status && step !== 3 ? <p>{status}</p> : null}
    </section>
  )
}
