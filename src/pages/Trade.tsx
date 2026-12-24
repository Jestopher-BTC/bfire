import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import {
  advanceClock,
  agreeMutualCancel,
  cancelBoarding,
  closeTrade,
  declineMutualCancel,
  flakeSweep,
  fulfill,
  fundInit,
  partialRefund,
  payBoard,
  proposeTrade,
  requestMutualCancel,
  rollover,
  timeoutForfeit,
  withdrawMutualCancel,
  type SandboxActors,
} from '../sandbox/engine'
import { formatSats } from '../lib/format'
import { currentUserStep, isTradeFinished, otherRole, roleLabel, TRADE_STEPS, waitingOnRole } from '../lib/tradeGuide'
import type { Role, StoredTrade, TradeState } from '../types'
import { randomId } from '../nostr/keys'

function depositsLocked(trade: TradeState): boolean {
  return Boolean(trade.escrow) && (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled')
}

function refundAmount(trade: TradeState, role: Role): number {
  if (depositsLocked(trade) || (trade.stage === 'canceled' && trade.escrow)) {
    const cancel = trade.payoff.cancel
    if (role === 'buyer') return cancel?.buyer ?? trade.payoff.buyerLock
    return cancel?.seller ?? trade.payoff.sellerBond
  }
  if (role === 'buyer') return trade.buyerBoarded ? trade.payoff.buyerLock : 0
  return trade.sellerBoarded ? trade.payoff.sellerBond : 0
}

export function TradePage() {
  const { id = '' } = useParams()
  const { trades, upsertTrade, setTrade } = useAppState()
  const stored = trades.find((item) => item.id === id)
  const [role, setRole] = useState<Role>(stored?.userRole ?? 'buyer')
  const [chatDraft, setChatDraft] = useState('')
  const [cancelNote, setCancelNote] = useState('')
  const [cancelFormOpen, setCancelFormOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!stored) return
    setTrade(stored.trade)
  }, [stored, setTrade])

  useEffect(() => {
    const next = trades.find((item) => item.id === id)
    if (next) setRole(next.userRole)
    setCancelFormOpen(false)
    setCancelNote('')
    // Reset the viewing role only when opening a different trade.
  }, [id])

  const trade = stored?.trade
  const step = trade ? currentUserStep(trade) : 1
  const waiting = trade ? waitingOnRole(trade, role) : null
  const locked = trade ? depositsLocked(trade) : false
  const cancelRequest = trade?.cancelRequest ?? null
  const other = otherRole(role)
  const myRefund = trade ? refundAmount(trade, role) : 0
  const theirRefund = trade ? refundAmount(trade, other) : 0
  const paidAnyone = Boolean(trade?.payouts.buyer || trade?.payouts.seller)

  const nextCopy = useMemo(() => {
    if (!trade) return { title: '', body: '', cta: '' }
    if (trade.stage === 'closed') {
      return {
        title: 'Trade complete',
        body: 'Seller got paid and both deposits went back to the Lightning Addresses.',
        cta: '',
      }
    }
    if (trade.stage === 'partial') {
      return {
        title: 'Partial refund sent',
        body: 'You both agreed on a partial refund. The rest of the payment followed that split.',
        cta: '',
      }
    }
    if (trade.stage === 'flake_swept') {
      return {
        title: 'Deposit returned',
        body: 'The other person did not fund in time, so your Bitcoin went back to your Lightning Address.',
        cta: '',
      }
    }
    if (trade.stage === 'canceled') {
      const paidAnyone = Boolean(trade.payouts.buyer || trade.payouts.seller)
      return {
        title: paidAnyone ? 'Canceled — Full Refund Sent' : 'Trade canceled',
        body: paidAnyone
          ? 'This trade closed cleanly. Everyone got 100% of their Bitcoin back, and nobody lost a deposit.'
          : 'This trade was canceled before any deposit was locked. Nothing was charged.',
        cta: '',
      }
    }
    if (trade.stage === 'forfeit') {
      return {
        title: 'Timer ran out',
        body: 'Neither side finished in time, so both deposits were donated. Nobody profits from walking away.',
        cta: '',
      }
    }
    if (cancelRequest && cancelRequest.from !== role) {
      return {
        title: 'Cancel request waiting',
        body: 'Review the cancel request at the top. If you agree, everyone gets a full refund.',
        cta: '',
      }
    }
    if (step === 1) {
      const paid = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
      if (!paid) {
        return {
          title: 'Your Next Step',
          body:
            role === 'buyer'
              ? `Pay ${formatSats(trade.payoff.buyerLock)}: item price ${formatSats(trade.payoff.priceSats)} + refundable deposit ${formatSats(trade.payoff.buyerBond)}.`
              : `Pay your refundable deposit of ${formatSats(trade.payoff.sellerBond)}.`,
          cta: 'Pay Invoice to Lock Deposit',
        }
      }
      return {
        title: 'Waiting on the other person',
        body: 'If the other person doesn’t fund within 10 minutes, your Bitcoin automatically returns to your Lightning Address.',
        cta: stored?.demo ? `Switch to ${waiting === 'seller' ? 'Seller' : 'Buyer'}` : '',
      }
    }
    if (step === 2) {
      return {
        title: 'Your Next Step',
        body: 'Both deposits are locked! Use the private chat below to share your shipping address or meetup spot.',
        cta: 'Details shared — continue',
      }
    }
    if (step === 3) {
      if (role === 'seller') {
        return {
          title: 'Your Next Step',
          body: 'Ship the item or meet up, then tap the button so the buyer knows it’s on the way.',
          cta: 'I’ve Shipped / Handed It Off',
        }
      }
      return {
        title: 'Waiting for your item',
        body: 'Waiting for your item to arrive. Don’t confirm until you have it in hand.',
        cta: stored?.demo ? 'Switch to Seller' : '',
      }
    }
    if (role === 'buyer') {
      return {
        title: 'Your Next Step',
        body: 'Seller gets paid and both deposits automatically return to your Lightning Addresses.',
        cta: 'I Got It — Release Payment',
      }
    }
    return {
      title: 'Waiting for the buyer',
      body: 'The buyer confirms once the item is in hand. Then you get paid and your deposit comes back.',
      cta: stored?.demo ? 'Switch to Buyer' : '',
    }
  }, [trade, role, step, stored?.demo, waiting, cancelRequest])

  if (!stored || !trade) {
    return (
      <section className="stack">
        <h1>Trade not found</h1>
        <Link className="primary tap" to="/trades">
          Back to My Trades
        </Link>
      </section>
    )
  }

  async function save(nextTrade: TradeState, extras?: Partial<StoredTrade>) {
    const next = { ...stored!, ...extras, trade: nextTrade }
    upsertTrade(next)
  }

  async function run(fn: (state: TradeState, actors: SandboxActors) => Promise<TradeState> | TradeState) {
    setBusy(true)
    setError('')
    try {
      const next = await fn(trade!, stored!.actors)
      await save(next)
      return next
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That step failed. Try again.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function lockIfReady(state: TradeState) {
    if (!(state.buyerBoarded && state.sellerBoarded)) return state
    if (state.stage === 'locked' || state.escrow) return state
    let next = state
    if (next.stage === 'boarded' || next.stage === 'boarding') {
      next = await proposeTrade(next, stored!.actors)
    }
    if (next.stage === 'proposed') {
      next = await fundInit(next, stored!.actors)
    }
    return next
  }

  async function onPrimary() {
    if (!trade) return
    if (waiting && stored.demo) {
      setRole(waiting)
      return
    }
    if (step === 1 && !(role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded)) {
      const paid = await run((state) => payBoard(state, role))
      if (!paid) return
      const lockedNext = await lockIfReady(paid)
      if (lockedNext !== paid) await save(lockedNext)
      return
    }
    if (step === 2) {
      await save({ ...trade, detailsReady: true })
      return
    }
    if (step === 3 && role === 'seller') {
      const handed = await run((state, actors) => fulfill(state, actors, trade.handoffMode, trade.handoffDetails))
      if (handed) await save({ ...handed, shipped: true, detailsReady: true })
      return
    }
    if (step === 4 && role === 'buyer') {
      await run((state, actors) => closeTrade(state, actors))
    }
  }

  function sendChat() {
    const text = chatDraft.trim()
    if (!text || !trade) return
    const chat = [...(trade.chat ?? []), { id: randomId('chat'), from: role, text, createdAt: Math.floor(Date.now() / 1000) }]
    void save({ ...trade, chat })
    setChatDraft('')
  }

  async function saveWithChat(next: TradeState, text: string) {
    const chat = [...(next.chat ?? []), { id: randomId('chat'), from: role, text, createdAt: Math.floor(Date.now() / 1000) }]
    await save({ ...next, chat })
  }

  async function sendCancelRequest() {
    const note = cancelNote.trim()
    const next = await run((state, actors) => requestMutualCancel(state, actors, role, note))
    if (!next) return
    const chatText = note
      ? `Asked to cancel this trade with a full refund. ${note}`
      : 'Asked to cancel this trade with a full refund.'
    await saveWithChat(next, chatText)
    setCancelFormOpen(false)
    setCancelNote('')
  }

  const invoice = role === 'buyer' ? trade.invoices.buyer : trade.invoices.seller
  const myPaid = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const finished = isTradeFinished(trade)
  const showBoardingCancel = step === 1 && !finished
  const showMutualCancel = locked && !finished
  const requesterWaiting = Boolean(cancelRequest && cancelRequest.from === role)
  const counterpartyAsked = Boolean(cancelRequest && cancelRequest.from !== role)

  return (
    <section className="stack">
      <p className="kicker">
        {stored.demo ? 'Step-by-Step Demo' : 'Trade'}
        {trade.stage === 'canceled' ? ' · Canceled' : ` · Step ${step} of 4`}
      </p>
      <h1>{trade.listing.title}</h1>

      {stored.demo ? (
        <div className="role-switch" role="group" aria-label="Viewing as">
          <span className="muted">Viewing as:</span>
          <button type="button" className={role === 'buyer' ? 'chip on tap' : 'chip tap'} onClick={() => setRole('buyer')}>
            Buyer
          </button>
          <button type="button" className={role === 'seller' ? 'chip on tap' : 'chip tap'} onClick={() => setRole('seller')}>
            Seller
          </button>
        </div>
      ) : (
        <p className="muted">You are the {role}.</p>
      )}

      {counterpartyAsked && cancelRequest ? (
        <article className="panel cancel-banner" role="status">
          <p className="kicker">Cancel request</p>
          <h2>{roleLabel(cancelRequest.from)} wants to cancel this trade</h2>
          {cancelRequest.note ? <p className="cancel-note">“{cancelRequest.note}”</p> : null}
          <p>
            If you agree, the trade closes cleanly—you get your full {formatSats(myRefund)} back and they get their full{' '}
            {formatSats(theirRefund)} back. Nobody loses a deposit.
          </p>
          {stored.demo ? (
            <p className="muted">Demo tip: you are viewing as {roleLabel(role)}. Tap agree to refund both sides.</p>
          ) : null}
          <div className="hero-actions">
            <button
              type="button"
              className="primary tap"
              disabled={busy}
              onClick={() => void run((state, actors) => agreeMutualCancel(state, actors, role))}
            >
              Agree & Refund Everyone
            </button>
            <button
              type="button"
              className="ghost tap"
              disabled={busy}
              onClick={() =>
                void run(async (state, actors) => {
                  const next = await declineMutualCancel(state, actors, role)
                  const chat = [
                    ...(next.chat ?? []),
                    {
                      id: randomId('chat'),
                      from: role,
                      text: 'Chose to keep the trade going.',
                      createdAt: Math.floor(Date.now() / 1000),
                    },
                  ]
                  return { ...next, chat }
                })
              }
            >
              Keep Trade Going
            </button>
          </div>
        </article>
      ) : null}

      {requesterWaiting ? (
        <article className="panel cancel-banner waiting" role="status">
          <p className="kicker">Cancel request sent</p>
          <h2>Waiting for the {roleLabel(other).toLowerCase()} to agree</h2>
          <p>
            Cancel request sent — waiting for the {roleLabel(other).toLowerCase()} to agree. Once they tap agree,
            everyone gets 100% of their Bitcoin back.
          </p>
          {cancelRequest?.note ? <p className="muted">Your note: “{cancelRequest.note}”</p> : null}
          {stored.demo ? (
            <p className="muted">Demo tip: switch to {roleLabel(other)} above to see the approval banner.</p>
          ) : null}
          <button
            type="button"
            className="ghost tap"
            disabled={busy}
            onClick={() =>
              void run(async (state, actors) => {
                const next = await withdrawMutualCancel(state, actors, role)
                const chat = [
                  ...(next.chat ?? []),
                  {
                    id: randomId('chat'),
                    from: role,
                    text: 'Withdrew the cancel request.',
                    createdAt: Math.floor(Date.now() / 1000),
                  },
                ]
                return { ...next, chat }
              })
            }
          >
            Withdraw Request
          </button>
        </article>
      ) : null}

      <ol className="progress">
        {TRADE_STEPS.map((item) => (
          <li
            key={item.n}
            className={
              trade.stage === 'canceled'
                ? item.n < step
                  ? 'done'
                  : ''
                : item.n < step || finished
                  ? 'done'
                  : item.n === step
                    ? 'now'
                    : ''
            }
          >
            <span>{item.n}</span>
            {item.label}
          </li>
        ))}
      </ol>

      <article className="panel next-card">
        <p className="kicker">{nextCopy.title}</p>
        <p>{nextCopy.body}</p>
        {step === 1 && !finished && !(role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded) ? (
          <p className="muted">If the other person doesn’t fund within 10 minutes, your Bitcoin automatically returns to your Lightning Address.</p>
        ) : null}
        {nextCopy.cta ? (
          <button type="button" className="primary tap next-cta" onClick={() => void onPrimary()} disabled={busy}>
            {busy ? 'Working…' : nextCopy.cta}
          </button>
        ) : null}
      </article>

      {trade.stage === 'canceled' && paidAnyone ? (
        <article className="panel refund-card">
          <h2>Full refund</h2>
          <p>Each person gets their Bitcoin back at the Lightning Address they used for this trade.</p>
          <dl className="spec-grid">
            <div>
              <dt>Buyer receives</dt>
              <dd>{formatSats(trade.payouts.buyer ? refundAmount(trade, 'buyer') : 0)}</dd>
            </div>
            <div>
              <dt>Buyer Lightning Address</dt>
              <dd>{trade.payouts.buyer ?? 'Nothing to refund'}</dd>
            </div>
            <div>
              <dt>Seller receives</dt>
              <dd>{formatSats(trade.payouts.seller ? refundAmount(trade, 'seller') : 0)}</dd>
            </div>
            <div>
              <dt>Seller Lightning Address</dt>
              <dd>{trade.payouts.seller ?? 'Nothing to refund'}</dd>
            </div>
          </dl>
        </article>
      ) : null}

      {showBoardingCancel ? (
        <article className="panel cancel-card">
          <h2>Need to cancel?</h2>
          <p>
            The trade has not locked yet, so canceling is one tap and you get a full refund. If the other person never
            pays, your Bitcoin also comes back automatically after 10 minutes.
          </p>
          <button type="button" className="ghost tap" disabled={busy} onClick={() => void run((state) => cancelBoarding(state))}>
            Cancel Trade — Full Refund
          </button>
        </article>
      ) : null}

      {showMutualCancel && !cancelRequest ? (
        <article className="panel cancel-card">
          <h2>Cancel Trade Together (Full Refund)</h2>
          <p>
            If you both agree to stop, the trade closes cleanly. Buyer gets the item price and deposit back. Seller gets
            the deposit back. Nobody loses a sat.
          </p>
          {cancelFormOpen ? (
            <div className="stack">
              <label>
                Optional note
                <input
                  value={cancelNote}
                  onChange={(e) => setCancelNote(e.target.value)}
                  maxLength={140}
                  placeholder="Can’t make the meetup"
                />
              </label>
              <div className="hero-actions">
                <button type="button" className="primary tap" disabled={busy} onClick={() => void sendCancelRequest()}>
                  Ask to Cancel (Full Refund)
                </button>
                <button type="button" className="ghost tap" onClick={() => setCancelFormOpen(false)}>
                  Never mind
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="ghost tap" onClick={() => setCancelFormOpen(true)}>
              Ask to Cancel (Full Refund)
            </button>
          )}
        </article>
      ) : null}

      {step === 1 && !finished && !myPaid && invoice ? (
        <article className="panel">
          <h2>Lightning invoice</h2>
          <p>
            {role === 'buyer'
              ? `Buyer pays Item Price + Refundable Deposit: ${formatSats(trade.payoff.buyerLock)}.`
              : `Seller pays Refundable Deposit: ${formatSats(trade.payoff.sellerBond)}.`}
          </p>
          {stored.demo ? (
            <p className="muted">This demo pretends the invoice is paid. No real sats leave your wallet.</p>
          ) : (
            <p className="muted">Open your Lightning wallet and pay this invoice to lock your deposit.</p>
          )}
        </article>
      ) : null}

      {step >= 2 && !finished ? (
        <article className="panel stack">
          <h2>Private chat</h2>
          <ul className="chat">
            {(trade.chat ?? []).length === 0 ? <li className="muted">No messages yet. Share a meetup spot or shipping address.</li> : null}
            {(trade.chat ?? []).map((message) => (
              <li key={message.id} className={message.from === role ? 'mine' : ''}>
                <strong>{message.from === 'buyer' ? 'Buyer' : 'Seller'}</strong>
                <span>{message.text}</span>
              </li>
            ))}
          </ul>
          <div className="chat-compose">
            <input
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              placeholder="Write a message"
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendChat()
              }}
            />
            <button type="button" className="ghost tap" onClick={sendChat}>
              Send
            </button>
          </div>
        </article>
      ) : null}

      {!finished && step >= 2 ? (
        <details className="panel issue-box">
          <summary>Having an issue?</summary>
          <section className="issue-section">
            <h3>Cancel Trade Together (Full Refund)</h3>
            <p className="muted">
              If you both want to stop, ask to cancel. Once the other person agrees, everyone gets 100% of their Bitcoin
              back. This is the calm way to end a trade.
            </p>
            {!cancelRequest ? (
              <button type="button" className="ghost tap" onClick={() => setCancelFormOpen(true)}>
                Ask to Cancel (Full Refund)
              </button>
            ) : (
              <p className="muted">A cancel request is already open. Use the banner at the top of this trade.</p>
            )}
          </section>

          <section className="issue-section">
            <h3>Need more time or a smaller refund?</h3>
            <label>
              Partial refund amount in sats
              <input
                type="number"
                value={trade.partialDelta}
                onChange={(e) => void save({ ...trade, partialDelta: Number(e.target.value) })}
              />
            </label>
            <p className="muted">Offer Partial Refund: if the item isn’t as described, enter how many sats to send back to the buyer.</p>
            <button type="button" className="ghost tap" onClick={() => void run((state, actors) => partialRefund(state, actors, trade.partialDelta))}>
              Offer Partial Refund
            </button>
            <p className="muted">Extend Timer: give yourselves more time to ship, meet, or confirm.</p>
            <button type="button" className="ghost tap" onClick={() => void run((state, actors) => rollover(state, actors))}>
              Extend Timer
            </button>
          </section>

          <section className="issue-section forfeit-section">
            <h3>Other person stopped responding?</h3>
            <p className="muted">
              Last resort: uncooperative dispute. Forfeit and donation only apply if the other side refuses to cooperate
              before the timer expires. This never happens when both sides agree to cancel.
            </p>
            {stored.demo ? (
              <button type="button" className="ghost tap" onClick={() => void run((state) => advanceClock(state, trade.listing.timeoutSec + 1))}>
                Skip to the end of the timer (demo)
              </button>
            ) : null}
            <button
              type="button"
              className="ghost tap"
              onClick={() => void run((state) => timeoutForfeit(state))}
              disabled={Boolean(trade.timeoutAt && trade.clock < trade.timeoutAt)}
            >
              Donate deposits after the timer
            </button>
          </section>
        </details>
      ) : null}

      {step === 1 && myPaid && trade.buyerBoarded !== trade.sellerBoarded && stored.demo ? (
        <button
          type="button"
          className="ghost tap"
          onClick={() =>
            void run(async (state) => {
              const advanced = advanceClock(state, 600)
              return flakeSweep(advanced)
            })
          }
        >
          Other person didn’t pay — return my deposit
        </button>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      <Link className="text-link tap" to="/trades">
        Back to My Trades
      </Link>
    </section>
  )
}
