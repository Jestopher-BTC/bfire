import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { publishListingEvent } from '../lib/publishListing'
import { RebroadcastListing } from '../components/RebroadcastListing'
import { MeetupMap } from '../components/MeetupMap'
import { ForfeitBeneficiary } from '../components/ForfeitBeneficiary'
import { assertListingFitsRelays, listingFromEvent, unsignedListingEvent } from '../protocol/listing'
import type { FulfillmentKind, Listing, ShippingRegion } from '../types'
import { ARKADE_NETWORK, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC, addressPrefixFor } from '../protocol/constants'
import { assertLiveForfeitDestination, isArkadeAddressForNetwork } from '../ark/liveEscrow'
import {
  allowedBondRatios,
  bondUnlockExplanation,
  clampBondRatio,
} from '../protocol/reputation'
import { useSellerReputation } from '../hooks/useSellerReputation'
import { activeRelays } from '../nostr/relayList'
import { encodeGeohash } from '../lib/geohash'
import { formatRadius, meetupRadiusOptions } from '../lib/distanceUnits'
import { useDistanceUnit } from '../hooks/useDistanceUnit'
import type { PlaceHit } from '../lib/placeSearch'
import { LocationSearchInput } from '../components/LocationSearchInput'
import { loadLocationPrefs } from '../lib/userLocation'
import { useUserLocation } from '../hooks/useUserLocation'
import { isLightningAddress, listingSharePath } from '../lib/lightning'
import { AmountStepper } from '../components/AmountStepper'
import { formatSats } from '../lib/format'
import { usePriceUnit } from '../lib/priceUnit'
import { ListingPhotoComposer } from '../components/ListingPhotoComposer'
import {
  AWAITING_ARK_FORFEIT_WARNING,
  defaultVerifiedBeneficiary,
  forfeitLabelFor,
  isVerifiedForfeitAddress,
  pinnedArkForBeneficiary,
  resolveListingForfeit,
  verifiedBeneficiariesFor,
} from '../lib/forfeitRegistry'
import { SHIPPING_REGION_OPTIONS } from '../lib/listingLocation'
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
import { assertSafeLiveTerms } from '../ark/liveTerms'
import { useActionFeedback } from '../state/ActionFeedback'
import { useCopyFeedback } from '../hooks/useCopyFeedback'
import { InlineConfirm } from '../components/InlineConfirm'
import { SnapToListEntry, SnapToListFlow } from '../components/SnapToListFlow'
import {
  draftToSellFields,
  isPreviewMode,
  loadSnapEndpointUrl,
  loadSnapToListEnabled,
  type SnapDraft,
  type SnapSellFields,
} from '../lib/snapToList'

function initialDraft(sessionLud16: string, hasIdentity: boolean): SellDraft {
  const saved = loadSellDraft()
  if (saved) {
    return { ...saved, lud16: saved.lud16 || sessionLud16 }
  }
  const prefs = loadLocationPrefs()
  const home = prefs.locations.find((item) => item.id === prefs.activeId) ?? null
  return {
    ...EMPTY_SELL_DRAFT,
    lud16: sessionLud16,
    attachReputation: hasIdentity,
    location: home?.place ?? EMPTY_SELL_DRAFT.location,
    lat: home?.lat ?? EMPTY_SELL_DRAFT.lat,
    lon: home?.lon ?? EMPTY_SELL_DRAFT.lon,
  }
}

export function SellPage() {
  const { session, addLocalListing, saveLightningAddress, customRelays, signInEphemeral, sandbox } = useAppState()
  const { notify } = useActionFeedback()
  const { copied, copy } = useCopyFeedback()
  const restored = initialDraft(session?.lud16 ?? '', Boolean(session?.pubkey))
  const [step, setStep] = useState(restored.step)
  const [title, setTitle] = useState(restored.title)
  const [description, setDescription] = useState(restored.description)
  const [priceSats, setPriceSats] = useState(restored.priceSats)
  const [location, setLocation] = useState(restored.location)
  const [images, setImages] = useState(restored.images)
  const image = images[0] ?? DEFAULT_LISTING_IMAGE
  const [lud16, setLud16] = useState(restored.lud16)
  const [fulfillment, setFulfillment] = useState<FulfillmentKind>(restored.fulfillment)
  const [shippingRegion, setShippingRegion] = useState<ShippingRegion>(restored.shippingRegion)
  const [customRegion, setCustomRegion] = useState(restored.customRegion)
  const [radiusKm, setRadiusKm] = useState(restored.radiusKm)
  const [lat, setLat] = useState(restored.lat)
  const [lon, setLon] = useState(restored.lon)
  const [placeQuery, setPlaceQuery] = useState(restored.location)
  const [placePicked, setPlacePicked] = useState(true)
  const { prefs } = useUserLocation()
  const { unit: distanceUnit } = useDistanceUnit()
  const unit = usePriceUnit()
  const meets = fulfillment === 'meetup' || fulfillment === 'both'
  const ships = fulfillment === 'shipping' || fulfillment === 'both'
  const [forfeitMode, setForfeitMode] = useState<'verified' | 'custom'>(restored.forfeitMode)
  const [forfeitAddress, setForfeitAddress] = useState(restored.forfeitAddress)
  const [forfeitLabel, setForfeitLabel] = useState(restored.forfeitLabel)
  const [liveForfeitArk, setLiveForfeitArk] = useState('')
  const [attachReputation, setAttachReputation] = useState(restored.attachReputation)
  const [bondRatio, setBondRatio] = useState(restored.bondRatio)
  const { reputation } = useSellerReputation(session?.pubkey, customRelays, Boolean(session?.pubkey && attachReputation))
  const allowedBonds = attachReputation ? allowedBondRatios(reputation.tier) : [1]
  const selectedBond = attachReputation ? clampBondRatio(bondRatio, reputation.tier) : 1
  const [status, setStatus] = useState('')
  const [share, setShare] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedListing, setSavedListing] = useState<Listing | null>(null)
  const [snapOpen, setSnapOpen] = useState(false)
  const [snapLoaded, setSnapLoaded] = useState(false)
  const [snapQueue, setSnapQueue] = useState<SnapDraft[]>([])
  const snapEnabled = loadSnapToListEnabled()
  const snapPreview = isPreviewMode(loadSnapEndpointUrl())
  const verified = verifiedBeneficiariesFor()
  const defaultBeneficiary = defaultVerifiedBeneficiary()

  const draft: SellDraft = {
    step,
    title,
    priceSats,
    description,
    location,
    image,
    images,
    lud16,
    fulfillment,
    shippingRegion,
    customRegion,
    radiusKm,
    lat,
    lon,
    forfeitMode,
    forfeitAddress,
    forfeitLabel,
    attachReputation,
    bondRatio: selectedBond,
  }
  const draftPresent = isSellDraftPresent(draft)

  useEffect(() => {
    if (step === 3) return
    saveSellDraft(draft)
  }, [step, title, priceSats, description, location, image, images, lud16, fulfillment, shippingRegion, customRegion, radiusKm, lat, lon, forfeitMode, forfeitAddress, forfeitLabel, attachReputation, selectedBond])

  const geohash = useMemo(() => {
    if (fulfillment === 'digital') return ''
    const precision = fulfillment === 'meetup' || fulfillment === 'both' ? 4 : 5
    return encodeGeohash(lat, lon, precision)
  }, [fulfillment, lat, lon])

  function applyPlace(hit: PlaceHit) {
    setLocation(hit.label)
    setPlaceQuery(hit.label)
    setLat(hit.lat)
    setLon(hit.lon)
    setPlacePicked(true)
  }

  function updatePlaceQuery(query: string) {
    setPlaceQuery(query)
    setLocation(query)
    setPlacePicked(false)
  }

  function toggleHandover(kind: 'meetup' | 'shipping' | 'digital') {
    if (kind === 'digital') return setFulfillment('digital')
    const nextMeets = kind === 'meetup' ? !meets : meets
    const nextShips = kind === 'shipping' ? !ships : ships
    // Keep at least one way to hand over the item.
    if (nextMeets || nextShips) setFulfillment(nextMeets && nextShips ? 'both' : nextMeets ? 'meetup' : 'shipping')
  }

  function resetDraft() {
    clearSellDraft()
    setStep(1)
    setTitle('')
    setDescription('')
    setPriceSats(EMPTY_SELL_DRAFT.priceSats)
    setLocation(EMPTY_SELL_DRAFT.location)
    setImages([])
    setLud16(session?.lud16 ?? '')
    setFulfillment(EMPTY_SELL_DRAFT.fulfillment)
    setShippingRegion(EMPTY_SELL_DRAFT.shippingRegion)
    setCustomRegion('')
    setRadiusKm(EMPTY_SELL_DRAFT.radiusKm)
    setLat(EMPTY_SELL_DRAFT.lat)
    setLon(EMPTY_SELL_DRAFT.lon)
    setPlaceQuery(EMPTY_SELL_DRAFT.location)
    setPlacePicked(true)
    setForfeitMode('verified')
    setForfeitAddress(DEFAULT_FORFEIT)
    setForfeitLabel(defaultBeneficiary.label)
    setAttachReputation(Boolean(session?.pubkey))
    setBondRatio(1)
    setStatus('')
    setSavedListing(null)
    setSnapLoaded(false)
    setSnapQueue([])
  }

  function applySnapFields(fields: SnapSellFields) {
    setTitle(fields.title)
    setDescription(fields.description)
    setPriceSats(fields.priceSats)
    setImages(fields.images)
    setFulfillment(fields.fulfillment)
    setShippingRegion(fields.shippingRegion)
    setBondRatio(fields.bondRatio)
    setStep(1)
    setStatus('')
    setSnapOpen(false)
    setSnapLoaded(true)
  }

  function loadSnapDraft(fields: SnapSellFields) {
    setSnapQueue([])
    applySnapFields(fields)
  }

  function publishSnapSelected(drafts: SnapDraft[]) {
    const [first, ...rest] = drafts
    if (!first) return
    setSnapQueue(rest)
    applySnapFields(draftToSellFields(first))
  }

  function loadNextSnapDraft() {
    const [first, ...rest] = snapQueue
    if (!first) return
    setSnapQueue(rest)
    applySnapFields(draftToSellFields(first))
    setSavedListing(null)
    setShare('')
  }

  async function ensureSession() {
    if (session) return session
    return signInEphemeral()
  }

  async function publish() {
    setBusy(true)
    setStatus('')
    try {
      const active = await saveLightningAddress(lud16)
      const summary = description.trim().slice(0, 90) || title
      let chosenForfeit = (forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress).trim()
      if (!sandbox) {
        try {
          if (forfeitMode === 'custom') {
            chosenForfeit = assertLiveForfeitDestination({
              forfeit: liveForfeitArk.trim(),
              forfeitAddress: liveForfeitArk.trim(),
            })
          } else {
            chosenForfeit = resolveListingForfeit({ sandbox: false, chosen: chosenForfeit }).forfeit
          }
        } catch (error) {
          setStatus(error instanceof Error ? error.message : 'Live listings need a valid Arkade forfeit address.')
          return
        }
      }
      if (!chosenForfeit) {
        setStatus('Choose a verified beneficiary or enter a custom forfeit address.')
        return
      }
      const listingDraft = {
        title: title.trim(),
        summary,
        description: description.trim(),
        priceSats,
        geohash,
        location: fulfillment === 'digital' ? 'Remote' : location,
        bondRatio: selectedBond,
        reputationAttached: attachReputation,
        timeoutSec: DEFAULT_TIMEOUT_SEC,
        forfeit: chosenForfeit,
        forfeitLabel: forfeitLabelFor(chosenForfeit, forfeitLabel),
        expirationHours: 168,
        image,
        images: images.length ? images : [DEFAULT_LISTING_IMAGE],
        category: 'goods',
        tradePubkey: active.tradePubkey,
        fulfillment,
        shippingRegion: fulfillment === 'shipping' || fulfillment === 'both' ? shippingRegion : undefined,
        customRegion: shippingRegion === 'custom' ? customRegion.trim() : undefined,
        radiusKm: fulfillment === 'meetup' || fulfillment === 'both' ? radiusKm : undefined,
      }

      const unsigned = unsignedListingEvent(listingDraft, active.pubkey)
      if (!sandbox) assertSafeLiveTerms({ ...listingDraft, event: { ...unsigned, id: '', pubkey: '', sig: '' } })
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
      notify(published.live ? 'Published ✓' : published.message)
      if (published.live) clearSellDraft()
      setSnapLoaded(false)
      setStep(3)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not publish.'
      setStatus(message)
      notify(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function goNext(event: FormEvent) {
    event.preventDefault()
    if (step === 1) {
      if (!title.trim() || !description.trim() || priceSats < 1000) {
        setStatus('Add a title, a short description, and a price of at least 1,000 sats.')
        return
      }
      if (fulfillment !== 'digital') {
        const typed = placeQuery.trim() || location.trim()
        if (!typed) {
          setStatus('Enter a city, area, or meetup place.')
          return
        }
        setLocation(typed)
        setPlaceQuery(typed)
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
      if (forfeitMode === 'custom' && !forfeitAddress.trim()) {
        setStatus('Enter a custom forfeit address, or pick a verified beneficiary.')
        return
      }
      void publish()
    }
  }

  const previewListing = {
    forfeit: forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress,
    forfeitAddress: forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress,
    forfeitLabel: forfeitLabelFor(forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress, forfeitLabel),
  }

  if (snapEnabled && snapOpen) {
    return (
      <section className="stack narrow">
        <SnapToListFlow
          onCancel={() => setSnapOpen(false)}
          onLoadDraft={loadSnapDraft}
          onPublishSelected={publishSnapSelected}
        />
      </section>
    )
  }

  return (
    <section className="stack narrow">
      <h1>{step === 3 ? 'Share your listing' : step === 2 ? 'Where do you get paid?' : 'Sell something'}</h1>
      <div className="trade-progress">
        <ol aria-hidden="true">
          {[1, 2, 3].map((item) => (
            <li key={item} className={item <= step ? 'on' : undefined} />
          ))}
        </ol>
        <p className="muted">
          Step {Math.min(step, 3)} of 3: {['Item', 'Payout', 'Share'][Math.min(step, 3) - 1]}
        </p>
      </div>

      {step === 1 ? (
        <>
        {snapEnabled ? (
          <>
            <SnapToListEntry preview={snapPreview} onStart={() => setSnapOpen(true)} />
            {snapLoaded ? (
              <p className="muted">Loaded from Snap to List preview. Tweak anything, then continue.</p>
            ) : (
              <p className="muted">Or list it yourself.</p>
            )}
          </>
        ) : null}
        <form className="form" onSubmit={goNext}>
          <ListingPhotoComposer
            images={images}
            onChange={setImages}
            session={session}
            ensureSession={ensureSession}
          />
          <label>
            What is it?
            <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Brand and model" />
          </label>
          <AmountStepper label="Price" hint={unit === 'usd' ? formatSats(priceSats) : 'What the buyer pays you'} sats={priceSats} min={1000} onChange={setPriceSats} />
          <label>
            Condition and details
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              required
              placeholder="Wear, what is included, anything a buyer should know"
            />
          </label>
          <fieldset className="plain-set">
            <legend>How the buyer gets it</legend>
            <div className="bond-picker">
              {(
                [
                  ['meetup', 'Meetup or pickup', meets],
                  ['shipping', 'Delivery', ships],
                  ['digital', 'Digital', fulfillment === 'digital'],
                ] as const
              ).map(([id, label, on]) => (
                <button key={id} type="button" className={on ? 'pick on' : 'pick'} aria-pressed={on} onClick={() => toggleHandover(id)}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          {fulfillment === 'shipping' || fulfillment === 'both' ? (
            <label>
              Shipping region
              <select value={shippingRegion} onChange={(e) => setShippingRegion(e.target.value as ShippingRegion)}>
                {SHIPPING_REGION_OPTIONS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {shippingRegion === 'custom' && (fulfillment === 'shipping' || fulfillment === 'both') ? (
            <label>
              Custom region
              <input value={customRegion} onChange={(e) => setCustomRegion(e.target.value)} placeholder="West Coast, Nordics…" />
            </label>
          ) : null}
          {fulfillment !== 'digital' ? (
            <>
            <div className="stack">
              <LocationSearchInput
                label="City or area"
                value={placeQuery}
                onChange={updatePlaceQuery}
                onPick={applyPlace}
                placeholder="City, neighborhood, or ZIP"
                coarsen
                detail="city"
              />
              {prefs.locations.length ? (
                <div className="filter-pills" role="group" aria-label="Saved locations">
                  {prefs.locations.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={placePicked && (location === item.label || location === item.place) ? 'chip on tap' : 'chip tap'}
                      onClick={() =>
                        applyPlace({
                          label: item.place,
                          lat: item.lat,
                          lon: item.lon,
                          source: 'local',
                        })
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
              {meets ? (
                <details className="plain-details">
                  <summary>Buyers see this area within {formatRadius(radiusKm, distanceUnit)}, never your address. Change</summary>
                  <div className="stack">
              <MeetupMap
                center={{ lat, lon }}
                radiusKm={radiusKm}
                pin={{ lat, lng: lon }}
                onPick={(nextLat, nextLng) => {
                  setLat(nextLat)
                  setLon(nextLng)
                }}
                height={200}
              />
              <label>
                Meetup radius
                <select value={radiusKm} onChange={(e) => setRadiusKm(Number(e.target.value))}>
                  {meetupRadiusOptions(distanceUnit).map((option) => (
                    <option key={option.km} value={option.km}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
                  </div>
                </details>
              ) : null}
            </>
          ) : null}
          <button className="primary tap" type="submit">
            Continue
          </button>
          {draftPresent ? (
            <button className="ghost tap" type="button" onClick={resetDraft}>
              Clear draft
            </button>
          ) : null}
        </form>
        </>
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
          <div className="disclosure-chips">
            <span className="disclosure-chip">
              Default forfeit: {forfeitMode === 'custom' ? forfeitAddress || 'custom' : (verified.find((item) => item.address === forfeitAddress)?.lightningAddress ?? defaultBeneficiary.lightningAddress)}
            </span>
            <span className="disclosure-chip">
              {attachReputation ? `${Math.round(selectedBond * 100)}% bond · reputation on` : '100% bond · anonymous'}
            </span>
          </div>
          <details className="panel advanced-box" data-disclosure="sell-advanced" open={forfeitMode === 'custom'}>
            <summary>Deposit, reputation and forfeit options</summary>
            <fieldset className="choice-set">
              <legend>If the trade times out, locked sats go to</legend>
              {verified.map((item) => {
                const pinned = pinnedArkForBeneficiary(item)
                const unavailable = !sandbox && !pinned
                return (
                  <label key={item.id} className="check">
                    <input
                      type="radio"
                      name="forfeit"
                      disabled={unavailable}
                      checked={forfeitMode === 'verified' && forfeitAddress === item.address}
                      onChange={() => {
                        setForfeitMode('verified')
                        setForfeitAddress(item.address)
                        setForfeitLabel(item.label)
                      }}
                    />
                    {item.label} · {item.lightningAddress}
                    {unavailable ? ' · awaiting Arkade address' : sandbox ? '' : ' · Verified'}
                  </label>
                )
              })}
              <label className="check">
                <input
                  type="radio"
                  name="forfeit"
                  checked={forfeitMode === 'custom'}
                  onChange={() => {
                    setForfeitMode('custom')
                    if (isVerifiedForfeitAddress(forfeitAddress)) setForfeitAddress('')
                    setForfeitLabel('Custom forfeit address')
                  }}
                />
                Custom / unverified forfeit address
              </label>
            </fieldset>
            {forfeitMode === 'verified' && !sandbox && !pinnedArkForBeneficiary(verified.find((item) => item.address === forfeitAddress) ?? defaultBeneficiary) ? (
              <p className="muted">{AWAITING_ARK_FORFEIT_WARNING}</p>
            ) : null}
            {forfeitMode === 'custom' ? (
              <details className="panel advanced-box" open>
                <summary>Advanced: custom unverified forfeit</summary>
                {sandbox ? (
                  <label>
                    Custom forfeit Lightning Address
                    <input
                      value={forfeitAddress}
                      onChange={(e) => setForfeitAddress(e.target.value)}
                      placeholder="name@wallet.com"
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                  </label>
                ) : (
                  <label>
                    Custom {addressPrefixFor(ARKADE_NETWORK)} forfeit address (unverified)
                    <input
                      value={liveForfeitArk}
                      onChange={(e) => {
                        setLiveForfeitArk(e.target.value)
                        setForfeitAddress(e.target.value)
                      }}
                      placeholder={`${addressPrefixFor()}…`}
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                  </label>
                )}
              </details>
            ) : null}
            {!sandbox && forfeitMode === 'custom' && liveForfeitArk && !isArkadeAddressForNetwork(liveForfeitArk) ? (
              <p className="muted">Live funded escrow needs a valid {addressPrefixFor()} forfeit address.</p>
            ) : null}
            <ForfeitBeneficiary listing={previewListing} />
            <fieldset className="choice-set reputation-opt-in">
              <legend>Nostr reputation</legend>
              <label className="check">
                <input
                  type="checkbox"
                  checked={attachReputation}
                  onChange={(event) => {
                    const next = event.target.checked
                    setAttachReputation(next)
                    if (!next) setBondRatio(1)
                  }}
                />
                Attach my Nostr reputation to this listing
              </label>
              <p className="muted">
                {attachReputation
                  ? 'Buyers will see your verified trade history and reviews.'
                  : 'Trade anonymously at the 100% standard bond. Your receipts stay unpublished on this listing.'}
              </p>
              {attachReputation ? (
                <>
                  <p className="muted">{reputation.tier.badge}</p>
                  <p className="muted">{bondUnlockExplanation(reputation.tier, reputation.uniqueCounterparties)}</p>
                  <div className="bond-tier-picks" role="group" aria-label="Bond tier">
                    {[1, 0.5, 0.25].map((ratio) => {
                      const unlocked = allowedBonds.includes(ratio)
                      return (
                        <button
                          key={ratio}
                          type="button"
                          className={selectedBond === ratio ? 'chip on tap' : 'chip tap'}
                          disabled={!unlocked}
                          onClick={() => setBondRatio(ratio)}
                        >
                          {Math.round(ratio * 100)}% bond
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : (
                <p className="muted">Anonymous listings use a 100% bond.</p>
              )}
            </fieldset>
          </details>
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
              void copy(share)
            }}
          >
            {copied ? 'Copied ✓' : 'Copy Link to Share'}
          </button>
          <Link className="ghost tap" to={share.replace(window.location.origin, '')}>
            View listing
          </Link>
          {snapEnabled && snapQueue.length ? (
            <button type="button" className="primary tap" onClick={loadNextSnapDraft}>
              List the next selected item ({snapQueue.length} left)
            </button>
          ) : null}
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

      {status && step !== 3 ? <InlineConfirm message={status} tone={busy ? 'working' : 'ok'} /> : null}
    </section>
  )
}
