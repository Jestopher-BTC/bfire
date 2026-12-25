import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatSats, formatWhen } from '../lib/format'
import {
  TRADE_STEPS,
  currentUserStep,
  defaultHandoffMode,
  isTradeFinished,
  tradeHasLockedSats,
  whoseTurnLabel,
} from '../lib/tradeGuide'
import { TRADE_CANCEL_NOTE_MAX_LEN, trimCancelNote } from '../protocol/tradeReducer'
import { parseWhat3Words } from '../lib/what3words'
import { listingApproxPoint } from '../lib/listingLocation'
import { DeliveryLinks } from './DeliveryLinks'
import { ForfeitBeneficiary } from './ForfeitBeneficiary'
import { MeetupMap } from './MeetupMap'
import type { DeliveryHistoryEntry, HandoffMode, Role, TradeState } from '../types'

export interface TradeStepperActions {
  onSendOffer?: () => void
  onAccept?: () => void
  onDecline?: () => void
  onWithdraw?: () => void
  onLock?: () => void
  onDeliveryInfo?: (
    mode: HandoffMode,
    details: string,
    extra?: { lat?: number; lng?: number; what3words?: string },
  ) => void
  onHandoff?: (mode: HandoffMode, details: string) => void
  onRelease?: () => void
  onProposeSplit?: (buyerSats: number, sellerSats: number) => void
  onAcceptSplit?: () => void
  onDeclineSplit?: () => void
  onCancelRequest?: (note?: string) => void
  onCancelApprove?: () => void
  onCancelDecline?: () => void
}

function modeLabel(mode: HandoffMode): string {
  return mode === 'ship' ? 'Ship' : 'Meetup'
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
          {history.length > 1 ? 'Latest' : 'Recorded'} {formatWhen(latest.createdAt)}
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
                    {label} · Updated {formatWhen(entry.createdAt)} · {modeLabel(entry.mode)}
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
  actions,
}: {
  trade: TradeState
  role: Role
  busy?: boolean
  demo?: boolean
  actions: TradeStepperActions
}) {
  const step = currentUserStep(trade)
  const finished = isTradeFinished(trade)
  const total = trade.payoff.totalLocked
  const myLock = role === 'buyer' ? trade.payoff.buyerLock : trade.payoff.sellerBond
  const myLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const listingDefault = defaultHandoffMode(trade.listing)
  const submittedMode = trade.deliveryReady ? trade.deliveryMode ?? listingDefault : listingDefault
  const [sheetOpen, setSheetOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelNote, setCancelNote] = useState('')
  const [deliveryMode, setDeliveryMode] = useState<HandoffMode>(submittedMode)
  const [deliveryDetails, setDeliveryDetails] = useState(trade.deliveryDetails ?? '')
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
  const [editingDelivery, setEditingDelivery] = useState(false)
  const defaultMine = role === 'buyer' ? trade.payoff.happy.buyer : trade.payoff.happy.seller
  const [mySplit, setMySplit] = useState(String(defaultMine))
  const parsedMine = /^\d+$/.test(mySplit.trim()) ? Number(mySplit.trim()) : null
  const theirSplit = parsedMine !== null ? total - parsedMine : null
  const theirSplitText = theirSplit !== null && theirSplit >= 0 ? String(theirSplit) : ''
  const splitValid = parsedMine !== null && theirSplit !== null && parsedMine >= 0 && theirSplit >= 0 && parsedMine + theirSplit === total
  const turn = whoseTurnLabel(trade, role)
  const pendingMine = Boolean(
    (trade.cancelRequest && trade.cancelRequest.from === role) || (trade.splitRequest && trade.splitRequest.from === role),
  )
  const pendingTheirsCancel = Boolean(trade.cancelRequest && trade.cancelRequest.from !== role)
  const pendingTheirsSplit = Boolean(trade.splitRequest && trade.splitRequest.from !== role)
  const lockedSats = tradeHasLockedSats(trade)
  const cancelNoteText = trade.cancelRequest?.note?.trim() ?? ''
  const exitLabel = step === 3 && role === 'seller' ? "Can't deliver / Cancel trade" : lockedSats ? 'Cancel trade' : 'Exit trade'

  function requestExit(note = '') {
    actions.onCancelRequest?.(lockedSats ? trimCancelNote(note) : '')
    setCancelOpen(false)
    setSheetOpen(false)
    setCancelNote('')
  }

  function startExit() {
    if (!lockedSats) {
      requestExit()
      return
    }
    setCancelOpen(true)
  }

  const endedCopy = useMemo(() => {
    if (trade.stage === 'closed') {
      return {
        title: 'Trade complete',
        body: `Seller gets ${formatSats(trade.payoff.happy.seller)}. Buyer gets ${formatSats(trade.payoff.happy.buyer)} back.`,
        back: '/trades',
        backLabel: 'Back to Your Trades',
      }
    }
    if (trade.stage === 'partial') {
      const buyer = trade.payoff.partial?.buyer ?? trade.splitRequest?.buyerSats ?? 0
      const seller = trade.payoff.partial?.seller ?? 0
      return {
        title: 'Trade complete',
        body: `Buyer gets ${formatSats(buyer)}. Seller gets ${formatSats(seller)}.`,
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
        <Link className="primary tap" to={endedCopy.back}>
          {endedCopy.backLabel}
        </Link>
      </article>
    )
  }

  function buyerSellerFromMine(mine: number): { buyerSats: number; sellerSats: number } {
    return role === 'buyer' ? { buyerSats: mine, sellerSats: total - mine } : { buyerSats: total - mine, sellerSats: mine }
  }

  return (
    <div className="trade-stepper stack">
      <ol className="progress" aria-label="Trade steps">
        {TRADE_STEPS.map((item) => (
          <li key={item.n} className={item.n < step ? 'done' : item.n === step ? 'now' : ''} data-expanded={item.n === step ? 'true' : 'false'}>
            <span>{item.n}</span>
            {item.label}
          </li>
        ))}
      </ol>

      {TRADE_STEPS.filter((item) => item.n === step).map((item) => {
        return (
          <article
            key={item.n}
            className="panel trade-step active"
            data-step={item.n}
            data-expanded="true"
          >
            <p className="kicker">
              Step {item.n} · {item.label}
            </p>
            <p className="whose-turn">{turn}</p>

            {item.n === 1 ? (
              <div className="stack">
                <ForfeitBeneficiary listing={trade.listing} />
                <p>Agree on this item first. The offer expires in 24 hours.</p>
                {trade.stage === 'idle' && role === 'buyer' ? (
                  <button type="button" className="primary tap" disabled={busy} onClick={actions.onSendOffer}>
                    Send offer
                  </button>
                ) : null}
                {trade.stage === 'offered' && role === 'seller' && !pendingTheirsCancel && !pendingMine ? (
                  <>
                    <button type="button" className="primary tap" disabled={busy} onClick={actions.onAccept}>
                      Accept
                    </button>
                    <button type="button" className="quiet-link tap" disabled={busy} onClick={actions.onDecline}>
                      Decline
                    </button>
                  </>
                ) : null}
                {trade.stage === 'offered' && role === 'buyer' ? (
                  <button type="button" className="quiet-link tap" disabled={busy} onClick={actions.onWithdraw}>
                    Withdraw offer
                  </button>
                ) : null}
                {trade.stage === 'idle' && role === 'seller' ? <p>Waiting on buyer to send an offer.</p> : null}
              </div>
            ) : null}

            {item.n === 2 ? (
              <div className="stack">
                <ForfeitBeneficiary listing={trade.listing} />
                <dl className="spec-grid">
                  <div>
                    <dt>Price</dt>
                    <dd>{formatSats(trade.listing.priceSats)}</dd>
                  </div>
                  <div>
                    <dt>Refundable deposit</dt>
                    <dd>{formatSats(role === 'buyer' ? trade.payoff.buyerBond : trade.payoff.sellerBond)}</dd>
                  </div>
                  <div>
                    <dt>Total to lock</dt>
                    <dd>{formatSats(myLock)}</dd>
                  </div>
                </dl>
                <p>Both must lock within 10 minutes of accepting, or the trade ends and nothing moves.</p>
                {!myLocked && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                  <button type="button" className="primary tap" disabled={busy} onClick={actions.onLock}>
                    Lock {formatSats(myLock)}
                  </button>
                ) : null}
              </div>
            ) : null}

            {item.n === 3 ? (
              <div className="stack">
                {trade.timeoutAt ? <p>Trade deadline: {new Date(trade.timeoutAt * 1000).toLocaleString()}</p> : null}
                {role === 'buyer' && !trade.shipped && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                  <>
                    {trade.deliveryReady && !editingDelivery ? (
                      <>
                        <p>
                          You asked for {modeLabel(trade.deliveryMode ?? listingDefault).toLowerCase()}.
                        </p>
                        <DeliveryHistory trade={trade} />
                        <p>Waiting on the seller to confirm shipment or handoff. You can update these details until then.</p>
                        <button
                          type="button"
                          className="ghost tap"
                          disabled={busy}
                          onClick={() => {
                            setDeliveryMode(trade.deliveryMode ?? listingDefault)
                            setDeliveryDetails(trade.deliveryDetails ?? '')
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
                        <p>Tell the seller how you want to receive the item. You can also agree in chat first.</p>
                        <label>
                          Ship or meetup
                          <select
                            value={deliveryMode}
                            onChange={(event) => setDeliveryMode(event.target.value as HandoffMode)}
                          >
                            <option value="ship">Ship</option>
                            <option value="meetup">Meetup</option>
                          </select>
                        </label>
                        <label>
                          {deliveryMode === 'ship' ? 'Shipping address and instructions' : 'Preferred meetup time and place'}
                          <textarea
                            rows={3}
                            value={deliveryDetails}
                            onChange={(event) => setDeliveryDetails(event.target.value)}
                            placeholder={
                              deliveryMode === 'ship'
                                ? 'Address, name, and any delivery notes'
                                : 'Day, time, and a public place to meet'
                            }
                          />
                        </label>
                        <p className="muted">Optional exact pin or what3words stays private in this trade. It is never posted on the public listing.</p>
                        <MeetupMap
                          center={
                            pin
                              ? { lat: pin.lat, lon: pin.lng }
                              : listingApproxPoint(trade.listing) ?? { lat: 37.77, lon: -122.42 }
                          }
                          pin={pin}
                          onPick={(lat, lng) => setPin({ lat, lng })}
                          height={200}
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
                          className="primary tap"
                          disabled={busy || !deliveryDetails.trim() || wordsInvalid}
                          onClick={() => {
                            actions.onDeliveryInfo?.(deliveryMode, deliveryDetails.trim(), {
                              ...(pin ? { lat: pin.lat, lng: pin.lng } : {}),
                              ...(parsedWords ? { what3words: parsedWords.display } : {}),
                            })
                            setEditingDelivery(false)
                          }}
                        >
                          {trade.deliveryReady ? 'Save delivery details' : 'Send delivery details'}
                        </button>
                      </>
                    )}
                  </>
                ) : null}
                {role === 'seller' && !trade.shipped && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                  <>
                    {trade.deliveryReady ? (
                      <>
                        <p>Buyer asked for {modeLabel(trade.deliveryMode ?? listingDefault).toLowerCase()}.</p>
                        <DeliveryHistory trade={trade} />
                      </>
                    ) : (
                      <p>Waiting for the buyer's delivery details. You can chat, or record what you already agreed.</p>
                    )}
                    <label>
                      Ship or meetup
                      <select value={handoffMode} onChange={(event) => setSellerMode(event.target.value as HandoffMode)}>
                        <option value="ship">Ship</option>
                        <option value="meetup">Meetup</option>
                      </select>
                    </label>
                    <label>
                      {handoffMode === 'ship' ? 'Tracking number or shipping note' : 'Confirmed meetup details'}
                      <textarea
                        rows={3}
                        value={handoffDetails}
                        onChange={(event) => setHandoffDetails(event.target.value)}
                        placeholder={
                          handoffMode === 'ship' ? 'Tracking number or shipping note' : 'Where and when you handed it off'
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="primary tap"
                      disabled={busy}
                      onClick={() =>
                        actions.onHandoff?.(
                          handoffMode,
                          handoffDetails.trim() || trade.deliveryDetails || '',
                        )
                      }
                    >
                      {handoffMode === 'ship' ? 'Confirm & mark shipped' : 'Confirm & mark handed off'}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}

            {item.n === 4 ? (
              <div className="stack">
                {trade.deliveryReady || deliveryHistoryOf(trade).length ? (
                  <>
                    <p>Buyer delivery details</p>
                    <DeliveryHistory trade={trade} />
                  </>
                ) : null}
                {trade.handoffDetails && trade.detailsReady ? (
                  <>
                    <p>Seller confirmed {modeLabel(trade.handoffMode).toLowerCase()}.</p>
                    <p className="delivery-note">{trade.handoffDetails}</p>
                  </>
                ) : null}
                {role === 'buyer' && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                  <button type="button" className="primary tap" disabled={busy} onClick={actions.onRelease}>
                    Release payment
                  </button>
                ) : null}
              </div>
            ) : null}

            {pendingTheirsCancel ? (
              <div className="stack">
                <p>The other person asked to cancel. Approving returns every locked sat.</p>
                {cancelNoteText ? <p className="cancel-note">Reason: {cancelNoteText}</p> : null}
                <button type="button" className="primary tap" disabled={busy} onClick={actions.onCancelApprove}>
                  Accept
                </button>
                <button type="button" className="quiet-link tap" disabled={busy} onClick={actions.onCancelDecline}>
                  Decline
                </button>
              </div>
            ) : null}

            {pendingMine && trade.splitRequest ? (
              <p>
                Proposed split: buyer gets {formatSats(trade.splitRequest.buyerSats)} · seller gets{' '}
                {formatSats(trade.splitRequest.sellerSats)}.
              </p>
            ) : null}

            {pendingMine && trade.cancelRequest ? (
              <div className="stack">
                <p>You asked to cancel. The other person can approve and everyone gets their sats back.</p>
                {cancelNoteText ? <p className="cancel-note">Reason: {cancelNoteText}</p> : null}
                <button type="button" className="quiet-link tap" disabled={busy} onClick={actions.onCancelDecline}>
                  Withdraw request
                </button>
              </div>
            ) : null}

            {pendingTheirsSplit && trade.splitRequest ? (
              <div className="stack">
                <p>
                  Proposed split: buyer gets {formatSats(trade.splitRequest.buyerSats)} · seller gets{' '}
                  {formatSats(trade.splitRequest.sellerSats)}.
                </p>
                <button type="button" className="primary tap" disabled={busy} onClick={actions.onAcceptSplit}>
                  Accept
                </button>
                <button type="button" className="quiet-link tap" disabled={busy} onClick={actions.onDeclineSplit}>
                  Decline
                </button>
              </div>
            ) : null}

            {!pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
              <div className="stack exit-actions">
                {cancelOpen ? (
                  <div className="stack cancel-panel">
                    <p>Ask to cancel. The other person can approve and everyone gets their sats back.</p>
                    <label>
                      Reason (optional)
                      <input
                        value={cancelNote}
                        maxLength={TRADE_CANCEL_NOTE_MAX_LEN}
                        onChange={(event) => setCancelNote(event.target.value)}
                        placeholder="Can't ship to that address"
                      />
                    </label>
                    <button
                      type="button"
                      className="ghost tap"
                      disabled={busy}
                      onClick={() => requestExit(cancelNote)}
                    >
                      Ask to cancel
                    </button>
                    <button type="button" className="quiet-link tap" onClick={() => setCancelOpen(false)}>
                      Keep going
                    </button>
                  </div>
                ) : (
                  <button type="button" className="quiet-link tap" disabled={busy} onClick={startExit}>
                    {exitLabel}
                  </button>
                )}
                <button type="button" className="quiet-link tap" onClick={() => setSheetOpen(true)}>
                  Something wrong?
                </button>
              </div>
            ) : null}
          </article>
        )
      })}

      {sheetOpen ? (
        <div className="trade-sheet" role="dialog" aria-label="Something wrong?">
          <article className="panel stack">
            <h2>Something wrong?</h2>
            {step >= 2 && (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') ? (
              <div className="stack">
                <p>Propose a free-form split. The two amounts always add up to {formatSats(total)}.</p>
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
                <button
                  type="button"
                  className="ghost tap"
                  disabled={!splitValid || busy}
                  onClick={() => {
                    if (!splitValid || parsedMine === null) return
                    const split = buyerSellerFromMine(parsedMine)
                    actions.onProposeSplit?.(split.buyerSats, split.sellerSats)
                    setSheetOpen(false)
                  }}
                >
                  Propose split
                </button>
              </div>
            ) : null}
            <div className="stack">
              <p>
                {lockedSats
                  ? 'Ask for a full refund. The other person can approve and everyone gets their sats back.'
                  : 'Exit now. No deposits are locked, so this ends the trade immediately.'}
              </p>
              {lockedSats ? (
                <label>
                  Reason (optional)
                  <input
                    value={cancelNote}
                    maxLength={TRADE_CANCEL_NOTE_MAX_LEN}
                    onChange={(event) => setCancelNote(event.target.value)}
                    placeholder="Can't ship to that address"
                    aria-label="Cancel reason"
                  />
                </label>
              ) : null}
              <button
                type="button"
                className="ghost tap"
                disabled={busy}
                onClick={() => requestExit(cancelNote)}
              >
                {lockedSats ? 'Ask for full refund' : 'Cancel'}
              </button>
            </div>
            <button type="button" className="quiet-link tap" onClick={() => setSheetOpen(false)}>
              Close
            </button>
          </article>
        </div>
      ) : null}

      {demo ? <p className="muted">Practice mode uses this same trade screen. Switch roles above to play the other side.</p> : null}
    </div>
  )
}

