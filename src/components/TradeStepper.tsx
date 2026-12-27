import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatSatsWithUsd } from '../lib/btcPrice'
import { CashAppHint } from './CashAppHint'
import { DepositLedger, PartialRefundLedgers } from './DepositLedger'
import {
  currentUserStep,
  defaultHandoffMode,
  isTradeFinished,
  otherRole,
  roleLabel,
  tradeHasLockedSats,
  whoseTurnLabel,
} from '../lib/tradeGuide'
import {
  discountDeltaFromSplit,
  myBondAmount,
  myLockAmount,
  partyHandle,
  partyLud16,
  payoutPreview,
  splitFromDiscount,
} from '../lib/tradeLedger'
import { isValidPartialDelta } from '../protocol/payoff'
import { TRADE_CANCEL_NOTE_MAX_LEN, trimCancelNote } from '../protocol/tradeReducer'
import { parseWhat3Words } from '../lib/what3words'
import { listingApproxPoint } from '../lib/listingLocation'
import { UNVERIFIED_FORFEIT_WARNING, isVerifiedForfeitAddress } from '../lib/forfeitRegistry'
import { listingForfeitAddress } from './ForfeitBeneficiary'
import { DeadlineNote } from './LockSummary'
import { DeliveryLinks } from './DeliveryLinks'
import { MeetupMap } from './MeetupMap'
import { LocationSearchInput } from './LocationSearchInput'
import { TradeConfirmModal } from './TradeConfirmModal'
import { DeliveryPhotoGallery, DeliveryPhotoPicker } from './DeliveryPhotos'
import { flakeWindowPhrase } from '../protocol/constants'
import { safeHandoffPhotos } from '../lib/deliveryPhoto'
import type { DeliveryHistoryEntry, HandoffMode, Role, TradeState } from '../types'

export interface TradeStepperActions {
  onSendOffer?: () => void
  onAccept?: () => void
  onDecline?: () => void
  onWithdraw?: () => void
  onLock?: () => void
  /** Confirmed, but the wallet still needs a Lightning payment. Lock when it arrives. */
  onPayToLock?: () => void
  onDeliveryInfo?: (
    mode: HandoffMode,
    details: string,
    extra?: { lat?: number; lng?: number; what3words?: string },
  ) => void
  onHandoff?: (mode: HandoffMode, details: string, photos?: string[]) => void
  onRelease?: () => void
  onProposeSplit?: (buyerSats: number, sellerSats: number) => void
  onAcceptSplit?: () => void
  onDeclineSplit?: () => void
  onCancelRequest?: (note?: string) => void
  onCancelApprove?: () => void
  onCancelDecline?: () => void
}

type ConfirmKind =
  | 'offer'
  | 'accept'
  | 'decline'
  | 'withdraw'
  | 'lock'
  | 'delivery'
  | 'handoff'
  | 'release'
  | 'discount'
  | 'split'
  | 'accept-split'
  | 'decline-split'
  | 'cancel'
  | 'cancel-approve'
  | 'cancel-decline'

function modeLabel(mode: HandoffMode): string {
  return mode === 'ship' ? 'Ship' : 'Meetup'
}

function composeMeetupDetails(mode: HandoffMode, place: string, details: string): string {
  const note = details.trim()
  const spot = place.trim()
  if (mode !== 'meetup' || !spot) return note
  if (!note) return spot
  if (note.toLowerCase().includes(spot.toLowerCase())) return note
  return `${spot} — ${note}`
}

function deliveryHistoryOf(trade: TradeState): DeliveryHistoryEntry[] {
  return trade.deliveryHistory ?? []
}

function DeliveryHistory({ trade }: { trade: TradeState }) {
  const history = deliveryHistoryOf(trade)
  if (!history.length && !trade.deliveryDetails) return null
  const latest = history.at(-1)
  const latestDetails = trade.deliveryDetails || latest?.details || ''
  const latestMode = trade.deliveryMode ?? latest?.mode
  return (
    <div className="delivery-record stack">
      {latestDetails ? <p className="delivery-note">{latestDetails}</p> : null}
      {latest ? <DeliveryLinks entry={latest} /> : null}
      {latest ? (
        <p className="muted delivery-stamp">
          {history.length > 1 ? 'Latest' : 'Recorded'} {new Date(latest.createdAt * 1000).toLocaleString()}
          {latestMode ? ` · ${modeLabel(latestMode)}` : ''}
        </p>
      ) : null}
      {history.length > 1 ? (
        <section className="delivery-history" aria-label="Delivery update history">
          <h3>Delivery update history</h3>
          <ol>
            {history.map((entry, index) => {
              const label = index === 0 ? 'Original' : index === history.length - 1 ? 'Latest' : 'Previous'
              return (
                <li key={entry.id}>
                  <p className="muted">
                    {label} · Updated {new Date(entry.createdAt * 1000).toLocaleString()} · {modeLabel(entry.mode)}
                  </p>
                  <p className="delivery-note">{entry.details}</p>
                  <DeliveryLinks entry={entry} />
                </li>
              )
            })}
          </ol>
        </section>
      ) : null}
    </div>
  )
}

export function TradeStepper({
  trade,
  role,
  busy = false,
  demo = false,
  lockReady = true,
  payingToLock = false,
  escrowUnconfirmed = false,
  actions,
}: {
  trade: TradeState
  role: Role
  busy?: boolean
  demo?: boolean
  lockReady?: boolean
  payingToLock?: boolean
  escrowUnconfirmed?: boolean
  actions: TradeStepperActions
}) {
  const step = currentUserStep(trade)
  const finished = isTradeFinished(trade)
  const total = trade.payoff.totalLocked
  const myLock = myLockAmount(trade, role)
  const myLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const listingDefault = defaultHandoffMode(trade.listing)
  const submittedMode = trade.deliveryReady ? trade.deliveryMode ?? listingDefault : listingDefault
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [cancelNote, setCancelNote] = useState('')
  const [discountDraft, setDiscountDraft] = useState(String(Math.max(1, Math.min(trade.listing.priceSats - 1, 15000))))
  const [customSplit, setCustomSplit] = useState(false)
  const [deliveryMode, setDeliveryMode] = useState<HandoffMode>(submittedMode)
  const [deliveryDetails, setDeliveryDetails] = useState(trade.deliveryDetails ?? '')
  const [meetupPlace, setMeetupPlace] = useState('')
  const latestPin = trade.deliveryHistory?.at(-1)
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(
    typeof latestPin?.lat === 'number' && typeof latestPin?.lng === 'number'
      ? { lat: latestPin.lat, lng: latestPin.lng }
      : null,
  )
  const [what3words, setWhat3words] = useState(latestPin?.what3words ?? '')
  const parsedWords = what3words.trim() ? parseWhat3Words(what3words) : null
  const wordsInvalid = Boolean(what3words.trim() && !parsedWords)
  const [sellerMode, setSellerMode] = useState<HandoffMode | null>(null)
  const handoffMode = sellerMode ?? submittedMode
  const [handoffDetails, setHandoffDetails] = useState('')
  const [handoffPlace, setHandoffPlace] = useState('')
  const [handoffPhotos, setHandoffPhotos] = useState<string[]>(() => safeHandoffPhotos(trade.handoffPhotos))
  const [editingDelivery, setEditingDelivery] = useState(false)
  const defaultMine = role === 'buyer' ? trade.payoff.happy.buyer : trade.payoff.happy.seller
  const [mySplit, setMySplit] = useState(String(defaultMine))
  const parsedMine = /^\d+$/.test(mySplit.trim()) ? Number(mySplit.trim()) : null
  const theirSplit = parsedMine !== null ? total - parsedMine : null
  const theirSplitText = theirSplit !== null && theirSplit >= 0 ? String(theirSplit) : ''
  const splitValid = parsedMine !== null && theirSplit !== null && parsedMine >= 0 && theirSplit >= 0 && parsedMine + theirSplit === total
  const parsedDiscount = /^\d+$/.test(discountDraft.trim()) ? Number(discountDraft.trim()) : null
  const discountValid = parsedDiscount !== null && isValidPartialDelta(trade.listing.priceSats, parsedDiscount)
  const turn = whoseTurnLabel(trade, role)
  const pendingMine = Boolean(
    (trade.cancelRequest && trade.cancelRequest.from === role) || (trade.splitRequest && trade.splitRequest.from === role),
  )
  const pendingTheirsCancel = Boolean(trade.cancelRequest && trade.cancelRequest.from !== role)
  const pendingTheirsSplit = Boolean(trade.splitRequest && trade.splitRequest.from !== role)
  const lockedSats = tradeHasLockedSats(trade)
  const depositsLocked = trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled'
  const cancelNoteText = trade.cancelRequest?.note?.trim() ?? ''
  const other = otherRole(role)
  const myName = partyHandle(trade, role)
  const theirName = partyHandle(trade, other)
  const myLud16 = partyLud16(trade, role)
  const delta = discountDeltaFromSplit(trade)
  const exitLabel = lockedSats ? 'Mutual cancel' : 'Exit trade'
  const refundLedgers = (discountSats: number) => (
    <PartialRefundLedgers
      itemSats={trade.listing.priceSats}
      buyerBondSats={trade.payoff.buyerBond}
      sellerBondSats={trade.payoff.sellerBond}
      discountSats={discountSats}
      viewerRole={role}
      compact
    />
  )

  const endedCopy = useMemo(() => {
    if (trade.stage === 'closed') {
      return {
        title: 'Trade complete',
        body: `Seller gets ${formatSatsWithUsd(trade.payoff.happy.seller)}. Buyer gets ${formatSatsWithUsd(trade.payoff.happy.buyer)} back.`,
        back: '/trades',
        backLabel: 'Back to Your Trades',
      }
    }
    if (trade.stage === 'partial') {
      const buyer = trade.payoff.partial?.buyer ?? trade.splitRequest?.buyerSats ?? 0
      const seller = trade.payoff.partial?.seller ?? 0
      return {
        title: 'Trade complete',
        body: `Buyer gets ${formatSatsWithUsd(buyer)}. Seller gets ${formatSatsWithUsd(seller)}.`,
        back: '/trades',
        backLabel: 'Back to Your Trades',
      }
    }
    if (finished) {
      return {
        title: 'This trade ended. No sats moved.',
        body: 'Nothing was locked, or any unlocked amount stayed with its owner.',
        back: '/',
        backLabel: 'Back to Market',
      }
    }
    return null
  }, [finished, trade])

  function closeConfirm() {
    setConfirm(null)
  }

  function buyerSellerFromMine(mine: number): { buyerSats: number; sellerSats: number } {
    return role === 'buyer' ? { buyerSats: mine, sellerSats: total - mine } : { buyerSats: total - mine, sellerSats: mine }
  }

  function runConfirm() {
    if (!confirm) return
    if (confirm === 'offer') actions.onSendOffer?.()
    if (confirm === 'accept') actions.onAccept?.()
    if (confirm === 'decline') actions.onDecline?.()
    if (confirm === 'withdraw') actions.onWithdraw?.()
    if (confirm === 'lock') (lockReady ? actions.onLock : actions.onPayToLock)?.()
    if (confirm === 'delivery') {
      const details = composeMeetupDetails(deliveryMode, meetupPlace, deliveryDetails)
      actions.onDeliveryInfo?.(deliveryMode, details, {
        ...(pin ? { lat: pin.lat, lng: pin.lng } : {}),
        ...(parsedWords ? { what3words: parsedWords.display } : {}),
      })
      setEditingDelivery(false)
    }
    if (confirm === 'handoff') {
      actions.onHandoff?.(
        handoffMode,
        composeMeetupDetails(handoffMode, handoffPlace, handoffDetails) || trade.deliveryDetails || '',
        handoffPhotos,
      )
    }
    if (confirm === 'release') actions.onRelease?.()
    if (confirm === 'discount' && discountValid && parsedDiscount !== null) {
      const split = splitFromDiscount(trade, parsedDiscount)
      actions.onProposeSplit?.(split.buyerSats, split.sellerSats)
    }
    if (confirm === 'split' && splitValid && parsedMine !== null) {
      const split = buyerSellerFromMine(parsedMine)
      actions.onProposeSplit?.(split.buyerSats, split.sellerSats)
    }
    if (confirm === 'accept-split') actions.onAcceptSplit?.()
    if (confirm === 'decline-split') actions.onDeclineSplit?.()
    if (confirm === 'cancel') {
      actions.onCancelRequest?.(lockedSats ? trimCancelNote(cancelNote) : '')
      setCancelNote('')
    }
    if (confirm === 'cancel-approve') actions.onCancelApprove?.()
    if (confirm === 'cancel-decline') actions.onCancelDecline?.()
    setConfirm(null)
  }

  if (endedCopy) {
    return (
      <article className="panel receipt-card" data-step="done">
        <p className="kicker">Done</p>
        <h2>{endedCopy.title}</h2>
        <p>{endedCopy.body}</p>
        {trade.deliveryReady || deliveryHistoryOf(trade).length ? (
          <div className="stack">
            <p>Delivery details on record</p>
            <DeliveryHistory trade={trade} />
          </div>
        ) : null}
        {trade.handoffDetails && trade.shipped ? <p className="delivery-note">{trade.handoffDetails}</p> : null}
        <DeliveryPhotoGallery photos={trade.handoffPhotos} />
        <Link className="primary tap" to={endedCopy.back}>
          {endedCopy.backLabel}
        </Link>
      </article>
    )
  }

  const theirTurnCopy = (() => {
    if (pendingTheirsCancel) return `${theirName} asked to cancel. They are waiting on your review.`
    if (pendingTheirsSplit) return `${theirName} proposed a split. They are waiting on your review.`
    if (pendingMine && trade.cancelRequest) return `Waiting on ${theirName} to approve the cancel and refund everyone, or keep the trade going.`
    if (pendingMine && trade.splitRequest) {
      return delta
        ? `Waiting on ${theirName} to approve the ${formatSatsWithUsd(delta)} discount and release.`
        : `Waiting on ${theirName} to approve the split.`
    }
    if (step === 1 && trade.stage === 'idle') {
      return role === 'buyer' ? `${theirName} is waiting for the offer.` : `Waiting on ${theirName} to send an offer.`
    }
    if (step === 1 && trade.stage === 'offered') {
      return role === 'seller' ? `${theirName} is waiting for you to accept or decline.` : `Waiting on ${theirName} to accept or decline.`
    }
    if (step === 2) {
      const theirsLocked = role === 'buyer' ? trade.sellerBoarded : trade.buyerBoarded
      if (!myLocked && theirsLocked) return `${theirName} already locked. Waiting on you.`
      if (!myLocked) return `${theirName} still needs to lock after you.`
      if (!theirsLocked) return `Waiting on ${theirName} to lock ${formatSatsWithUsd(role === 'buyer' ? trade.payoff.sellerBond : trade.payoff.buyerLock)}.`
    }
    if (step === 3 || step === 4) {
      return role === 'buyer'
        ? `You can coordinate delivery or meetup with ${theirName}, or release payment once you have the item.`
        : `Waiting on ${theirName} to release payment. Shipping or handoff notes are optional.`
    }
    return whoseTurnLabel(trade, other)
  })()

  const confirmTitle =
    confirm === 'offer'
      ? 'Send this offer?'
      : confirm === 'accept'
        ? 'Accept this offer?'
        : confirm === 'decline'
          ? 'Decline this offer?'
          : confirm === 'withdraw'
            ? 'Withdraw this offer?'
            : confirm === 'lock'
              ? `Lock ${formatSatsWithUsd(myLock)}?`
              : confirm === 'delivery'
                ? trade.deliveryReady
                  ? 'Save these delivery details?'
                  : 'Send these delivery details?'
                : confirm === 'handoff'
                  ? handoffMode === 'ship'
                    ? 'Mark this item shipped?'
                    : 'Mark this handoff complete?'
                  : confirm === 'release'
                    ? 'Confirm and release payment?'
                    : confirm === 'discount'
                      ? 'Propose this discount?'
                      : confirm === 'split'
                        ? 'Propose this split?'
                        : confirm === 'accept-split'
                          ? delta
                            ? `Approve the ${formatSatsWithUsd(delta)} discount and release?`
                            : 'Approve this split and settle?'
                          : confirm === 'decline-split'
                            ? 'Decline this split?'
                            : confirm === 'cancel'
                              ? lockedSats
                                ? 'Ask to mutually cancel?'
                                : 'Exit this trade?'
                              : confirm === 'cancel-approve'
                                ? 'Agree and refund everyone?'
                                : confirm === 'cancel-decline'
                                  ? trade.cancelRequest?.from === role
                                    ? 'Withdraw this cancel request?'
                                    : 'Keep this trade going?'
                                  : 'Confirm'

  const confirmLabel =
    confirm === 'offer'
      ? 'Confirm send offer'
      : confirm === 'accept'
        ? 'Confirm accept'
        : confirm === 'decline'
          ? 'Confirm decline'
          : confirm === 'withdraw'
            ? 'Confirm withdraw'
            : confirm === 'lock'
              ? lockReady ? 'Confirm lock deposit' : 'Confirm and pay'
              : confirm === 'delivery'
                ? 'Confirm delivery details'
                : confirm === 'handoff'
                  ? 'Confirm handoff'
                  : confirm === 'release'
                    ? 'Confirm release'
                    : confirm === 'discount'
                      ? 'Confirm discount'
                      : confirm === 'split'
                        ? 'Confirm split'
                        : confirm === 'accept-split'
                          ? 'Confirm approve split'
                          : confirm === 'decline-split'
                            ? 'Confirm decline split'
                            : confirm === 'cancel'
                              ? lockedSats
                                ? 'Confirm mutual cancel'
                                : 'Confirm exit'
                              : confirm === 'cancel-approve'
                                ? 'Confirm refund everyone'
                                : confirm === 'cancel-decline'
                                  ? 'Confirm'
                                  : 'Confirm'

  const showBuyerDeliveryForm =
    depositsLocked && role === 'buyer' && !trade.shipped && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine
  const showSellerHandoffForm =
    depositsLocked && role === 'seller' && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine
  const showBuyerRelease =
    depositsLocked && role === 'buyer' && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine

  return (
    <div className="trade-stepper">
      <article className="panel trade-step trade-next-step active" data-step={step} data-expanded="true" data-next-step="true">
        <div className="next-step-you">
          <p className="kicker">
            Your next step · {roleLabel(role)} ({myName})
          </p>
          <p className="whose-turn">{turn}</p>

          {step === 1 && trade.stage === 'idle' && role === 'buyer' ? (
            <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('offer')}>
              Send offer
            </button>
          ) : null}
          {step === 1 && trade.stage === 'offered' && role === 'seller' && !pendingTheirsCancel && !pendingMine ? (
            <>
              <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('accept')}>
                Accept
              </button>
              <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('decline')}>
                Decline
              </button>
            </>
          ) : null}
          {step === 1 && trade.stage === 'offered' && role === 'buyer' ? (
            <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('withdraw')}>
              Withdraw offer
            </button>
          ) : null}

          {step === 2 && !myLocked && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
            <>
              {payingToLock ? (
                <p>Pay the invoice above. Your deposit locks when the payment arrives.</p>
              ) : (
                <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('lock')}>
                  {lockReady ? 'Lock' : 'Pay and lock'} {formatSatsWithUsd(myLock)}
                </button>
              )}
              <CashAppHint />
            </>
          ) : null}

          {showBuyerDeliveryForm ? (
            <div className="stack next-step-form">
              {trade.deliveryReady && !editingDelivery ? (
                <>
                  <p>You asked for {modeLabel(trade.deliveryMode ?? listingDefault).toLowerCase()}.</p>
                  <DeliveryHistory trade={trade} />
                  <p>Share delivery details (optional). You can update them until the seller records a handoff, or release payment once you have the item.</p>
                  <button
                    type="button"
                    className="ghost tap"
                    disabled={busy}
                    onClick={() => {
                      setDeliveryMode(trade.deliveryMode ?? listingDefault)
                      setDeliveryDetails(trade.deliveryDetails ?? '')
                      setMeetupPlace('')
                      const latest = trade.deliveryHistory?.at(-1)
                      setPin(
                        typeof latest?.lat === 'number' && typeof latest?.lng === 'number'
                          ? { lat: latest.lat, lng: latest.lng }
                          : null,
                      )
                      setWhat3words(latest?.what3words ?? '')
                      setEditingDelivery(true)
                    }}
                  >
                    Update delivery details
                  </button>
                </>
              ) : (
                <>
                  {trade.deliveryReady ? <DeliveryHistory trade={trade} /> : null}
                  <p>Share delivery details (optional). Tell the seller how you want to receive the item, or agree in chat first.</p>
                  <label>
                    Ship or meetup
                    <select value={deliveryMode} onChange={(event) => setDeliveryMode(event.target.value as HandoffMode)}>
                      <option value="ship">Ship</option>
                      <option value="meetup">Meetup</option>
                    </select>
                  </label>
                  {deliveryMode === 'meetup' ? (
                    <LocationSearchInput
                      label="Meetup place"
                      value={meetupPlace}
                      onChange={setMeetupPlace}
                      onPick={(hit) => {
                        setMeetupPlace(hit.label)
                        setPin({ lat: hit.lat, lng: hit.lon })
                      }}
                      placeholder="Search a cafe, plaza, or address"
                      coarsen={false}
                      detail="place"
                    />
                  ) : null}
                  <label>
                    {deliveryMode === 'ship' ? 'Shipping address and instructions' : 'Preferred meetup time and place'}
                    <textarea
                      rows={3}
                      value={deliveryDetails}
                      onChange={(event) => setDeliveryDetails(event.target.value)}
                      placeholder={
                        deliveryMode === 'ship' ? 'Address, name, and any delivery notes' : 'Day, time, and a public place to meet'
                      }
                    />
                  </label>
                  <p className="muted">Optional exact pin or what3words stays private in this trade. It is never posted on the public listing.</p>
                  <MeetupMap
                    center={
                      pin ? { lat: pin.lat, lon: pin.lng } : listingApproxPoint(trade.listing) ?? { lat: 37.77, lon: -122.42 }
                    }
                    pin={pin}
                    onPick={(lat, lng) => setPin({ lat, lng })}
                    height={160}
                  />
                  {pin ? (
                    <p className="muted">
                      Private pin {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}
                    </p>
                  ) : (
                    <p className="muted">Tap the map to drop an exact delivery pin.</p>
                  )}
                  <label>
                    what3words (optional)
                    <input
                      value={what3words}
                      onChange={(event) => setWhat3words(event.target.value)}
                      placeholder="///filled.count.soap"
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                  </label>
                  {wordsInvalid ? <p className="error">Enter a what3words address like ///filled.count.soap</p> : null}
                  {parsedWords ? (
                    <a className="text-link tap" href={parsedWords.url} target="_blank" rel="noreferrer">
                      {parsedWords.display}
                    </a>
                  ) : null}
                  <button
                    type="button"
                    className="ghost tap"
                    disabled={busy || !composeMeetupDetails(deliveryMode, meetupPlace, deliveryDetails) || wordsInvalid}
                    onClick={() => setConfirm('delivery')}
                  >
                    {trade.deliveryReady ? 'Save delivery details' : 'Send delivery details'}
                  </button>
                </>
              )}
            </div>
          ) : null}

          {showSellerHandoffForm ? (
            <div className="stack next-step-form">
              {trade.deliveryReady ? (
                <>
                  <p>Buyer asked for {modeLabel(trade.deliveryMode ?? listingDefault).toLowerCase()}.</p>
                  <DeliveryHistory trade={trade} />
                </>
              ) : (
                <p>Add shipping or handoff update (optional). You can chat, or record what you already agreed.</p>
              )}
              <label>
                Ship or meetup
                <select value={handoffMode} onChange={(event) => setSellerMode(event.target.value as HandoffMode)}>
                  <option value="ship">Ship</option>
                  <option value="meetup">Meetup</option>
                </select>
              </label>
              {handoffMode === 'meetup' ? (
                <LocationSearchInput
                  label="Meetup place"
                  value={handoffPlace}
                  onChange={setHandoffPlace}
                  onPick={(hit) => setHandoffPlace(hit.label)}
                  placeholder="Search a cafe, plaza, or address"
                  coarsen={false}
                  detail="place"
                />
              ) : null}
              <label>
                {handoffMode === 'ship' ? 'Tracking number or shipping note' : 'Confirmed meetup details'}
                <textarea
                  rows={3}
                  value={handoffDetails}
                  onChange={(event) => setHandoffDetails(event.target.value)}
                  placeholder={handoffMode === 'ship' ? 'Tracking number or shipping note' : 'Where and when you handed it off'}
                />
              </label>
              <DeliveryPhotoPicker photos={handoffPhotos} onChange={setHandoffPhotos} disabled={busy} />
              <button type="button" className="ghost tap" disabled={busy} onClick={() => setConfirm('handoff')}>
                {trade.shipped
                  ? handoffMode === 'ship'
                    ? 'Update shipping photos or note'
                    : 'Update handoff photos or note'
                  : handoffMode === 'ship'
                    ? 'Add shipping update (optional)'
                    : 'Add handoff update (optional)'}
              </button>
            </div>
          ) : null}

          {(step === 3 || step === 4) && (trade.deliveryReady || deliveryHistoryOf(trade).length) && trade.shipped ? (
            <details className="next-step-delivery">
              <summary>
                {modeLabel(trade.deliveryMode ?? trade.handoffMode ?? listingDefault)} · {trade.deliveryDetails || trade.handoffDetails || 'Delivery details'}
              </summary>
              <DeliveryHistory trade={trade} />
              {trade.handoffDetails && trade.detailsReady ? (
                <p className="delivery-note">{trade.handoffDetails}</p>
              ) : null}
            </details>
          ) : null}

          {trade.shipped && !(showSellerHandoffForm && role === 'seller') ? (
            <DeliveryPhotoGallery photos={trade.handoffPhotos} />
          ) : null}

          {showBuyerRelease ? (
            <>
              {escrowUnconfirmed ? (
                <p>Confirming the locked escrow before payment can be released.</p>
              ) : (
                <>
                  <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('release')}>
                    Release payment
                  </button>
                  <p className="payout-preview">
                    {formatSatsWithUsd(trade.payoff.happy.seller)} to {theirName} · {formatSatsWithUsd(trade.payoff.happy.buyer)} back to{' '}
                    {myLud16 || 'your Lightning Address'}
                  </p>
                </>
              )}
            </>
          ) : null}

          {pendingTheirsCancel ? (
            <div className="stack">
              <p>The other person asked to cancel. Approving returns every locked sat.</p>
              {cancelNoteText ? <p className="cancel-note">Reason: {cancelNoteText}</p> : null}
              <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('cancel-approve')}>
                Accept
              </button>
              <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('cancel-decline')}>
                Decline
              </button>
            </div>
          ) : null}

          {pendingMine && trade.splitRequest ? (
            delta ? (
              <>
                <p>
                  Proposed {formatSatsWithUsd(delta)} partial refund. Both deposits still return in full if the other
                  person agrees.
                </p>
                {refundLedgers(delta)}
              </>
            ) : (
              <p>
                Proposed split: buyer gets {formatSatsWithUsd(trade.splitRequest.buyerSats)} · seller gets{' '}
                {formatSatsWithUsd(trade.splitRequest.sellerSats)}.
              </p>
            )
          ) : null}

          {pendingMine && trade.cancelRequest ? (
            <div className="stack">
              <p>You asked to cancel. The other person can approve and everyone gets their sats back.</p>
              {cancelNoteText ? <p className="cancel-note">Reason: {cancelNoteText}</p> : null}
              <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('cancel-decline')}>
                Withdraw request
              </button>
            </div>
          ) : null}

          {pendingTheirsSplit && trade.splitRequest ? (
            <div className="stack">
              {delta ? (
                <>
                  <p>
                    Proposed {formatSatsWithUsd(delta)} partial refund. Both deposits still return in full if you agree.
                  </p>
                  {refundLedgers(delta)}
                </>
              ) : (
                <>
                  <p>
                    Proposed split: buyer gets {formatSatsWithUsd(trade.splitRequest.buyerSats)} · seller gets{' '}
                    {formatSatsWithUsd(trade.splitRequest.sellerSats)}.
                  </p>
                  <p className="payout-preview">{payoutPreview(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}</p>
                </>
              )}
              <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('accept-split')}>
                {delta ? `Approve ${formatSatsWithUsd(delta)} discount & release` : 'Accept'}
              </button>
              <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('decline-split')}>
                Decline
              </button>
            </div>
          ) : null}

          {!pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
            <details className="advanced-box trade-more" data-disclosure="trade-more-options">
              <summary>More options ▾</summary>
              <div className="next-step-links">
                {lockedSats && (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') ? (
                  <button
                    type="button"
                    className="quiet-link tap"
                    disabled={busy}
                    onClick={() => {
                      setCustomSplit(false)
                      setConfirm('discount')
                    }}
                  >
                    Request discount
                  </button>
                ) : null}
                <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('cancel')}>
                  {exitLabel}
                </button>
                {lockedSats && (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') ? (
                  <button
                    type="button"
                    className="quiet-link tap"
                    disabled={busy}
                    onClick={() => {
                      setCustomSplit(true)
                      setConfirm('split')
                    }}
                  >
                    Something wrong?
                  </button>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>

        <div className="next-step-them">
          <p className="kicker">
            {roleLabel(other)} ({theirName})
          </p>
          <p>{theirTurnCopy}</p>
        </div>
      </article>

      {demo ? <p className="muted trade-demo-note">Practice mode uses this same trade screen. Switch roles above to play the other side.</p> : null}

      {confirm ? (
        <TradeConfirmModal
          title={confirmTitle}
          confirmLabel={confirmLabel}
          busy={busy}
          danger={confirm === 'decline' || confirm === 'withdraw' || confirm === 'cancel' || confirm === 'cancel-approve'}
          confirmDisabled={(confirm === 'discount' && !discountValid) || (confirm === 'split' && !splitValid)}
          onCancel={closeConfirm}
          onConfirm={runConfirm}
        >
          {confirm === 'offer' ? (
            <>
              <p>This sends a 24-hour offer for {trade.listing.title}. No sats move until both sides accept and lock deposits.</p>
              <p>This step is reversible: you can withdraw before the seller accepts.</p>
            </>
          ) : null}
          {confirm === 'accept' ? (
            <>
              <p>Accepting starts the {flakeWindowPhrase()} lock window. Both sides must lock deposits or the trade ends and nothing moves.</p>
              <p>No sats move until you lock {formatSatsWithUsd(trade.payoff.sellerBond)}.</p>
            </>
          ) : null}
          {confirm === 'decline' || confirm === 'withdraw' ? (
            <>
              <p>This ends the trade now. No deposits are locked, so nothing moves.</p>
              <p>This cannot be undone.</p>
            </>
          ) : null}
          {confirm === 'lock' ? (
            <>
              <p>
                {lockReady
                  ? 'This amount goes into escrow. Nobody can move it alone.'
                  : 'You get a Lightning invoice next. When you pay it, this amount goes into escrow by itself.'}
              </p>
              <DepositLedger
                role={role}
                itemSats={trade.listing.priceSats}
                bondSats={myBondAmount(trade, role)}
              />
              <DeadlineNote listing={trade.listing} />
              <p className="muted">
                If the other person does not lock within {flakeWindowPhrase()}, the trade ends and your sats stay in your wallet.
                After both deposits lock, a refund needs both people to agree.
              </p>
              {demo || isVerifiedForfeitAddress(listingForfeitAddress(trade.listing)) ? null : (
                <p className="forfeit-warning" role="alert">
                  {UNVERIFIED_FORFEIT_WARNING}
                </p>
              )}
              <CashAppHint />
            </>
          ) : null}
          {confirm === 'delivery' ? (
            <>
              <p>
                Share {modeLabel(deliveryMode).toLowerCase()} details with {theirName}: {composeMeetupDetails(deliveryMode, meetupPlace, deliveryDetails)}
              </p>
              <p>No sats move. These details are optional. You can still release payment once you have the item.</p>
            </>
          ) : null}
          {confirm === 'handoff' ? (
            <>
              <p>
                Record an optional {handoffMode === 'ship' ? 'shipping' : 'handoff'} update. The buyer can release payment once
                both deposits are locked.
              </p>
              <p>No sats move yet. Release still needs the buyer.</p>
            </>
          ) : null}
          {confirm === 'release' ? (
            <>
              <p>
                {formatSatsWithUsd(trade.payoff.happy.seller)} goes to {theirName}'s embedded BFire wallet. {formatSatsWithUsd(trade.payoff.happy.buyer)} returns
                to your embedded BFire wallet. Withdraw now to {myLud16 || 'your Lightning Address'} from Payout. BFire is for active trades, not storage.
              </p>
              <p>This settle is final.</p>
            </>
          ) : null}
          {confirm === 'discount' ? (
            <>
              <p>Propose a discount off the item price. Both deposits still return in full if the other person agrees.</p>
              <label>
                Discount (sats)
                <input
                  inputMode="numeric"
                  aria-label="Discount (sats)"
                  value={discountDraft}
                  onChange={(event) => setDiscountDraft(event.target.value.replace(/[^\d]/g, ''))}
                />
              </label>
              {discountValid && parsedDiscount !== null ? (
                refundLedgers(parsedDiscount)
              ) : (
                <p className="error">Enter a discount of at least 1 sat and less than the item price.</p>
              )}
              <p>This does not settle until the other person approves. You can still decline later.</p>
            </>
          ) : null}
          {confirm === 'split' ? (
            <>
              <p>Propose a free-form split. The two amounts always add up to {formatSatsWithUsd(total)}.</p>
              {customSplit ? (
                <>
                  <label>
                    You get
                    <input
                      inputMode="numeric"
                      aria-label="You get"
                      value={mySplit}
                      onChange={(event) => setMySplit(event.target.value.replace(/[^\d]/g, ''))}
                    />
                  </label>
                  <label>
                    Other side gets
                    <input
                      inputMode="numeric"
                      aria-label="Other side gets"
                      value={theirSplitText}
                      onChange={(event) => {
                        const digits = event.target.value.replace(/[^\d]/g, '')
                        const theirs = digits === '' ? null : Number(digits)
                        setMySplit(theirs === null ? '' : String(Math.max(0, total - theirs)))
                      }}
                    />
                  </label>
                </>
              ) : null}
              {splitValid && parsedMine !== null ? (
                <p className="payout-preview">{payoutPreview(trade, buyerSellerFromMine(parsedMine).buyerSats, buyerSellerFromMine(parsedMine).sellerSats)}</p>
              ) : null}
              <p>This does not settle until the other person approves.</p>
            </>
          ) : null}
          {confirm === 'accept-split' && trade.splitRequest ? (
            <>
              {delta ? (
                refundLedgers(delta)
              ) : (
                <p>{payoutPreview(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}</p>
              )}
              <p>
                Buyer receives {formatSatsWithUsd(trade.splitRequest.buyerSats)}, then should withdraw now to {partyLud16(trade, 'buyer') || 'their Lightning Address'}.
                Seller receives {formatSatsWithUsd(trade.splitRequest.sellerSats)}, then should withdraw now to {partyLud16(trade, 'seller') || 'their Lightning Address'}.
              </p>
              <p>This settle is final.</p>
            </>
          ) : null}
          {confirm === 'decline-split' ? <p>The trade stays open at the original price. No sats move.</p> : null}
          {confirm === 'cancel' ? (
            <>
              {lockedSats ? (
                <>
                  <p>
                    Ask {theirName} to cancel. If they agree, {formatSatsWithUsd(trade.payoff.cancel.buyer)} returns to the
                    buyer's embedded BFire wallet and {formatSatsWithUsd(trade.payoff.cancel.seller)} returns to the seller's
                    embedded BFire wallet. Each person should withdraw now to their Lightning Address.
                  </p>
                  <label>
                    Reason (optional)
                    <input
                      value={cancelNote}
                      maxLength={TRADE_CANCEL_NOTE_MAX_LEN}
                      onChange={(event) => setCancelNote(event.target.value)}
                      placeholder="Can't ship to that address"
                    />
                  </label>
                  <p>This request is reversible until the other person approves. After both deposits lock, you both must agree to cancel.</p>
                </>
              ) : (
                <>
                  <p>Exit now. No deposits are locked, so this ends the trade immediately and nothing moves.</p>
                  <p>This cannot be undone.</p>
                </>
              )}
            </>
          ) : null}
          {confirm === 'cancel-approve' ? (
            <>
              <p>
                Refund everyone: {formatSatsWithUsd(trade.payoff.cancel.buyer)} to the buyer's embedded BFire wallet and{' '}
                {formatSatsWithUsd(trade.payoff.cancel.seller)} to the seller's embedded BFire wallet. Each person should withdraw now to
                their Lightning Address.
              </p>
              <p>This settle is final.</p>
            </>
          ) : null}
          {confirm === 'cancel-decline' ? <p>The trade stays open. No sats move.</p> : null}
        </TradeConfirmModal>
      ) : null}
    </div>
  )
}
