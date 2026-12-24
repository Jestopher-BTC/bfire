import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import {
  advanceClock,
  closeTrade,
  flakeSweep,
  fulfill,
  fundInit,
  partialRefund,
  payBoard,
  proposeTrade,
  rollover,
  timeoutForfeit,
  type SandboxActors,
} from '../sandbox/engine'
import { formatSats } from '../lib/format'
import { currentUserStep, isTradeFinished, TRADE_STEPS, waitingOnRole } from '../lib/tradeGuide'
import type { Role, StoredTrade, TradeState } from '../types'
import { randomId } from '../nostr/keys'

export function TradePage() {
  const { id = '' } = useParams()
  const { trades, upsertTrade, setTrade } = useAppState()
  const stored = trades.find((item) => item.id === id)
  const [role, setRole] = useState<Role>(stored?.userRole ?? 'buyer')
  const [chatDraft, setChatDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!stored) return
    setTrade(stored.trade)
  }, [stored, setTrade])

  useEffect(() => {
    const next = trades.find((item) => item.id === id)
    if (next) setRole(next.userRole)
    // Reset the viewing role only when opening a different trade.
  }, [id])

  const trade = stored?.trade
  const step = trade ? currentUserStep(trade) : 1
  const waiting = trade ? waitingOnRole(trade, role) : null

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
    if (trade.stage === 'forfeit') {
      return {
        title: 'Timer ran out',
        body: 'Neither side finished in time, so both deposits were donated. Nobody profits from walking away.',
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
  }, [trade, role, step, stored?.demo, waiting])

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
      const locked = await lockIfReady(paid)
      if (locked !== paid) await save(locked)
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

  const invoice = role === 'buyer' ? trade.invoices.buyer : trade.invoices.seller
  const myPaid = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded

  return (
    <section className="stack">
      <p className="kicker">
        {stored.demo ? 'Step-by-Step Demo' : 'Trade'} · Step {step} of 4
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

      <ol className="progress">
        {TRADE_STEPS.map((item) => (
          <li key={item.n} className={item.n < step || isTradeFinished(trade) ? 'done' : item.n === step ? 'now' : ''}>
            <span>{item.n}</span>
            {item.label}
          </li>
        ))}
      </ol>

      <article className="panel next-card">
        <p className="kicker">{nextCopy.title}</p>
        <p>{nextCopy.body}</p>
        {step === 1 && !isTradeFinished(trade) && !(role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded) ? (
          <p className="muted">If the other person doesn’t fund within 10 minutes, your Bitcoin automatically returns to your Lightning Address.</p>
        ) : null}
        {nextCopy.cta ? (
          <button type="button" className="primary tap next-cta" onClick={() => void onPrimary()} disabled={busy}>
            {busy ? 'Working…' : nextCopy.cta}
          </button>
        ) : null}
      </article>

      {step === 1 && !myPaid && invoice ? (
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

      {step >= 2 && !isTradeFinished(trade) ? (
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

      {!isTradeFinished(trade) && step >= 2 ? (
        <details className="panel issue-box">
          <summary>Having an issue?</summary>
          <p className="muted">If neither of you agrees before the timer runs out, both deposits are donated so neither side profits from scamming.</p>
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
          <p className="muted">Cancel / Forfeit: only after the timer ends. Both deposits are donated if nobody finished the trade.</p>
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
            Cancel / Forfeit
          </button>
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
