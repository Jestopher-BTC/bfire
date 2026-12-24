import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatSats } from '../lib/format'
import {
  TRADE_STEPS,
  currentUserStep,
  isTradeFinished,
  whoseTurnLabel,
} from '../lib/tradeGuide'
import type { HandoffMode, Role, TradeState } from '../types'

export interface TradeStepperActions {
  onSendOffer?: () => void
  onAccept?: () => void
  onDecline?: () => void
  onWithdraw?: () => void
  onLock?: () => void
  onHandoff?: (mode: HandoffMode, details: string) => void
  onRelease?: () => void
  onProposeSplit?: (buyerSats: number, sellerSats: number) => void
  onAcceptSplit?: () => void
  onDeclineSplit?: () => void
  onCancelRequest?: () => void
  onCancelApprove?: () => void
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
  const [sheetOpen, setSheetOpen] = useState(false)
  const [handoffMode, setHandoffMode] = useState<HandoffMode>(trade.handoffMode)
  const [handoffDetails, setHandoffDetails] = useState('')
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

  const endedCopy = useMemo(() => {
    if (trade.stage === 'closed') {
      return {
        title: 'Trade complete',
        body: `Seller gets ${formatSats(trade.payoff.happy.seller)}. Buyer gets ${formatSats(trade.payoff.happy.buyer)} back.`,
        back: '/trades',
        backLabel: 'Back to My Trades',
      }
    }
    if (trade.stage === 'partial') {
      const buyer = trade.payoff.partial?.buyer ?? trade.splitRequest?.buyerSats ?? 0
      const seller = trade.payoff.partial?.seller ?? 0
      return {
        title: 'Trade complete',
        body: `Buyer gets ${formatSats(buyer)}. Seller gets ${formatSats(seller)}.`,
        back: '/trades',
        backLabel: 'Back to My Trades',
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
                {role === 'seller' && !trade.shipped && !pendingTheirsCancel && !pendingTheirsSplit && !pendingMine ? (
                  <>
                    <label>
                      Meetup or shipping
                      <select value={handoffMode} onChange={(event) => setHandoffMode(event.target.value as HandoffMode)}>
                        <option value="meetup">Meetup</option>
                        <option value="ship">Ship</option>
                      </select>
                    </label>
                    <label>
                      Handoff details
                      <textarea
                        rows={3}
                        value={handoffDetails}
                        onChange={(event) => setHandoffDetails(event.target.value)}
                        placeholder="Where to meet, or the shipping note"
                      />
                    </label>
                    <button
                      type="button"
                      className="primary tap"
                      disabled={busy}
                      onClick={() => actions.onHandoff?.(handoffMode, handoffDetails)}
                    >
                      Mark as handed off
                    </button>
                  </>
                ) : (
                  <>
                    {trade.handoffDetails && trade.detailsReady ? <p>{trade.handoffDetails}</p> : null}
                  </>
                )}
              </div>
            ) : null}

            {item.n === 4 ? (
              <div className="stack">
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
                <button type="button" className="primary tap" disabled={busy} onClick={actions.onCancelApprove}>
                  Accept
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
              <p>You asked to cancel. The other person can approve and everyone gets their sats back.</p>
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
              <button type="button" className="quiet-link tap" onClick={() => setSheetOpen(true)}>
                Something wrong?
              </button>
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
                {step === 1
                  ? 'Ask to cancel. Before deposits lock, the seller can approve in one tap.'
                  : 'Ask for a full refund. The other person can approve and everyone gets their sats back.'}
              </p>
              <button
                type="button"
                className="ghost tap"
                disabled={busy}
                onClick={() => {
                  actions.onCancelRequest?.()
                  setSheetOpen(false)
                }}
              >
                {step === 1 ? 'Cancel' : 'Ask for full refund'}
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

