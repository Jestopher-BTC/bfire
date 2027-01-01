import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatSatsWithUsd } from '../lib/btcPrice'
import { formatSats } from '../lib/format'
import { formatAmount } from '../lib/priceUnit'
import { CashAppHint } from './CashAppHint'
import { DepositLedger, PartialRefundLedgers } from './DepositLedger'
import {
  currentUserStep,
  agreedHandoffMode,
  isTradeFinished,
  otherRole,
  tradeHasLockedSats,
  waitingOnRole,
  whoseTurnLabel,
} from '../lib/tradeGuide'
import { WaitingOnPhone } from './WaitingOnPhone'
import {
  discountDeltaFromSplit,
  extraToSellerFromSplit,
  myBondAmount,
  myLockAmount,
  partyHandle,
  partyLud16,
  agreedSplitPayout,
  payoutAdjustmentCopy,
  payoutPreview,
  splitFromDiscount,
  splitFromSellerExtra,
  theirLockAmount,
  tradeEscrowCommitted,
} from '../lib/tradeLedger'
import { isValidPartialDelta, isValidSplitPayout, splitPayoutError } from '../protocol/payoff'
import {
  proposalRejectionCopy,
  sellerTopUpAllowed,
  shippingAmendAllowed,
  shippingExtraError,
} from '../protocol/payoutAdjust'
import { TRADE_CANCEL_NOTE_MAX_LEN, trimCancelNote, trimShippingAmendNote } from '../protocol/tradeReducer'
import { parseWhat3Words } from '../lib/what3words'
import { listingApproxPoint, listingFulfillment } from '../lib/listingLocation'
import { UNVERIFIED_FORFEIT_WARNING, isVerifiedForfeitAddress } from '../lib/forfeitRegistry'
import { listingForfeitAddress } from './ForfeitBeneficiary'
import { DeadlineNote } from './LockSummary'
import { OfferBuilder, type OfferDraft } from './OfferBuilder'
import { OfferReview } from './OfferReview'
import { StepSchedule } from './StepSchedule'
import type { TradeSchedule } from '../lib/tradeSchedule'
import { NotifyPrompt } from './NotifyPrompt'
import { isGavinTrade } from '../lib/gavin'
import { PriceAmount } from './PriceAmount'
import { DeliveryLinks } from './DeliveryLinks'
import { SellerDestinationCallout } from './SellerDestinationCallout'
import { sellerDestinationVisible } from '../lib/sellerDestination'
import { MeetupMap } from './MeetupMap'
import { LocationSearchInput } from './LocationSearchInput'
import { TradeConfirmModal } from './TradeConfirmModal'
import { DeliveryPhotoGallery, DeliveryPhotoPicker } from './DeliveryPhotos'
import { flakeWindowPhrase } from '../protocol/constants'
import { safeHandoffPhotos } from '../lib/deliveryPhoto'
import type { DeliveryHistoryEntry, HandoffMode, Role, TradeState } from '../types'

export interface TradeStepperActions {
  onSendOffer?: (draft: OfferDraft) => void
  /** The buyer says that a shipped item arrived. */
  onArrived?: () => void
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
  onRequestShippingAmend?: (extraSats: number, note: string) => void
  onAcceptSplit?: () => void
  onDeclineSplit?: () => void
  onCancelRequest?: (note?: string) => void
  onCancelApprove?: () => void
  onCancelDecline?: () => void
}

type ConfirmKind =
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
  | 'ship-amend'
  | 'cancel'
  | 'cancel-approve'
  | 'cancel-decline'

function modeLabel(mode: HandoffMode): string {
  return mode === 'ship' ? 'Delivery' : 'Meetup'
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
  offerBlocked = false,
  lockReady = true,
  payingToLock = false,
  escrowUnconfirmed = false,
  asking = null,
  schedule = null,
  advisedBond = 1,
  actions,
  finishedCard,
  onOfferDraftChange,
}: {
  trade: TradeState
  role: Role
  busy?: boolean
  demo?: boolean
  /** Hide the practice offer form when this trade cannot be sent as a live offer. */
  offerBlocked?: boolean
  lockReady?: boolean
  payingToLock?: boolean
  escrowUnconfirmed?: boolean
  /** The seller's own listing terms, to compare with the offer. */
  asking?: { priceSats: number; bondRatio: number } | null
  schedule?: TradeSchedule | null
  advisedBond?: number
  actions: TradeStepperActions
  /** Replaces the plain ending, for example to offer a withdrawal. */
  finishedCard?: ReactNode
  onOfferDraftChange?: (draft: { method: OfferDraft['method'] }) => void
}) {
  const step = currentUserStep(trade)
  const finished = isTradeFinished(trade)
  const total = trade.payoff.totalLocked
  const myLock = myLockAmount(trade, role)
  const myLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const theirsLocked = role === 'buyer' ? trade.sellerBoarded : trade.buyerBoarded
  const awaitingArrival =
    Boolean(trade.shipped && !trade.receivedAt) &&
    agreedHandoffMode(trade) === 'ship' &&
    listingFulfillment(trade.listing) !== 'digital'
  const listingDefault = agreedHandoffMode(trade)
  const submittedMode = trade.deliveryReady ? trade.deliveryMode ?? listingDefault : listingDefault
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [cancelNote, setCancelNote] = useState('')
  const [discountDraft, setDiscountDraft] = useState(String(Math.max(1, Math.min(trade.listing.priceSats - 1, 15000))))
  const [adjustDirection, setAdjustDirection] = useState<'seller' | 'buyer'>('seller')
  const [adjustDraft, setAdjustDraft] = useState(String(Math.max(1, Math.min(trade.payoff.buyerBond, 1000))))
  // Follow the agreed mode until the buyer picks another one. This component stays mounted from the offer on.
  const [buyerMode, setDeliveryMode] = useState<HandoffMode | null>(null)
  const deliveryMode = buyerMode ?? submittedMode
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
  const [problemOpen, setProblemOpen] = useState(false)
  const [shipExtraDraft, setShipExtraDraft] = useState('1000')
  const [shipNoteDraft, setShipNoteDraft] = useState('')
  const parsedDiscount = /^\d+$/.test(discountDraft.trim()) ? Number(discountDraft.trim()) : null
  const discountValid = parsedDiscount !== null && isValidPartialDelta(trade.listing.priceSats, parsedDiscount)
  const parsedAdjust = /^\d+$/.test(adjustDraft.trim()) ? Number(adjustDraft.trim()) : null
  const topUpAllowed = sellerTopUpAllowed(trade)
  const liveAdjust = !demo
  const adjustSplit =
    parsedAdjust !== null && parsedAdjust >= 1
      ? adjustDirection === 'seller'
        ? splitFromSellerExtra(trade, parsedAdjust)
        : splitFromDiscount(trade, parsedAdjust)
      : null
  const adjustError =
    adjustSplit &&
    (adjustDirection === 'seller'
      ? parsedAdjust !== null && parsedAdjust <= trade.payoff.buyerBond && topUpAllowed
      : parsedAdjust !== null && isValidPartialDelta(trade.listing.priceSats, parsedAdjust))
      ? splitPayoutError(trade.listing.priceSats, trade.listing.bondRatio, adjustSplit.buyerSats, adjustSplit.sellerSats, {
          live: liveAdjust,
        })
      : adjustDirection === 'seller' && !topUpAllowed
        ? 'A seller top-up can settle only after the buyer confirms receipt.'
        : null
  const adjustValid = Boolean(
    adjustSplit &&
      !adjustError &&
      isValidSplitPayout(trade.listing.priceSats, trade.listing.bondRatio, adjustSplit.buyerSats, adjustSplit.sellerSats, {
        live: liveAdjust,
      }) &&
      (adjustDirection === 'seller'
        ? parsedAdjust !== null && parsedAdjust <= trade.payoff.buyerBond && topUpAllowed
        : parsedAdjust !== null && isValidPartialDelta(trade.listing.priceSats, parsedAdjust)),
  )
  const turn = whoseTurnLabel(trade, role)
  const pendingMine = Boolean(
    (trade.cancelRequest && trade.cancelRequest.from === role) || (trade.splitRequest && trade.splitRequest.from === role),
  )
  const pendingTheirsCancel = Boolean(trade.cancelRequest && trade.cancelRequest.from !== role)
  const pendingTheirsSplit = Boolean(trade.splitRequest && trade.splitRequest.from !== role)
  const pendingAmend = Boolean(trade.splitRequest?.amendRelease)
  const parsedShipExtra = /^\d+$/.test(shipExtraDraft.trim()) ? Number(shipExtraDraft.trim()) : null
  const shipAmendSplit =
    parsedShipExtra !== null ? splitFromSellerExtra(trade, parsedShipExtra) : null
  const shipAmendError =
    parsedShipExtra === null
      ? 'Enter extra shipping in whole sats'
      : shippingExtraError(trade, parsedShipExtra, { live: !demo })
  const lockedSats = tradeHasLockedSats(trade)
  const depositsLocked = trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled'
  const cancelNoteText = trade.cancelRequest?.note?.trim() ?? ''
  const other = otherRole(role)
  const theirName = partyHandle(trade, other)
  const myLud16 = partyLud16(trade, role)
  const delta = discountDeltaFromSplit(trade)
  const sellerExtra = extraToSellerFromSplit(trade)
  const exitLabel = lockedSats ? 'Ask for a full refund' : 'Exit trade'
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
        body: `Seller gets ${formatAmount(trade.payoff.happy.seller)}. Buyer gets ${formatAmount(trade.payoff.happy.buyer)} back.`,
        back: '/trades',
        backLabel: 'Back to Your Trades',
      }
    }
    if (trade.stage === 'partial') {
      const split = agreedSplitPayout(trade)
      const buyer = split?.buyer ?? trade.payoff.partial?.buyer ?? trade.splitRequest?.buyerSats ?? 0
      const seller = split?.seller ?? trade.payoff.partial?.seller ?? 0
      return {
        title: 'Trade complete',
        body: `Buyer gets ${formatAmount(buyer)}. Seller gets ${formatAmount(seller)}.`,
        back: '/trades',
        backLabel: 'Back to Your Trades',
      }
    }
    if (finished) {
      const refunded =
        trade.stage === 'canceled' &&
        (tradeEscrowCommitted(trade) || Boolean(trade.settleArkTxid) || trade.settlementAction === 'cancel')
      if (refunded) {
        const settlement = trade.settleArkTxid ? ` Settlement ${trade.settleArkTxid}.` : ''
        return {
          title: 'Trade canceled by mutual agreement',
          body: `All locked deposits were returned to each side's wallet: ${formatAmount(trade.payoff.cancel.buyer)} to the buyer and ${formatAmount(trade.payoff.cancel.seller)} to the seller.${settlement}`,
          back: '/trades',
          backLabel: 'Back to Your Trades',
        }
      }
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

  function runConfirm() {
    if (!confirm) return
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
    if (confirm === 'split' && adjustValid && adjustSplit) {
      actions.onProposeSplit?.(adjustSplit.buyerSats, adjustSplit.sellerSats)
    }
    if (confirm === 'accept-split') actions.onAcceptSplit?.()
    if (confirm === 'decline-split') actions.onDeclineSplit?.()
    if (confirm === 'ship-amend' && parsedShipExtra !== null && !shipAmendError) {
      actions.onRequestShippingAmend?.(parsedShipExtra, trimShippingAmendNote(shipNoteDraft))
    }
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
        {finishedCard ?? <h2 className="whose-turn">{endedCopy.title}</h2>}
        <p>{endedCopy.body}</p>
        {trade.deliveryReady || deliveryHistoryOf(trade).length ? (
          <div className="stack">
            <p>Delivery details on record</p>
            <DeliveryHistory trade={trade} />
          </div>
        ) : null}
        {trade.handoffDetails && trade.shipped && !deliveryHistoryOf(trade).some((entry) => entry.details === trade.handoffDetails) ? (
          <p className="delivery-note">{trade.handoffDetails}</p>
        ) : null}
        <DeliveryPhotoGallery photos={trade.handoffPhotos} />
        {demo && isGavinTrade(trade) ? null : (
          <Link className="primary tap" to={endedCopy.back}>
            {endedCopy.backLabel}
          </Link>
        )}
      </article>
    )
  }

  const confirmTitle =
    confirm === 'accept'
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
                    ? 'Pay the seller?'
                    : confirm === 'discount'
                      ? 'Ask for a lower price?'
                        : confirm === 'split'
                        ? 'Adjust payout (shipping, tip, or partial refund)?'
                          : confirm === 'accept-split'
                          ? pendingAmend
                            ? 'Approve extra shipping?'
                            : delta
                            ? `Approve the ${formatAmount(delta)} discount and release?`
                            : sellerExtra
                              ? `Approve and release all funds (+${formatSats(sellerExtra)} to seller)?`
                              : 'Approve this payout adjustment and settle?'
                          : confirm === 'ship-amend'
                            ? 'Ask for extra shipping?'
                          : confirm === 'decline-split'
                            ? 'Decline this split?'
                            : confirm === 'cancel'
                              ? lockedSats
                                ? 'Ask for a full refund?'
                                : 'Exit this trade?'
                              : confirm === 'cancel-approve'
                                ? 'Agree and refund everyone?'
                                : confirm === 'cancel-decline'
                                  ? trade.cancelRequest?.from === role
                                    ? 'Withdraw this cancel request?'
                                    : 'Keep this trade going?'
                                  : 'Confirm'

  const confirmLabel =
    confirm === 'accept'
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
                    ? 'Confirm payment'
                    : confirm === 'discount'
                      ? 'Confirm request'
                      : confirm === 'split'
                        ? 'Confirm payout adjustment'
                          : confirm === 'accept-split'
                          ? pendingAmend
                            ? 'Confirm extra shipping'
                            : 'Confirm approve split'
                          : confirm === 'ship-amend'
                            ? 'Confirm extra shipping request'
                          : confirm === 'decline-split'
                            ? 'Confirm decline split'
                            : confirm === 'cancel'
                              ? lockedSats
                                ? 'Confirm refund request'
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

  // The buyer already said where to meet, so these are extras on a meetup and needed on a delivery.
  const handoffFields = (
    <>
      <label>
        How you hand it over
        <select value={handoffMode} onChange={(event) => setSellerMode(event.target.value as HandoffMode)}>
          <option value="ship">Delivery</option>
          <option value="meetup">Meetup or pickup</option>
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
    </>
  )

  return (
    <div className="trade-stepper">
      <article className="panel trade-step trade-next-step active" data-step={step} data-expanded="true" data-next-step="true">
        <div className="next-step-you">
          {trade.proposalRejection ? (
            <p className="proposal-banner proposal-rejected" role="status" data-proposal-rejection="true">
              {proposalRejectionCopy(trade.proposalRejection.reason, trade.proposalRejection.notAccepted)}
            </p>
          ) : null}
          {trade.peerNeedsUpdate ? (
            <p className="proposal-banner" role="status">
              {trade.peerNeedsUpdate}
            </p>
          ) : null}
          {pendingTheirsSplit && trade.splitRequest ? (
            <div className="proposal-banner" role="alert" data-incoming-proposal="true">
              <p className="proposal-banner-kicker">Needs your answer</p>
              {trade.splitRequest.amendRelease ? (
                <p>
                  Seller gets {formatAmount(trade.splitRequest.sellerSats)} at release instead of{' '}
                  {formatAmount(trade.payoff.happy.seller)}.
                </p>
              ) : (
                <p>
                  The {otherRole(role)} sent a payout request. Buyer gets {formatAmount(trade.splitRequest.buyerSats)} ·
                  seller gets {formatAmount(trade.splitRequest.sellerSats)}.
                </p>
              )}
              {trade.splitRequest.note ? <p>Note: {trade.splitRequest.note}</p> : null}
              {trade.splitRequest.amendRelease ? (
                <p>Approving changes the release split. No sats move until the later release.</p>
              ) : (
                <p>This request needs your answer on this screen.</p>
              )}
              <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('accept-split')}>
                {trade.splitRequest.amendRelease
                  ? 'Approve extra shipping'
                  : delta
                    ? `Approve ${formatAmount(delta)} discount & release`
                    : sellerExtra
                      ? `Approve and release all funds (+${formatSats(sellerExtra)} to seller)`
                      : 'Accept'}
              </button>
              <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('decline-split')}>
                Decline
              </button>
            </div>
          ) : null}
          {pendingTheirsCancel ? (
            <div className="proposal-banner" role="alert" data-incoming-proposal="true">
              <p className="proposal-banner-kicker">Needs your answer</p>
              <p>The {otherRole(role)} asks to cancel and refund everyone.</p>
            </div>
          ) : null}
          {trade.agreedReleaseSplit && !isTradeFinished(trade) ? (
            <p className="proposal-banner" role="status" data-agreed-amendment="true">
              Seller gets {formatAmount(trade.agreedReleaseSplit.sellerSats)} at release instead of{' '}
              {formatAmount(trade.payoff.happy.seller)}. Funds stay locked until release.
            </p>
          ) : null}
          <h2 className="whose-turn">{turn}</h2>
          <WaitingOnPhone show={waitingOnRole(trade, role) === otherRole(role)} />
          {schedule && !pendingMine && !pendingTheirsCancel && !pendingTheirsSplit ? (
            <StepSchedule schedule={schedule} role={role} />
          ) : null}

          {sellerDestinationVisible(trade, role) ? <SellerDestinationCallout trade={trade} /> : null}

          {step === 1 && trade.stage === 'idle' && role === 'buyer' && !offerBlocked ? (
            <OfferBuilder
              listing={trade.listing}
              advisedBond={advisedBond}
              busy={busy}
              onSend={(draft) => actions.onSendOffer?.(draft)}
              onDraftChange={onOfferDraftChange}
            />
          ) : null}
          {step === 1 && trade.stage === 'idle' && role === 'buyer' && offerBlocked ? (
            <p className="muted">Open the live listing and switch to Live mode to send a real offer.</p>
          ) : null}
          {step === 1 && trade.stage === 'offered' ? (
            <>
              {role === 'buyer' ? (
                <p className="muted">They have 24 hours to reply. You have locked nothing, so you can keep shopping.</p>
              ) : null}
              {role === 'buyer' && !demo ? <NotifyPrompt waitingFor="the seller replies" /> : null}
              <OfferReview trade={trade} asking={role === 'seller' ? asking : null} />
              {role === 'seller' ? <DeadlineNote listing={trade.listing} /> : null}
            </>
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

          {step === 2 ? (
            <p className="muted">
              {theirsLocked
                ? `The ${other} has locked their deposit.`
                : myLocked
                  ? `The ${other} has ${flakeWindowPhrase()} from accepting to lock. If they do not, your sats stay with you.`
                  : `The ${other} locks ${formatAmount(theirLockAmount(trade, role))} too.`}
            </p>
          ) : null}
          {step === 2 && myLocked && !theirsLocked && !demo ? <NotifyPrompt waitingFor={`the ${other} locks`} /> : null}
          {step === 2 && !myLocked && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
            <>
              {payingToLock ? (
                <p>Pay the invoice above. Your deposit locks when the payment arrives.</p>
              ) : (
                <button type="button" className="primary tap" disabled={busy} onClick={() => setConfirm('lock')}>
                  {busy ? 'Locking…' : `${lockReady ? 'Lock' : 'Pay and lock'} ${formatSatsWithUsd(myLock)}`}
                </button>
              )}
              <CashAppHint />
            </>
          ) : null}

          {showBuyerDeliveryForm ? (
            <div className="stack next-step-form">
              {trade.deliveryReady && !editingDelivery ? (
                <>
                  <p>The seller has your details. You can change them until the item is on its way.</p>
                  <DeliveryHistory trade={trade} />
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
                  <p>
                    {deliveryMode === 'ship'
                      ? 'Only the seller can read this.'
                      : 'Suggest a public place and a time, or agree on it in chat.'}
                  </p>
                  <label>
                    How you get it
                    <select value={deliveryMode} onChange={(event) => setDeliveryMode(event.target.value as HandoffMode)}>
                      <option value="ship">Delivery</option>
                      <option value="meetup">Meetup or pickup</option>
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
                  <details className="plain-details">
                    <summary>Add an exact pin (optional)</summary>
                    <div className="stack">
                  <p className="muted">The pin stays private in this trade. It is never posted on the public listing.</p>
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
                    </div>
                  </details>
                  <button
                    type="button"
                    className={deliveryMode === 'ship' ? 'primary tap' : 'ghost tap'}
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
                deliveryHistoryOf(trade).length > 1 ? (
                  <details className="next-step-delivery">
                    <summary>Previous delivery updates</summary>
                    <DeliveryHistory trade={trade} />
                  </details>
                ) : null
              ) : (
                <p>
                  {listingDefault === 'ship'
                    ? 'You can ask for it in chat.'
                    : 'Agree on a place and a time in chat.'}
                </p>
              )}
              {handoffMode === 'meetup' && trade.deliveryReady ? (
                <details className="plain-details">
                  <summary>Add a note or photos</summary>
                  <div className="stack">{handoffFields}</div>
                </details>
              ) : (
                handoffFields
              )}
              <button type="button" className={trade.shipped ? 'ghost tap' : 'primary tap'} disabled={busy} onClick={() => setConfirm('handoff')}>
                {trade.shipped
                  ? handoffMode === 'ship'
                    ? 'Update shipping photos or note'
                    : 'Update handoff photos or note'
                  : handoffMode === 'ship'
                    ? 'I shipped it'
                    : 'I handed it over'}
              </button>
            </div>
          ) : null}

          {(step === 3 || step === 4) &&
          (trade.deliveryReady || deliveryHistoryOf(trade).length) &&
          trade.shipped &&
          !sellerDestinationVisible(trade, role) ? (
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
                <p>Confirming the locked escrow. You can pay the seller after that.</p>
              ) : (
                <>
                  {awaitingArrival ? (
                    <button type="button" className="primary tap" disabled={busy} onClick={() => actions.onArrived?.()}>
                      It arrived
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={awaitingArrival || (!trade.shipped && listingDefault === 'ship') ? 'ghost tap' : 'primary tap'}
                    disabled={busy}
                    onClick={() => setConfirm('release')}
                  >
                    {busy ? 'Paying the seller…' : 'I have it, pay the seller'}
                  </button>
                  <p className="payout-preview">
                    {formatAmount(trade.payoff.happy.seller)} to {theirName} · {formatAmount(trade.payoff.happy.buyer)} back to{' '}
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
                  Proposed {formatAmount(delta)} partial refund. Both deposits still return in full if the other
                  person agrees.
                </p>
                {refundLedgers(delta)}
              </>
            ) : (
              <>
                <p className="payout-adjust-delta">
                  {payoutAdjustmentCopy(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}
                </p>
                <p>
                  Buyer gets {formatAmount(trade.splitRequest.buyerSats)} · seller gets{' '}
                  {formatAmount(trade.splitRequest.sellerSats)}.
                </p>
              </>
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

          {role === 'seller' && shippingAmendAllowed(trade) && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
            <div className="stack" data-shipping-amend="true">
              <p>Ask the buyer to add extra shipping before you ship. Approval does not release funds.</p>
              <label>
                Extra shipping (sats)
                <input
                  inputMode="numeric"
                  value={shipExtraDraft}
                  onChange={(event) => setShipExtraDraft(event.target.value)}
                />
              </label>
              <label>
                Short note
                <input
                  value={shipNoteDraft}
                  maxLength={140}
                  onChange={(event) => setShipNoteDraft(event.target.value)}
                  placeholder="Postage was higher than quoted"
                />
              </label>
              {shipAmendError ? <p className="error">{shipAmendError}</p> : null}
              {shipAmendSplit && !shipAmendError ? (
                <p>
                  Seller gets {formatAmount(shipAmendSplit.sellerSats)} at release instead of{' '}
                  {formatAmount(trade.payoff.happy.seller)}.
                </p>
              ) : null}
              <button
                type="button"
                className="primary tap"
                disabled={busy || Boolean(shipAmendError) || parsedShipExtra === null}
                onClick={() => {
                  if (parsedShipExtra === null) return
                  setConfirm('ship-amend')
                }}
              >
                Request extra shipping
              </button>
            </div>
          ) : null}

          {pendingTheirsSplit && trade.splitRequest && !trade.splitRequest.amendRelease ? (
            <div className="stack">
              {delta ? (
                <>
                  <p>
                    Proposed {formatAmount(delta)} partial refund. Both deposits still return in full if you agree.
                  </p>
                  {refundLedgers(delta)}
                </>
              ) : (
                <>
                  <p className="payout-adjust-delta">
                    {payoutAdjustmentCopy(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}
                  </p>
                  <p>
                    Buyer gets {formatAmount(trade.splitRequest.buyerSats)} · seller gets{' '}
                    {formatAmount(trade.splitRequest.sellerSats)}.
                  </p>
                  <p className="payout-preview">{payoutPreview(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}</p>
                </>
              )}
            </div>
          ) : null}

          {!pendingTheirsCancel && !pendingTheirsSplit && !pendingMine && trade.stage !== 'idle' && (lockedSats || step === 2) ? (
            <div className="trade-more-options" data-disclosure="trade-more-options">
              <button
                type="button"
                className="ghost tap trade-problem-toggle"
                aria-expanded={problemOpen}
                aria-controls="trade-problem-actions"
                disabled={busy}
                onClick={() => setProblemOpen((open) => !open)}
              >
                <span>{lockedSats ? 'Something is wrong' : 'Leave this trade'}</span>
                <span className="trade-problem-chevron" aria-hidden="true">
                  {problemOpen ? '▴' : '▾'}
                </span>
              </button>
              {problemOpen ? (
                <div id="trade-problem-actions" className="next-step-links">
                  {depositsLocked && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                    <button
                      type="button"
                      className="quiet-link tap"
                      disabled={busy}
                      onClick={() => {
                        setAdjustDirection(topUpAllowed ? 'seller' : 'buyer')
                        setConfirm('split')
                      }}
                    >
                      Adjust payout (shipping, tip, or partial refund)
                    </button>
                  ) : null}
                  {lockedSats && (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') ? (
                    <button
                      type="button"
                      className="quiet-link tap"
                      disabled={busy}
                      onClick={() => {
                        setConfirm('discount')
                      }}
                    >
                      Ask for a lower price
                    </button>
                  ) : null}
                  <button type="button" className="quiet-link tap" disabled={busy} onClick={() => setConfirm('cancel')}>
                    {exitLabel}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

      </article>

      {demo && !isGavinTrade(trade) ? <p className="muted trade-demo-note">Practice uses this same screen. Switch roles above to play the other side.</p> : null}

      {confirm ? (
        <TradeConfirmModal
          title={confirmTitle}
          confirmLabel={confirmLabel}
          busy={busy}
          danger={confirm === 'decline' || confirm === 'withdraw' || confirm === 'cancel' || confirm === 'cancel-approve'}
          confirmDisabled={(confirm === 'discount' && !discountValid) || (confirm === 'split' && !adjustValid)}
          onCancel={closeConfirm}
          onConfirm={runConfirm}
        >
          {confirm === 'accept' ? (
            <>
              <p>Accepting starts the {flakeWindowPhrase()} lock window. Both sides must lock deposits or the trade ends and nothing moves.</p>
              <p>No sats move until you lock {formatAmount(trade.payoff.sellerBond)}.</p>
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
              <dl className="money-lines">
                <div>
                  <dt>
                    Seller gets
                    <span className="muted">The price and their own deposit</span>
                  </dt>
                  <dd><PriceAmount sats={trade.payoff.happy.seller} both /></dd>
                </div>
                <div>
                  <dt>
                    You get back
                    <span className="muted">To your BFire wallet. Withdraw it to {myLud16 || 'your Lightning Address'}.</span>
                  </dt>
                  <dd><PriceAmount sats={trade.payoff.happy.buyer} both /></dd>
                </div>
              </dl>
              <p>This is final. Check the item first.</p>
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
              <p>Adjust the locked payout for shipping, a fee, a tip, or a partial refund. The two amounts always add up to {formatAmount(total)}.</p>
              <div className="bond-picker" role="group" aria-label="Payout adjustment direction">
                {topUpAllowed ? (
                  <button
                    type="button"
                    className={adjustDirection === 'seller' ? 'pick on' : 'pick'}
                    aria-pressed={adjustDirection === 'seller'}
                    onClick={() => setAdjustDirection('seller')}
                  >
                    Add to seller
                  </button>
                ) : null}
                <button
                  type="button"
                  className={adjustDirection === 'buyer' ? 'pick on' : 'pick'}
                  aria-pressed={adjustDirection === 'buyer'}
                  onClick={() => setAdjustDirection('buyer')}
                >
                  Refund buyer
                </button>
              </div>
              {!topUpAllowed ? (
                <p className="muted">A seller top-up can settle only after the buyer confirms receipt. You can still refund the buyer now.</p>
              ) : null}
              <label>
                {adjustDirection === 'seller' ? 'Extra to seller (sats)' : 'Refund to buyer (sats)'}
                <input
                  inputMode="numeric"
                  aria-label={adjustDirection === 'seller' ? 'Extra to seller (sats)' : 'Refund to buyer (sats)'}
                  value={adjustDraft}
                  onChange={(event) => setAdjustDraft(event.target.value.replace(/[^\d]/g, ''))}
                />
              </label>
              {adjustValid && adjustSplit ? (
                <>
                  <p className="payout-adjust-delta">{payoutAdjustmentCopy(trade, adjustSplit.buyerSats, adjustSplit.sellerSats)}</p>
                  <p className="payout-preview">{payoutPreview(trade, adjustSplit.buyerSats, adjustSplit.sellerSats)}</p>
                  <p>
                    Buyer gets {formatAmount(adjustSplit.buyerSats)}. Seller gets {formatAmount(adjustSplit.sellerSats)}.
                  </p>
                </>
              ) : (
                <p className="error">
                  {adjustError ??
                    (adjustDirection === 'seller'
                      ? `Enter 1 to ${trade.payoff.buyerBond.toLocaleString()} sats from the buyer deposit.`
                      : `Enter a refund of at least 1 sat and less than the item price.`)}
                </p>
              )}
              <p>
                {adjustDirection === 'seller'
                  ? 'Approving this releases all locked funds, including the item payment.'
                  : 'This does not settle until the other person approves.'}
              </p>
            </>
          ) : null}
          {confirm === 'accept-split' && trade.splitRequest ? (
            trade.splitRequest.amendRelease ? (
              <>
                <p>
                  Seller gets {formatAmount(trade.splitRequest.sellerSats)} at release instead of{' '}
                  {formatAmount(trade.payoff.happy.seller)}.
                </p>
                <p>This only changes the later release split. No sats move now.</p>
              </>
            ) : (
              <>
                {delta ? (
                  refundLedgers(delta)
                ) : (
                  <>
                    <p className="payout-adjust-delta">
                      {payoutAdjustmentCopy(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}
                    </p>
                    <p>{payoutPreview(trade, trade.splitRequest.buyerSats, trade.splitRequest.sellerSats)}</p>
                  </>
                )}
                <p>
                  Buyer receives {formatAmount(trade.splitRequest.buyerSats)}, then should withdraw now to {partyLud16(trade, 'buyer') || 'their Lightning Address'}.
                  Seller receives {formatAmount(trade.splitRequest.sellerSats)}, then should withdraw now to {partyLud16(trade, 'seller') || 'their Lightning Address'}.
                </p>
                <p>This settle is final.</p>
              </>
            )
          ) : null}
          {confirm === 'decline-split' ? <p>The trade stays open at the original price. No sats move.</p> : null}
          {confirm === 'cancel' ? (
            <>
              {lockedSats ? (
                <>
                  <p>
                    Ask {theirName} to cancel. If they agree, {formatAmount(trade.payoff.cancel.buyer)} returns to the
                    buyer's embedded BFire wallet and {formatAmount(trade.payoff.cancel.seller)} returns to the seller's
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
                Refund everyone: {formatAmount(trade.payoff.cancel.buyer)} to the buyer's embedded BFire wallet and{' '}
                {formatAmount(trade.payoff.cancel.seller)} to the seller's embedded BFire wallet. Each person should withdraw now to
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
