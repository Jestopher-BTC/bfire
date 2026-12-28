import { useEffect, useMemo, useRef, useState } from 'react'
import { PhotoAttachActions } from './PhotoAttachActions'
import { AmountStepper } from './AmountStepper'
import { AmbossCheckoutModal } from './AmbossCheckoutModal'
import { formatSats } from '../lib/format'
import { formatUsdFromSats } from '../lib/btcPrice'
import { lightningInvoiceUri } from '../lib/lightning'
import { useBtcPrice } from '../state/BtcPrice'
import { isAmbossCheckoutUrl } from '../lib/ambossCheckout'
import { cropSnapPhoto, prepareSnapImages, prepareSnapPhoto } from '../lib/snapImage'
import {
  applyLiveDraftImages,
  buildSnapLiveRequest,
  getWebLnProvider,
  l402AuthorizationHeader,
  payInvoiceWithWebLn,
  postSnapLive,
  type L402Challenge,
  type SnapLiveRequest,
} from '../lib/snapToListClient'
import {
  SNAP_PHOTO_MAX,
  SNAP_RESEARCH_STAGES,
  applyPricing,
  canStartSnap,
  draftToSellFields,
  generateSnapDrafts,
  l402FeeSats,
  loadSnapEndpointUrl,
  normalizeZipPrefix,
  parseTags,
  selectedDrafts,
  sellerBondSats,
  toggleKeep,
  updateDraft,
  type SnapDraft,
  type SnapMode,
  type SnapPricing,
  type SnapScenarioId,
  type SnapSellFields,
  type SnapStep,
} from '../lib/snapToList'

function usdLabel(sats: number, usdPerBtc: number | null): string {
  const usd = formatUsdFromSats(sats, usdPerBtc)
  return usd ? `${formatSats(sats)} · ${usd}` : formatSats(sats)
}

function scanPriceLabel(sats: number, usdPerBtc: number | null, mode: SnapMode): string {
  const usd = formatUsdFromSats(sats, usdPerBtc)
  const noun = mode === 'multi' ? 'items' : 'item'
  return usd ? `Scan ${noun} · ${sats} sats (${usd})` : `Scan ${noun} · ${sats} sats`
}

export function SnapToListEntry({ onStart }: { onStart: () => void }) {
  return (
    <div className="snap-entry panel">
      <div className="snap-entry-head">
        <div>
          <p className="kicker">Photo to listing</p>
          <h2>Snap to List</h2>
        </div>
      </div>
      <p className="muted">Take or choose photos. We identify the item and suggest a price.</p>
      <button type="button" className="primary tap" onClick={onStart}>
        Take or choose photos
      </button>
    </div>
  )
}

export function SnapToListFlow({
  onCancel,
  onLoadDraft,
  onPublishSelected,
}: {
  onCancel: () => void
  onLoadDraft: (fields: SnapSellFields) => void
  onPublishSelected: (drafts: SnapDraft[]) => void
}) {
  const { usdPerBtc } = useBtcPrice()
  const [step, setStep] = useState<SnapStep>('input')
  const [mode, setMode] = useState<SnapMode>('single')
  const [pricing, setPricing] = useState<SnapPricing>('market')
  const [zipPrefix, setZipPrefix] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [scenario, setScenario] = useState<SnapScenarioId | null>(null)
  const [photoError, setPhotoError] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [endpoint] = useState(() => loadSnapEndpointUrl())
  const [researchIndex, setResearchIndex] = useState(0)
  const [drafts, setDrafts] = useState<SnapDraft[]>([])
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [challenge, setChallenge] = useState<L402Challenge | null>(null)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  const [checkoutNote, setCheckoutNote] = useState('')
  const [copiedInvoice, setCopiedInvoice] = useState(false)
  const [liveRate, setLiveRate] = useState<number | null>(null)
  const [showPayFallback, setShowPayFallback] = useState(false)
  const researchTimers = useRef<number[]>([])
  const liveRequest = useRef<SnapLiveRequest | null>(null)
  const sourcePhotos = useRef<string[]>([])
  const fee = challenge?.amountSats || l402FeeSats(mode)
  const invoice = challenge?.invoice || ''
  const ready = canStartSnap({ photos, scenario: null, zipPrefix })
  const kept = selectedDrafts(drafts)
  const displayRate = liveRate ?? usdPerBtc
  const weblnAvailable = Boolean(getWebLnProvider())
  const checkoutAvailable = Boolean(challenge?.checkoutUrl && isAmbossCheckoutUrl(challenge.checkoutUrl))

  useEffect(() => {
    return () => {
      for (const timer of researchTimers.current) window.clearTimeout(timer)
    }
  }, [])

  function finishExampleResearch(nextScenario: SnapScenarioId) {
    setDrafts(
      generateSnapDrafts({
        mode: nextScenario === 'clear-table' ? 'multi' : 'single',
        pricing,
        zipPrefix,
        photos: [],
        scenario: nextScenario,
      }),
    )
    setStep('drafts')
  }

  function startExampleResearch(nextScenario: SnapScenarioId) {
    for (const timer of researchTimers.current) window.clearTimeout(timer)
    researchTimers.current = []
    setScenario(nextScenario)
    setMode(nextScenario === 'clear-table' ? 'multi' : 'single')
    setPhotos([])
    setPhotoError('')
    setLiveError('')
    setResearchIndex(0)
    setStep('research')
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      finishExampleResearch(nextScenario)
      return
    }
    researchTimers.current = [
      window.setTimeout(() => setResearchIndex(1), 700),
      window.setTimeout(() => setResearchIndex(2), 1400),
      window.setTimeout(() => finishExampleResearch(nextScenario), 2200),
    ]
  }

  async function finishLiveResearch(nextDrafts: SnapDraft[], rate: number | null) {
    const withImages = await applyLiveDraftImages(nextDrafts, sourcePhotos.current, cropSnapPhoto)
    setLiveRate(rate)
    setDrafts(withImages)
    setResearchIndex(SNAP_RESEARCH_STAGES.length)
    setStep('drafts')
    setLiveBusy(false)
    setShowPayFallback(false)
  }

  function startLiveResearchChrome() {
    for (const timer of researchTimers.current) window.clearTimeout(timer)
    researchTimers.current = []
    setResearchIndex(0)
    setStep('research')
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!reduce) {
      researchTimers.current = [
        window.setTimeout(() => setResearchIndex(1), 700),
        window.setTimeout(() => setResearchIndex(2), 1400),
      ]
    } else {
      setResearchIndex(2)
    }
  }

  async function replayPaidRequest(preimage?: string) {
    const body = liveRequest.current
    const macaroon = challenge?.macaroon
    if (!body || !macaroon) {
      setLiveError('Checkout is missing. Start the scan again.')
      setLiveBusy(false)
      setShowPayFallback(true)
      setStep('input')
      return
    }
    setLiveBusy(true)
    setLiveError('')
    setCheckoutNote('')
    setCheckoutOpen(false)
    startLiveResearchChrome()
    const response = await postSnapLive({
      endpointUrl: endpoint,
      body,
      authorization: l402AuthorizationHeader(macaroon, preimage),
    })
    if (response.kind === 'result') {
      await finishLiveResearch(response.result.drafts, response.result.btcUsdRate)
      return
    }
    setLiveBusy(false)
    setShowPayFallback(true)
    setStep('input')
    if (response.kind === 'challenge') {
      setChallenge(response.challenge)
      setLiveError('Payment is not finished yet. Pay, then try again.')
      return
    }
    setLiveError(response.message)
  }

  async function requestLiveChallenge() {
    setLiveBusy(true)
    setLiveError('')
    setCheckoutNote('')
    setShowPayFallback(false)
    setScenario(null)
    try {
      const prepared = await prepareSnapImages(photos)
      sourcePhotos.current = prepared.map((image) => image.dataUrl)
      const body = buildSnapLiveRequest({
        mode,
        pricing,
        zipPrefix,
        images: prepared,
      })
      liveRequest.current = body
      const response = await postSnapLive({ endpointUrl: endpoint, body })
      if (response.kind === 'challenge') {
        setChallenge(response.challenge)
        const canCheckout = isAmbossCheckoutUrl(response.challenge.checkoutUrl)
        setCheckoutOpen(canCheckout)
        setShowPayFallback(!canCheckout)
        setStep('input')
        return
      }
      if (response.kind === 'result') {
        startLiveResearchChrome()
        await finishLiveResearch(response.result.drafts, response.result.btcUsdRate)
        return
      }
      setLiveError(response.message)
      setShowPayFallback(false)
      setStep('input')
    } catch (error) {
      setLiveError(error instanceof Error ? error.message : 'Could not start Snap to List.')
      setStep('input')
    } finally {
      setLiveBusy(false)
    }
  }

  const heading = useMemo(() => {
    if (step === 'research') return scenario ? 'Looking at the example' : 'Scanning your photos'
    if (step === 'drafts') return drafts.length > 1 ? 'Review your listings' : 'Review your listing'
    return 'Snap to List'
  }, [drafts.length, scenario, step])

  async function onFiles(fileList: FileList | null) {
    const files = [...(fileList ?? [])]
    if (!files.length) return
    const slots = SNAP_PHOTO_MAX - photos.length
    if (slots <= 0) {
      setPhotoError(`Snap to List takes up to ${SNAP_PHOTO_MAX} photos.`)
      return
    }
    setPhotoBusy(true)
    setPhotoError('')
    try {
      const next = [...photos]
      for (const file of files.slice(0, slots)) {
        const prepared = await prepareSnapPhoto(file)
        next.push(prepared.dataUrl)
      }
      setPhotos(next)
      setScenario(null)
      if (files.length > slots) setPhotoError(`Only ${SNAP_PHOTO_MAX} photos fit. Extra files were skipped.`)
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : 'Could not read that photo.')
    } finally {
      setPhotoBusy(false)
    }
  }

  async function copyInvoice() {
    try {
      await navigator.clipboard.writeText(invoice)
      setCopiedInvoice(true)
      window.setTimeout(() => setCopiedInvoice(false), 2200)
    } catch {
      setCopiedInvoice(false)
    }
  }

  async function payWithWebLn() {
    if (!challenge) return
    setLiveBusy(true)
    setLiveError('')
    try {
      const preimage = await payInvoiceWithWebLn(challenge.invoice)
      await replayPaidRequest(preimage)
    } catch (error) {
      setLiveBusy(false)
      setLiveError(error instanceof Error ? error.message : 'The browser wallet payment did not finish.')
    }
  }

  const compsAreExample = drafts.some((draft) => draft.comps.some((comp) => comp.preview))
  const payFallbackVisible = Boolean(challenge && (showPayFallback || !checkoutAvailable))

  return (
    <section className="stack snap-flow" data-snap-step={step}>
      <div className="snap-flow-head">
        <div>
          <p className="kicker">Snap to List</p>
          <h1>{heading}</h1>
        </div>
      </div>

      {step === 'input' ? (
        <div className="stack">
          <PhotoAttachActions
            disabled={photoBusy || liveBusy}
            onFiles={onFiles}
            groupLabel="Take or choose photos"
            cameraInputLabel="Take a Snap to List photo"
            libraryInputLabel="Choose Snap to List photos"
            cameraButtonLabel="Take photo"
            libraryButtonLabel="Photo library"
          />
          {photos.length ? (
            <div className="snap-photo-row">
              {photos.map((src, index) => (
                <figure key={`${src.slice(0, 24)}-${index}`} className="snap-photo-thumb">
                  <img src={src} alt={`Snap photo ${index + 1}`} />
                  <button
                    type="button"
                    className="ghost tap"
                    onClick={() => setPhotos(photos.filter((_, photoIndex) => photoIndex !== index))}
                  >
                    Remove
                  </button>
                </figure>
              ))}
            </div>
          ) : (
            <p className="muted">Add 1–{SNAP_PHOTO_MAX} photos of what you are selling.</p>
          )}
          {photoError ? <p className="muted">{photoError}</p> : null}

          <div className="snap-pills" role="group" aria-label="How many items">
            <button
              type="button"
              className={mode === 'single' ? 'chip on tap' : 'chip tap'}
              aria-pressed={mode === 'single'}
              onClick={() => setMode('single')}
            >
              1 item
            </button>
            <button
              type="button"
              className={mode === 'multi' ? 'chip on tap' : 'chip tap'}
              aria-pressed={mode === 'multi'}
              onClick={() => setMode('multi')}
            >
              Multiple items
            </button>
          </div>

          <div className="snap-pills" role="group" aria-label="Pricing">
            <button
              type="button"
              className={pricing === 'quick' ? 'chip on tap' : 'chip tap'}
              aria-pressed={pricing === 'quick'}
              onClick={() => setPricing('quick')}
            >
              Quick sale
            </button>
            <button
              type="button"
              className={pricing === 'market' ? 'chip on tap' : 'chip tap'}
              aria-pressed={pricing === 'market'}
              onClick={() => setPricing('market')}
            >
              Market price
            </button>
          </div>

          <details className="plain-details snap-zip">
            <summary>Add a ZIP for shipping (optional)</summary>
            <label>
              First 3 digits of your ZIP
              <input
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={3}
                value={zipPrefix}
                onChange={(event) => setZipPrefix(normalizeZipPrefix(event.target.value))}
                placeholder="941"
              />
            </label>
          </details>

          {liveBusy && !challenge ? <p className="muted">Getting checkout ready…</p> : null}
          {liveError ? <p className="muted">{liveError}</p> : null}

          {payFallbackVisible ? (
            <div className="panel snap-invoice stack">
              <p className="snap-invoice-amount">{usdLabel(fee, displayRate)}</p>
              <p className="muted">Pay with Lightning to scan {mode === 'multi' ? 'these items' : 'this item'}.</p>
              {invoice ? <p className="mono snap-bolt11">{invoice}</p> : null}
              <div className="role-switch">
                <button type="button" className="ghost tap" onClick={() => void copyInvoice()}>
                  {copiedInvoice ? 'Copied ✓' : 'Copy Lightning invoice'}
                </button>
                {invoice ? (
                  <a className="ghost tap" href={lightningInvoiceUri(invoice)}>
                    Open in Lightning wallet
                  </a>
                ) : null}
                {weblnAvailable ? (
                  <button type="button" className="ghost tap" disabled={liveBusy || !challenge} onClick={() => void payWithWebLn()}>
                    Pay with WebLN
                  </button>
                ) : null}
              </div>
              {checkoutAvailable ? (
                <button type="button" className="primary tap" disabled={liveBusy} onClick={() => setCheckoutOpen(true)}>
                  Open checkout
                </button>
              ) : null}
              <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void replayPaidRequest()}>
                I paid — continue
              </button>
              {checkoutNote ? (
                <div className="stack">
                  <p className="muted">{checkoutNote}</p>
                  <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void requestLiveChallenge()}>
                    Try checkout again
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {checkoutNote && !payFallbackVisible ? (
            <div className="stack">
              <p className="muted">{checkoutNote}</p>
              <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void requestLiveChallenge()}>
                Try checkout again
              </button>
            </div>
          ) : null}

          <div className="hero-actions">
            <button type="button" className="ghost tap" onClick={onCancel}>
              Back to manual listing
            </button>
            <button
              type="button"
              className="primary tap"
              disabled={!ready || liveBusy || photoBusy}
              onClick={() => void requestLiveChallenge()}
            >
              {liveBusy ? 'One moment…' : scanPriceLabel(l402FeeSats(mode), displayRate, mode)}
            </button>
          </div>

          <button
            type="button"
            className="snap-example-link tap"
            onClick={() => startExampleResearch(mode === 'multi' ? 'clear-table' : 'single-item')}
          >
            See an example
          </button>
        </div>
      ) : null}

      {step === 'research' ? (
        <div className="panel snap-research" role="status" aria-live="polite">
          <ol className="snap-research-stages">
            {SNAP_RESEARCH_STAGES.map((label, index) => (
              <li key={label} className={index < researchIndex ? 'done' : index === researchIndex ? 'current' : undefined}>
                {label}
              </li>
            ))}
          </ol>
          {liveError ? <p className="muted">{liveError}</p> : null}
        </div>
      ) : null}

      {step === 'drafts' ? (
        <div className="stack">
          <div className="snap-pills" role="group" aria-label="Pricing">
            <button
              type="button"
              className={pricing === 'quick' ? 'chip on tap' : 'chip tap'}
              aria-pressed={pricing === 'quick'}
              onClick={() => {
                setPricing('quick')
                setDrafts((current) => applyPricing(current, 'quick'))
              }}
            >
              Quick sale
            </button>
            <button
              type="button"
              className={pricing === 'market' ? 'chip on tap' : 'chip tap'}
              aria-pressed={pricing === 'market'}
              onClick={() => {
                setPricing('market')
                setDrafts((current) => applyPricing(current, 'market'))
              }}
            >
              Market price
            </button>
          </div>

          {drafts.map((draft) => (
            <article key={draft.id} className={draft.keep ? 'panel snap-draft' : 'panel snap-draft snap-draft-skip'}>
              <div className="snap-draft-top">
                <img src={draft.images[0] ?? draft.placeholder} alt="" className="snap-draft-thumb" />
                {drafts.length > 1 ? (
                  <button
                    type="button"
                    className={draft.keep ? 'chip on tap snap-keep' : 'chip tap snap-keep'}
                    aria-pressed={draft.keep}
                    onClick={() => setDrafts((current) => toggleKeep(current, draft.id))}
                  >
                    {draft.keep ? 'Keep' : 'Skip'}
                  </button>
                ) : null}
              </div>
              <label>
                Title
                <textarea
                  rows={2}
                  value={draft.title}
                  onChange={(event) => setDrafts((current) => updateDraft(current, draft.id, { title: event.target.value }))}
                />
              </label>

              <label>
                Condition
                <input
                  value={draft.condition}
                  onChange={(event) => setDrafts((current) => updateDraft(current, draft.id, { condition: event.target.value }))}
                />
              </label>
              <label>
                Description
                <textarea
                  rows={3}
                  value={draft.description}
                  onChange={(event) => setDrafts((current) => updateDraft(current, draft.id, { description: event.target.value }))}
                />
              </label>
              <label>
                Tags
                <input
                  value={draft.tags.join(', ')}
                  onChange={(event) => setDrafts((current) => updateDraft(current, draft.id, { tags: parseTags(event.target.value) }))}
                />
              </label>

              <AmountStepper
                label="Price"
                hint={usdLabel(draft.priceSats, displayRate)}
                sats={draft.priceSats}
                min={1000}
                onChange={(priceSats) => setDrafts((current) => updateDraft(current, draft.id, { priceSats }))}
              />

              <div className="snap-comps">
                <p className="kicker">{compsAreExample ? 'Recent sales · example' : 'Recent sales'}</p>
                <ul>
                  {draft.comps.map((comp) => (
                    <li key={`${comp.title}-${comp.url ?? ''}`}>
                      {!comp.preview && comp.url ? (
                        <a href={comp.url} target="_blank" rel="noreferrer">
                          {comp.title}
                        </a>
                      ) : (
                        <span>{comp.title}</span>
                      )}
                      <span className="muted">
                        {comp.condition} · {usdLabel(comp.soldSats, displayRate)}
                        {comp.preview ? ' · example' : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="snap-ship">
                <p>
                  <strong>{draft.weightLbs} lbs</strong> · {draft.boxPreset}
                </p>
                {draft.fulfillment === 'shipping' ? (
                  <p className="muted">Est. shipping {usdLabel(draft.shippingSats, displayRate)}</p>
                ) : (
                  <p className="muted">Too bulky or heavy for a normal parcel.</p>
                )}
                <div className="disclosure-chips">
                  <span className="disclosure-chip">{draft.fulfillment === 'meetup' ? 'Local Pickup' : 'Shippable'}</span>
                  {draft.hazmat ? <span className="disclosure-chip snap-hazmat">{draft.hazmatNote}</span> : null}
                </div>
              </div>

              <div className="disclosure-chips">
                <span className="disclosure-chip">Expires in {Math.round(draft.expirationHours / 24)} days</span>
                <span className="disclosure-chip">
                  Refundable seller bond {usdLabel(sellerBondSats(draft.priceSats, draft.bondRatio), displayRate)}
                </span>
              </div>
            </article>
          ))}

          {drafts.length === 1 && drafts[0] ? (
            <button type="button" className="primary tap" onClick={() => onLoadDraft(draftToSellFields(drafts[0]!))}>
              Review & publish
            </button>
          ) : (
            <button
              type="button"
              className="primary tap"
              disabled={!kept.length}
              onClick={() => onPublishSelected(kept)}
            >
              Publish selected ({kept.length})
            </button>
          )}

          <button type="button" className="ghost tap" onClick={onCancel}>
            Back to manual listing
          </button>
        </div>
      ) : null}

      {checkoutOpen && challenge?.checkoutUrl ? (
        <AmbossCheckoutModal
          checkoutUrl={challenge.checkoutUrl}
          onClose={() => {
            setCheckoutOpen(false)
            setShowPayFallback(true)
          }}
          onStatus={(status) => {
            if (status === 'paid') {
              void replayPaidRequest()
              return
            }
            setCheckoutOpen(false)
            setShowPayFallback(true)
            setCheckoutNote(
              status === 'expired'
                ? 'This checkout expired. Try again to get a new one.'
                : 'This checkout did not finish. Try again.',
            )
          }}
        />
      ) : null}
    </section>
  )
}
