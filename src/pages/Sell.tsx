import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { publishListingEvent } from '../lib/publishListing'
import { MeetupMap } from '../components/MeetupMap'
import { ForfeitBeneficiary } from '../components/ForfeitBeneficiary'
import { assertListingFitsRelays, listingFromEvent } from '../protocol/listing'
import { unsignedListingForPublish } from '../lib/v03ListingPublish'
import { v03TradesEnabled } from '../lib/v03Trades'
import {
  COIN_LIFETIME_UNAVAILABLE,
  readWalletCoinLifetimeSec,
} from '../ark/bondEscrow1/coinLifetime'
import type { FulfillmentKind, Listing, ShippingRegion } from '../types'
import { ARKADE_NETWORK, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC, MAX_LISTING_PHOTOS, addressPrefixFor } from '../protocol/constants'
import { assertLiveForfeitDestination, isArkadeAddressForNetwork } from '../ark/liveEscrow'
import {
  allowedBondRatios,
  bondUnlockExplanation,
  clampBondRatio,
} from '../protocol/reputation'
import { useSellerReputation } from '../hooks/useSellerReputation'
import { activeRelays } from '../nostr/relayList'
import { encodeGeohash } from '../lib/geohash'
import { meetupRadiusOptions } from '../lib/distanceUnits'
import { useDistanceUnit } from '../hooks/useDistanceUnit'
import { searchPlaces, type PlaceHit } from '../lib/placeSearch'
import { LocationSearchInput } from '../components/LocationSearchInput'
import { loadLocationPrefs } from '../lib/userLocation'
import { listingSharePath } from '../lib/lightning'
import { PriceField } from '../components/PriceField'
import { PriceAmount } from '../components/PriceAmount'
import { ListingPhotoComposer, PhotoLinkField } from '../components/ListingPhotoComposer'
import { SellerSetupCard } from '../components/SellerSetupCard'
import { SaveAccountCard } from '../components/SaveAccountCard'
import { bondAmounts } from '../protocol/payoff'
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
import { useCopyFeedback } from '../hooks/useCopyFeedback'
import { InlineConfirm } from '../components/InlineConfirm'
import { SnapToListEntry, SnapToListFlow } from '../components/SnapToListFlow'
import { dataUrlToBlob } from '../lib/snapImage'
import { uploadBlobToBlossom } from '../nostr/blossom'
import { draftToSellFields, type SnapDraft, type SnapSellFields } from '../lib/snapToList'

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
  const { session, addLocalListing, customRelays, signInEphemeral, sandbox, setSandbox, arkWallet } = useAppState()
  const { copied, copy } = useCopyFeedback()
  const restored = initialDraft(session?.lud16 ?? '', Boolean(session?.pubkey))
  const [step, setStep] = useState(1)
  const [title, setTitle] = useState(restored.title)
  const [description, setDescription] = useState(restored.description)
  const [priceSats, setPriceSats] = useState(restored.priceSats)
  const [location, setLocation] = useState(restored.location)
  const [images, setImages] = useState(restored.images)
  const image = images[0] ?? DEFAULT_LISTING_IMAGE
  const [fulfillment, setFulfillment] = useState<FulfillmentKind>(restored.fulfillment)
  const [shippingRegion, setShippingRegion] = useState<ShippingRegion>(restored.shippingRegion)
  const [customRegion, setCustomRegion] = useState(restored.customRegion)
  const [radiusKm, setRadiusKm] = useState(restored.radiusKm)
  const [lat, setLat] = useState(restored.lat)
  const [lon, setLon] = useState(restored.lon)
  const [placeQuery, setPlaceQuery] = useState(restored.location)
  // A restored draft may hold a typed town that was never matched to a real place.
  const [placePicked, setPlacePicked] = useState(() => Boolean(restored.location) && !loadSellDraft())
  const { unit: distanceUnit } = useDistanceUnit()
  const meets = fulfillment === 'meetup' || fulfillment === 'both'
  const ships = fulfillment === 'shipping' || fulfillment === 'both'
  const [forfeitMode, setForfeitMode] = useState<'verified' | 'custom'>(restored.forfeitMode)
  const [forfeitAddress, setForfeitAddress] = useState(restored.forfeitAddress)
  const [forfeitLabel, setForfeitLabel] = useState(restored.forfeitLabel)
  const [liveForfeitArk, setLiveForfeitArk] = useState('')
  const [attachReputation, setAttachReputation] = useState(restored.attachReputation)
  const [restock, setRestock] = useState(restored.restock)
  const [bondRatio, setBondRatio] = useState(restored.bondRatio)
  const { reputation } = useSellerReputation(session?.pubkey, customRelays, Boolean(session?.pubkey && attachReputation))
  const allowedBonds = attachReputation ? allowedBondRatios(reputation.tier) : [1]
  const selectedBond = attachReputation ? clampBondRatio(bondRatio, reputation.tier) : 1
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const [live, setLive] = useState(true)
  const [share, setShare] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedListing, setSavedListing] = useState<Listing | null>(null)
  const [setupDismissed, setSetupDismissed] = useState(false)
  const [snapOpen, setSnapOpen] = useState(false)
  const [snapLoaded, setSnapLoaded] = useState(false)
  const [snapQueue, setSnapQueue] = useState<SnapDraft[]>([])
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
    lud16: session?.lud16 ?? '',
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
    restock,
  }
  const draftPresent = isSellDraftPresent(draft)

  useEffect(() => {
    if (step === 3) return
    saveSellDraft(draft)
  }, [step, title, priceSats, description, location, image, images, fulfillment, shippingRegion, customRegion, radiusKm, lat, lon, forfeitMode, forfeitAddress, forfeitLabel, attachReputation, selectedBond, restock])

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

  function toggleHandover(kind: 'meetup' | 'shipping') {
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
    setFulfillment(EMPTY_SELL_DRAFT.fulfillment)
    setShippingRegion(EMPTY_SELL_DRAFT.shippingRegion)
    setCustomRegion('')
    setRadiusKm(EMPTY_SELL_DRAFT.radiusKm)
    setLat(EMPTY_SELL_DRAFT.lat)
    setLon(EMPTY_SELL_DRAFT.lon)
    setPlaceQuery(EMPTY_SELL_DRAFT.location)
    setPlacePicked(false)
    setForfeitMode('verified')
    setForfeitAddress(DEFAULT_FORFEIT)
    setForfeitLabel(defaultBeneficiary.label)
    setAttachReputation(Boolean(session?.pubkey))
    setBondRatio(1)
    setRestock(false)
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
      const active = await ensureSession()
      const details = description.trim() || title.trim()
      const summary = details.slice(0, 90)
      let chosenForfeit = (forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress).trim()
      {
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
          fail(error instanceof Error ? error.message : 'Choose a valid address for the deposits.')
          return
        }
      }
      if (!chosenForfeit) {
        fail('Choose where the deposits go if a sale times out.')
        return
      }
      const hostedImages: string[] = []
      for (const item of images.length ? images : [DEFAULT_LISTING_IMAGE]) {
        if (item.startsWith('data:image/')) {
          setStatus('Uploading listing photo…')
          const uploaded = await uploadBlobToBlossom({
            blob: dataUrlToBlob(item),
            session: active,
            onStatus: setStatus,
          })
          hostedImages.push(uploaded.url)
        } else {
          hostedImages.push(item)
        }
      }
      if (hostedImages.length) setImages(hostedImages)
      const listingDraft = {
        title: title.trim(),
        summary,
        description: details,
        priceSats,
        geohash,
        location: fulfillment === 'digital' ? 'Remote' : location.trim(),
        bondRatio: selectedBond,
        reputationAttached: attachReputation,
        timeoutSec: DEFAULT_TIMEOUT_SEC,
        forfeit: chosenForfeit,
        forfeitLabel: forfeitLabelFor(chosenForfeit, forfeitLabel),
        expirationHours: 168,
        image: hostedImages[0] ?? DEFAULT_LISTING_IMAGE,
        images: hostedImages.length ? hostedImages : [DEFAULT_LISTING_IMAGE],
        category: 'goods',
        tradePubkey: active.tradePubkey,
        fulfillment,
        shippingRegion: fulfillment === 'shipping' || fulfillment === 'both' ? shippingRegion : undefined,
        customRegion: shippingRegion === 'custom' ? customRegion.trim() : undefined,
        radiusKm: fulfillment === 'meetup' || fulfillment === 'both' ? radiusKm : undefined,
        restock,
      }

      let coinLifetimeSec: number | undefined
      if (v03TradesEnabled()) {
        const lifetime = await readWalletCoinLifetimeSec(arkWallet?.wallet)
        if (lifetime == null) {
          fail(COIN_LIFETIME_UNAVAILABLE)
          return
        }
        coinLifetimeSec = lifetime
      }
      const unsigned = unsignedListingForPublish(listingDraft, active.pubkey, {
        relays: activeRelays(customRelays),
        arkSecretHex: active.arkSecretHex,
        coinLifetimeSec,
      })
      assertSafeLiveTerms({ ...listingDraft, event: { ...unsigned, id: '', pubkey: '', sig: '' } })
      const signed = await signEventWithSession(active, unsigned, setStatus)
      const listing = listingFromEvent(signed, false)
      if (!listing) {
        fail('Something did not work. Check the name and the price, then try again.')
        return
      }
      assertListingFitsRelays(signed)
      // The listing is real, so the seller must be out of Practice to receive offers on it.
      if (sandbox) setSandbox(false)
      addLocalListing(listing)
      setSavedListing(listing)
      const published = await publishListingEvent(listing, activeRelays(customRelays))
      const link = `${window.location.origin}${listingSharePath(listing)}`
      setShare(link)
      setLive(published.live)
      setStatus('')
      if (published.live) clearSellDraft()
      setSnapLoaded(false)
      setStep(3)
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Something did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    if (!savedListing) return
    setBusy(true)
    try {
      const again = await publishListingEvent(savedListing, activeRelays(customRelays))
      setLive(again.live)
      if (again.live) clearSellDraft()
    } finally {
      setBusy(false)
    }
  }

  function fail(message: string) {
    setFailed(true)
    setStatus(message)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFailed(false)
    setStatus('')
    if (!title.trim()) return fail('Say what you are selling.')
    if (priceSats < 1000) return fail('Enter a price of at least $1.')
    if (forfeitMode === 'custom' && !forfeitAddress.trim()) return fail('Enter the address, or pick one from the list.')
    if (fulfillment !== 'digital' && !placePicked) {
      const typed = placeQuery.trim()
      if (!typed) return fail('Enter your town or ZIP code.')
      setBusy(true)
      const hit = (await searchPlaces(typed, { limit: 1, coarsen: true, detail: 'city' }).catch(() => []))[0]
      setBusy(false)
      if (!hit) return fail('We could not find that town. Check the spelling, or try your ZIP code.')
      // The pin on the map comes from this match, so let the person see it before the item goes up.
      applyPlace(hit)
      setStatus(`We found ${hit.label}. If that is right, tap the button again.`)
      return
    }
    await publish()
  }

  const previewListing = {
    forfeit: forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress,
    forfeitAddress: forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress,
    forfeitLabel: forfeitLabelFor(forfeitMode === 'verified' ? forfeitAddress || DEFAULT_FORFEIT : forfeitAddress, forfeitLabel),
  }

  const deposit = priceSats >= 1000 ? bondAmounts(priceSats, selectedBond).sellerBond : 0

  if (snapOpen) {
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

  if (step === 3 && savedListing) {
    return (
      <section className="stack narrow">
        <h1>{live ? 'Your item is for sale' : 'Not listed yet'}</h1>
        <div className="panel stack">
          {live ? (
            <>
              <p>
                <strong>{savedListing.title}</strong> · <PriceAmount sats={savedListing.priceSats} />
                {fulfillment === 'digital' ? '' : ` · ${savedListing.location}`}
              </p>
              <p>Send the link to friends, or post it anywhere. Offers show up under Trades.</p>
              <button type="button" className="primary tap" onClick={() => void copy(share)}>
                {copied ? 'Copied ✓' : 'Copy the link'}
              </button>
              <Link
                className="ghost tap"
                to={share.replace(window.location.origin, '')}
                state={setupDismissed ? undefined : { sellerSetup: true }}
              >
                See your item
              </Link>
              {snapQueue.length ? (
                <button type="button" className="primary tap" onClick={loadNextSnapDraft}>
                  List the next selected item ({snapQueue.length} left)
                </button>
              ) : null}
            </>
          ) : (
            <>
              <p>We could not reach the market. Check your internet connection, then try again. Your item is saved.</p>
              <button type="button" className="primary tap" disabled={busy} onClick={() => void retry()}>
                {busy ? 'Trying…' : 'Try again'}
              </button>
            </>
          )}
        </div>
        {live ? <SaveAccountCard /> : null}
        {live && !setupDismissed ? <SellerSetupCard onDismiss={() => setSetupDismissed(true)} /> : null}
      </section>
    )
  }

  return (
    <section className="stack narrow">
      <h1>Sell something</h1>
      <SnapToListEntry onStart={() => setSnapOpen(true)} />
      {snapLoaded ? (
        <p className="muted">Loaded from Snap to List. Tweak anything, then put it up for sale.</p>
      ) : (
        <p className="muted">Or list it yourself.</p>
      )}
      <form className="form" onSubmit={(event) => void submit(event)} noValidate>
        <ListingPhotoComposer images={images} onChange={setImages} session={session} ensureSession={ensureSession} />
        <label>
          What is it?
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Floor lamp" />
        </label>
        <PriceField sats={priceSats} onChange={setPriceSats} />
        <label>
          Anything a buyer should know?
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder="Works well. Small scratch on the base."
          />
        </label>
        {fulfillment === 'digital' ? null : (
          <>
            <LocationSearchInput
              label="Your town or ZIP code"
              value={placeQuery}
              onChange={updatePlaceQuery}
              onPick={applyPlace}
              placeholder="Tampa, or 33602"
              coarsen
              detail="city"
            />
            <p className="muted">Buyers see the town, never your address.</p>
            <fieldset className="plain-set">
              <legend>How does the buyer get it?</legend>
              <div className="bond-picker">
                <button type="button" className={meets ? 'pick on' : 'pick'} aria-pressed={meets} onClick={() => toggleHandover('meetup')}>
                  We meet up
                </button>
                <button type="button" className={ships ? 'pick on' : 'pick'} aria-pressed={ships} onClick={() => toggleHandover('shipping')}>
                  I send it
                </button>
              </div>
            </fieldset>
          </>
        )}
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
        <section className="panel stack sell-next" data-sell-next="true">
          <h2>What happens next</h2>
          <ol>
            <li>A buyer makes an offer. You say yes or no.</li>
            <li>
              You both put down a deposit in Bitcoin.{' '}
              {deposit ? (
                <>
                  Yours is <PriceAmount sats={deposit} />.{' '}
                </>
              ) : null}
              You can pay it in dollars with Cash App or Strike. You get it back when the sale is done.
            </li>
            <li>You hand over the item. The money goes to your BFire wallet, in Bitcoin.</li>
          </ol>
          <p className="muted">Finish each sale within 14 days. After that, both people lose their deposits.</p>
        </section>
        <label className="check">
          <input type="checkbox" checked={restock} onChange={(event) => setRestock(event.target.checked)} />
          I have more of this item; don't remove this listing
        </label>
        {status ? <InlineConfirm message={status} tone={failed ? 'error' : busy ? 'working' : 'ok'} /> : null}
        <button className="primary tap" type="submit" disabled={busy}>
          {busy ? 'One moment…' : 'Put it up for sale'}
        </button>
        <details className="plain-details" data-disclosure="sell-advanced" open={forfeitMode === 'custom'}>
          <summary>More options</summary>
          <div className="stack">
            <label className="check">
              <input
                type="checkbox"
                checked={fulfillment === 'digital'}
                onChange={(event) => setFulfillment(event.target.checked ? 'digital' : 'meetup')}
              />
              This is a digital item
            </label>
            {images.length < MAX_LISTING_PHOTOS ? <PhotoLinkField images={images} onChange={setImages} /> : null}
            {meets ? (
              <>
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
                  How far you will go to meet
                  <select value={radiusKm} onChange={(e) => setRadiusKm(Number(e.target.value))}>
                    {meetupRadiusOptions(distanceUnit).map((option) => (
                      <option key={option.km} value={option.km}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
            <fieldset className="choice-set">
              <legend>If a sale times out, both deposits go to</legend>
              {verified.map((item) => {
                const pinned = pinnedArkForBeneficiary(item)
                const unavailable = !pinned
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
                    {unavailable ? ' · awaiting Arkade address' : ' · Verified'}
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
            {forfeitMode === 'verified' && !pinnedArkForBeneficiary(verified.find((item) => item.address === forfeitAddress) ?? defaultBeneficiary) ? (
              <p className="muted">{AWAITING_ARK_FORFEIT_WARNING}</p>
            ) : null}
            {forfeitMode === 'custom' ? (
              <details className="panel advanced-box" open>
                <summary>Advanced: custom unverified forfeit</summary>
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
              </details>
            ) : null}
            {forfeitMode === 'custom' && liveForfeitArk && !isArkadeAddressForNetwork(liveForfeitArk) ? (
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
            {draftPresent ? (
              <button className="ghost tap" type="button" onClick={resetDraft}>
                Clear this form
              </button>
            ) : null}
          </div>
        </details>
      </form>
    </section>
  )
}
