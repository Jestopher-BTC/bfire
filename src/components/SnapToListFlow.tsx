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
  shouldUseLiveSnap,
  type L402Challenge,
  type SnapLiveRequest,
} from '../lib/snapToListClient'
import {
  SNAP_DEFAULT_L402_ENDPOINT,
  SNAP_PHOTO_MAX,
  SNAP_RESEARCH_STAGES,
  SNAP_SCENARIOS,
  applyPricing,
  canStartSnap,
  draftToSellFields,
  generateSnapDrafts,
  isPlausibleEndpointUrl,
  isPreviewMode,
  l402FeeSats,
  loadSnapEndpointUrl,
  mockBolt11,
  normalizeZipPrefix,
  parseTags,
  resetSnapEndpointUrl,
  saveSnapEndpointUrl,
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

export function SnapToListEntry({
  preview,
  onStart,
}: {
  preview: boolean
  onStart: () => void
}) {
  return (
    <div className="snap-entry panel">
      <div className="snap-entry-head">
        <div>
          <p className="kicker">Photo to listing</p>
          <h2>Snap to List</h2>
        </div>
        {preview ? <span className="snap-preview-badge">Preview</span> : <span className="snap-preview-badge snap-preview-badge-set">Live endpoint</span>}
      </div>
      <p className="muted">
        {preview
          ? 'Snap or pick photos, pay a simulated L402 invoice, then edit the draft listings. Manual listing stays below.'
          : 'Snap or pick photos, pay the L402 invoice, then edit the draft listings. Manual listing stays below.'}
      </p>
      <button type="button" className="primary tap" onClick={onStart}>
        Start Snap to List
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
  const [endpoint, setEndpoint] = useState(() => loadSnapEndpointUrl())
  const [endpointDraft, setEndpointDraft] = useState(() => loadSnapEndpointUrl())
  const [endpointNote, setEndpointNote] = useState('')
  const [paid, setPaid] = useState(false)
  const [researchIndex, setResearchIndex] = useState(0)
  const [drafts, setDrafts] = useState<SnapDraft[]>([])
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [challenge, setChallenge] = useState<L402Challenge | null>(null)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  const [checkoutNote, setCheckoutNote] = useState('')
  const [copiedInvoice, setCopiedInvoice] = useState(false)
  const [liveRate, setLiveRate] = useState<number | null>(null)
  const researchTimers = useRef<number[]>([])
  const liveRequest = useRef<SnapLiveRequest | null>(null)
  const sourcePhotos = useRef<string[]>([])
  const preview = isPreviewMode(endpoint)
  const live = shouldUseLiveSnap(endpoint, photos.length, scenario)
  const headerPreview = preview || (step !== 'input' && !live)
  const fee = challenge?.amountSats || l402FeeSats(mode)
  const invoice = challenge?.invoice || mockBolt11(fee)
  const ready = canStartSnap({ photos, scenario, zipPrefix })
  const kept = selectedDrafts(drafts)
  const displayRate = liveRate ?? usdPerBtc
  const weblnAvailable = Boolean(getWebLnProvider())

  useEffect(() => {
    return () => {
      for (const timer of researchTimers.current) window.clearTimeout(timer)
    }
  }, [])

  function finishPreviewResearch() {
    setDrafts(generateSnapDrafts({ mode, pricing, zipPrefix, photos, scenario }))
    setStep('drafts')
  }

  function startPreviewResearch() {
    for (const timer of researchTimers.current) window.clearTimeout(timer)
    researchTimers.current = []
    setPaid(true)
    setResearchIndex(0)
    setStep('research')
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      finishPreviewResearch()
      return
    }
    researchTimers.current = [
      window.setTimeout(() => setResearchIndex(1), 700),
      window.setTimeout(() => setResearchIndex(2), 1400),
      window.setTimeout(() => finishPreviewResearch(), 2200),
    ]
  }

  async function finishLiveResearch(nextDrafts: SnapDraft[], rate: number | null) {
    const withImages = await applyLiveDraftImages(nextDrafts, sourcePhotos.current, cropSnapPhoto)
    setLiveRate(rate)
    setDrafts(withImages)
    setResearchIndex(SNAP_RESEARCH_STAGES.length)
    setStep('drafts')
    setLiveBusy(false)
  }

  function startLiveResearchChrome() {
    for (const timer of researchTimers.current) window.clearTimeout(timer)
    researchTimers.current = []
    setPaid(true)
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
      setLiveError('The payment challenge is missing. Request a fresh invoice.')
      setLiveBusy(false)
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
    setStep('payment')
    if (response.kind === 'challenge') {
      setChallenge(response.challenge)
      setLiveError('Payment is not settled yet. Pay the invoice, then try again.')
      return
    }
    setLiveError(response.message)
  }

  async function requestLiveChallenge() {
    setLiveBusy(true)
    setLiveError('')
    setCheckoutNote('')
    setPaid(false)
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
        setCheckoutOpen(isAmbossCheckoutUrl(response.challenge.checkoutUrl))
        setStep('payment')
        return
      }
      if (response.kind === 'result') {
        startLiveResearchChrome()
        await finishLiveResearch(response.result.drafts, response.result.btcUsdRate)
        return
      }
      setLiveError(response.message)
      setStep('payment')
    } catch (error) {
      setLiveError(error instanceof Error ? error.message : 'Could not start live Snap to List.')
      setStep('payment')
    } finally {
      setLiveBusy(false)
    }
  }

  async function continueFromInput() {
    if (live) {
      setStep('payment')
      await requestLiveChallenge()
      return
    }
    setStep('payment')
  }

  const heading = useMemo(() => {
    if (step === 'payment') return 'Pay the Snap-to-List invoice'
    if (step === 'research') return 'Researching your photos'
    if (step === 'drafts') return 'Draft deck'
    return 'Snap to List'
  }, [step])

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

  function pickScenario(id: SnapScenarioId) {
    const match = SNAP_SCENARIOS.find((item) => item.id === id)
    if (!match) return
    setScenario(id)
    setMode(match.mode)
    setPhotos([])
    setPhotoError('')
  }

  function saveEndpoint() {
    if (!isPlausibleEndpointUrl(endpointDraft)) {
      setEndpointNote('Enter an http(s) URL, or leave it blank for preview mode.')
      return
    }
    const saved = saveSnapEndpointUrl(endpointDraft)
    setEndpoint(saved)
    setEndpointDraft(saved)
    setEndpointNote(
      saved
        ? 'Endpoint saved. Upload photos to run live research, or pick a demo scenario for preview.'
        : 'Preview mode. No live L402 endpoint is set.',
    )
  }

  function resetEndpoint() {
    const saved = resetSnapEndpointUrl()
    setEndpoint(saved)
    setEndpointDraft(saved)
    setEndpointNote('Reset to the default live endpoint. Upload photos to run live research.')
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
      setLiveError(error instanceof Error ? error.message : 'WebLN payment did not finish.')
    }
  }

  const compsArePreview = drafts.some((draft) => draft.comps.some((comp) => comp.preview))

  return (
    <section className="stack snap-flow" data-snap-step={step}>
      <div className="snap-flow-head">
        <div>
          <p className="kicker">Snap to List</p>
          <h1>{heading}</h1>
        </div>
        {headerPreview ? <span className="snap-preview-badge">Preview</span> : <span className="snap-preview-badge snap-preview-badge-set">Live</span>}
      </div>

      {step === 'input' ? (
        <div className="stack">
          <p className="muted">Pick a demo scenario or photos, then set mode, pricing, and an optional ZIP prefix.</p>
          <div className="snap-scenarios" role="group" aria-label="Instant demo scenarios">
            {SNAP_SCENARIOS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={scenario === item.id ? 'snap-scenario on tap' : 'snap-scenario tap'}
                aria-pressed={scenario === item.id}
                onClick={() => pickScenario(item.id)}
              >
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </button>
            ))}
          </div>
          <PhotoAttachActions
            disabled={photoBusy}
            onFiles={onFiles}
            groupLabel={`Or add 1–${SNAP_PHOTO_MAX} photos`}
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
            <p className="muted">Pick a demo scenario to try this on a phone without taking photos first.</p>
          )}
          {photoError ? <p className="muted">{photoError}</p> : null}

          <fieldset className="plain-set">
            <legend>Mode</legend>
            <div className="bond-picker">
              <button type="button" className={mode === 'single' ? 'pick on' : 'pick'} aria-pressed={mode === 'single'} onClick={() => { setMode('single'); if (scenario === 'clear-table') setScenario(null) }}>
                Single item
              </button>
              <button type="button" className={mode === 'multi' ? 'pick on' : 'pick'} aria-pressed={mode === 'multi'} onClick={() => { setMode('multi'); if (scenario === 'single-item') setScenario(null) }}>
                Multi-item
              </button>
            </div>
            <p className="muted">
              {mode === 'single' ? 'Multiple angles of one object become one listing.' : 'A table or pile becomes several listings.'}
            </p>
          </fieldset>

          <fieldset className="plain-set">
            <legend>Pricing speed</legend>
            <div className="bond-picker">
              <button type="button" className={pricing === 'quick' ? 'pick on' : 'pick'} aria-pressed={pricing === 'quick'} onClick={() => setPricing('quick')}>
                Quick sale
              </button>
              <button type="button" className={pricing === 'market' ? 'pick on' : 'pick'} aria-pressed={pricing === 'market'} onClick={() => setPricing('market')}>
                Market price
              </button>
            </div>
          </fieldset>

          <label>
            ZIP prefix (optional)
            <input
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={3}
              value={zipPrefix}
              onChange={(event) => setZipPrefix(normalizeZipPrefix(event.target.value))}
              placeholder="941"
            />
          </label>
          <p className="muted">Three digits are enough for a shipping estimate. Leave blank to skip.</p>

          <div className="hero-actions">
            <button type="button" className="ghost tap" onClick={onCancel}>
              Back to manual listing
            </button>
            <button type="button" className="primary tap" disabled={!ready} onClick={() => void continueFromInput()}>
              Continue to L402 invoice
            </button>
          </div>
        </div>
      ) : null}

      {step === 'payment' ? (
        <div className="stack">
          <div className="panel snap-invoice">
            <p className="kicker">{live ? 'L402 invoice' : 'L402 invoice · Preview'}</p>
            {live && liveBusy && !challenge ? <p className="muted">Requesting a Lightning invoice…</p> : null}
            <p className="snap-invoice-amount">{usdLabel(fee, displayRate)}</p>
            <p className="muted">
              {live
                ? `${mode === 'multi' ? 'Multi-item batch research' : 'Single-item research'} · pay this invoice to run live research.`
                : `${mode === 'multi' ? 'Multi-item batch research' : 'Single-item research'} · simulated until a live endpoint is used with photos.`}
            </p>
            {invoice ? <p className="mono snap-bolt11">{invoice}</p> : null}
            {live ? (
              <div className="stack">
                {challenge?.checkoutUrl && isAmbossCheckoutUrl(challenge.checkoutUrl) ? (
                  <button type="button" className="primary tap" disabled={liveBusy} onClick={() => setCheckoutOpen(true)}>
                    Pay with Amboss checkout
                  </button>
                ) : null}
                <div className="role-switch">
                  <button type="button" className="ghost tap" onClick={() => void copyInvoice()}>
                    {copiedInvoice ? 'Copied ✓' : 'Copy invoice'}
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
                {challenge ? (
                  <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void replayPaidRequest()}>
                    I paid — continue
                  </button>
                ) : null}
                {liveError ? <p className="muted">{liveError}</p> : null}
                {checkoutNote ? (
                  <div className="stack">
                    <p className="muted">{checkoutNote}</p>
                    <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void requestLiveChallenge()}>
                      Request a fresh invoice
                    </button>
                  </div>
                ) : null}
                {liveError && !challenge ? (
                  <button type="button" className="primary tap" disabled={liveBusy} onClick={() => void requestLiveChallenge()}>
                    Try again
                  </button>
                ) : null}
              </div>
            ) : (
              <button type="button" className="primary tap" onClick={startPreviewResearch}>
                Simulate L402 Payment (Preview)
              </button>
            )}
            {paid && !live ? <p className="muted">Preview payment recorded.</p> : null}
          </div>

          <details className="panel advanced-box">
            <summary>Snap-to-List L402 Endpoint URL</summary>
            <label>
              Endpoint URL
              <input
                value={endpointDraft}
                onChange={(event) => setEndpointDraft(event.target.value)}
                placeholder={SNAP_DEFAULT_L402_ENDPOINT}
                autoCapitalize="none"
                autoCorrect="off"
              />
            </label>
            <p className="muted">
              Uploaded photos use this live service. Clear the field and save to use local preview mode. Demo scenarios
              stay in preview. Default: {SNAP_DEFAULT_L402_ENDPOINT}.
            </p>
            <button type="button" className="ghost tap" onClick={saveEndpoint}>
              Save endpoint
            </button>
            <button type="button" className="ghost tap" onClick={resetEndpoint}>
              Reset to default
            </button>
            {endpointNote ? <p className="muted">{endpointNote}</p> : null}
          </details>

          <button type="button" className="ghost tap" onClick={() => setStep('input')}>
            Back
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
          <p className="muted">
            {live
              ? 'Running live research on your photos.'
              : 'Using preview research data. Comps are examples, not live sold listings.'}
          </p>
          {liveError ? <p className="muted">{liveError}</p> : null}
        </div>
      ) : null}

      {step === 'drafts' ? (
        <div className="stack">
          <fieldset className="plain-set">
            <legend>Pricing speed</legend>
            <div className="bond-picker">
              <button
                type="button"
                className={pricing === 'quick' ? 'pick on' : 'pick'}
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
                className={pricing === 'market' ? 'pick on' : 'pick'}
                aria-pressed={pricing === 'market'}
                onClick={() => {
                  setPricing('market')
                  setDrafts((current) => applyPricing(current, 'market'))
                }}
              >
                Market price
              </button>
            </div>
          </fieldset>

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
                <p className="kicker">{compsArePreview ? 'Sold comps · preview / example data' : 'Sold comps'}</p>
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

              <button
                type="button"
                className="ghost tap"
                onClick={() => onLoadDraft(draftToSellFields(draft))}
              >
                Load into Sell Form
              </button>
            </article>
          ))}

          {drafts.length > 1 ? (
            <button
              type="button"
              className="primary tap"
              disabled={!kept.length}
              onClick={() => onPublishSelected(kept)}
            >
              Publish Selected ({kept.length})
            </button>
          ) : null}

          <button type="button" className="ghost tap" onClick={onCancel}>
            Back to manual listing
          </button>
        </div>
      ) : null}

      {checkoutOpen && challenge?.checkoutUrl ? (
        <AmbossCheckoutModal
          checkoutUrl={challenge.checkoutUrl}
          onClose={() => setCheckoutOpen(false)}
          onStatus={(status) => {
            if (status === 'paid') {
              void replayPaidRequest()
              return
            }
            setCheckoutNote(
              status === 'expired'
                ? 'This checkout expired. Request a fresh invoice to try again.'
                : 'This checkout failed. Request a fresh invoice to try again.',
            )
          }}
        />
      ) : null}
    </section>
  )
}
