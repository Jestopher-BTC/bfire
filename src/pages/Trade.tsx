import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { roleForStoredTrade } from '../protocol/tradeSync'
import {
  advanceClock,
  agreeMutualCancel,
  agreePartialRefund,
  cancelBoarding,
  closeTrade,
  declineMutualCancel,
  declinePartialRefund,
  flakeSweep,
  fulfill,
  fundInit,
  payBoard,
  proposeTrade,
  requestMutualCancel,
  requestPartialRefund,
  rollover,
  timeoutForfeit,
  withdrawMutualCancel,
  withdrawPartialRefund,
  type SandboxActors,
} from '../sandbox/engine'
import { formatSats } from '../lib/format'
import { currentUserStep, isTradeFinished, otherRole, roleLabel, TRADE_STEPS, waitingOnRole } from '../lib/tradeGuide'
import { jumpClockToRemaining, liveNow, readTradeTimer } from '../lib/timers'
import { computePayoff, isValidPartialDelta, partialPresetDelta } from '../protocol/payoff'
import type { Role, StoredTrade, TradeState } from '../types'
import { randomId } from '../nostr/keys'
import { useNow } from '../hooks/useNow'
import { TradeTimerCard } from '../components/TradeTimerCard'
import { LowTimerBanner } from '../components/LowTimerBanner'
import {
  alertCopy,
  requestTimerAlertPermission,
  setTimerAlertsEnabled,
  showTimerNotification,
} from '../lib/notifications'

const PRESET_PERCENTS = [10, 25, 50] as const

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

function partialPayouts(trade: TradeState, delta: number) {
  return computePayoff(trade.listing.priceSats, trade.listing.bondRatio, delta).partial!
}

function parseDiscount(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  return Number(value.trim())
}

export function TradePage() {
  const { id = '' } = useParams()
  const { trades, upsertTrade, setTrade, session, markTradesRead, tradeSyncStatus } = useAppState()
  const stored = trades.find((item) => item.id === id)
  const resolvedRole = stored ? roleForStoredTrade(stored, session?.pubkey) : 'buyer'
  const [demoRole, setDemoRole] = useState<Role>(stored?.userRole ?? 'buyer')
  const role = stored?.demo ? demoRole : resolvedRole
  const setRole = setDemoRole
  const [chatDraft, setChatDraft] = useState('')
  const [cancelNote, setCancelNote] = useState('')
  const [cancelFormOpen, setCancelFormOpen] = useState(false)
  const [refundFormOpen, setRefundFormOpen] = useState(false)
  const [refundDelta, setRefundDelta] = useState('')
  const [refundNote, setRefundNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const now = useNow()

  useEffect(() => {
    if (!stored) return
    setTrade(stored.trade)
    markTradesRead(stored.id)
  }, [stored, setTrade, markTradesRead])

  useEffect(() => {
    const next = trades.find((item) => item.id === id)
    if (next?.demo) setDemoRole(next.userRole)
    setCancelFormOpen(false)
    setCancelNote('')
    setRefundFormOpen(false)
    setRefundDelta('')
    setRefundNote('')
    // Reset the viewing role only when opening a different trade.
  }, [id])

  const trade = stored?.trade
  const step = trade ? currentUserStep(trade) : 1
  const waiting = trade ? waitingOnRole(trade, role) : null
  const locked = trade ? depositsLocked(trade) : false
  const cancelRequest = trade?.cancelRequest ?? null
  const partialRequest = trade?.partialRequest ?? null
  const other = otherRole(role)
  const myRefund = trade ? refundAmount(trade, role) : 0
  const theirRefund = trade ? refundAmount(trade, other) : 0
  const paidAnyone = Boolean(trade?.payouts.buyer || trade?.payouts.seller)
  const pendingProposal = Boolean(cancelRequest || partialRequest)
  const parsedDelta = parseDiscount(refundDelta)
  const previewDelta = trade && parsedDelta !== null && isValidPartialDelta(trade.listing.priceSats, parsedDelta) ? parsedDelta : null
  const preview = trade && previewDelta !== null ? partialPayouts(trade, previewDelta) : null
  const agreedPartial = trade?.stage === 'partial' ? partialPayouts(trade, trade.partialDelta) : null
  const timer = trade ? readTradeTimer(trade, now) : null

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
      const split = partialPayouts(trade, trade.partialDelta)
      return {
        title: 'Completed — Partial Refund Applied',
        body: `You both agreed on ${formatSats(split.delta)} off. Buyer gets ${formatSats(split.buyer)} and Seller gets ${formatSats(split.seller)}. Both deposits came back in full.`,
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
    if (cancelRequest && cancelRequest.from === role) {
      return {
        title: 'Cancel request sent',
        body: `Waiting for the ${roleLabel(other).toLowerCase()} to agree. You can withdraw the request at the top.`,
        cta: '',
      }
    }
    if (partialRequest && partialRequest.from !== role) {
      return {
        title: 'Partial refund waiting',
        body: 'Review the partial refund at the top. If you agree, the trade closes with that split.',
        cta: '',
      }
    }
    if (partialRequest && partialRequest.from === role) {
      return {
        title: 'Partial refund proposal sent',
        body: `Waiting for the ${roleLabel(other).toLowerCase()} to agree. You can withdraw the proposal at the top.`,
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
  }, [trade, role, step, stored?.demo, waiting, cancelRequest, partialRequest, other])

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
    if (!state.sandbox && (!state.buyerArkPk || !state.sellerArkPk)) return state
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

  function openRefundForm() {
    setRefundFormOpen(true)
    setCancelFormOpen(false)
    if (!refundDelta && trade) {
      setRefundDelta(String(partialPresetDelta(trade.listing.priceSats, 10)))
    }
  }

  async function sendPartialRequest() {
    if (!trade) return
    const delta = parseDiscount(refundDelta)
    if (delta === null || !isValidPartialDelta(trade.listing.priceSats, delta)) {
      setError(`Enter a discount from 1 to ${trade.listing.priceSats - 1} sats.`)
      return
    }
    const note = refundNote.trim()
    const next = await run((state, actors) => requestPartialRefund(state, actors, role, delta, note))
    if (!next) return
    const verb = role === 'buyer' ? 'Asked for' : 'Offered'
    const chatText = note
      ? `${verb} a partial refund of ${formatSats(delta)} off. ${note}`
      : `${verb} a partial refund of ${formatSats(delta)} off.`
    await saveWithChat(next, chatText)
    setRefundFormOpen(false)
    setRefundDelta('')
    setRefundNote('')
  }

  const invoice = role === 'buyer' ? trade.invoices.buyer : trade.invoices.seller
  const myPaid = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const finished = isTradeFinished(trade)
  const showBoardingCancel = step === 1 && !finished
  const showLockedFixes = locked && !finished
  const requesterWaiting = Boolean(cancelRequest && cancelRequest.from === role)
  const counterpartyAsked = Boolean(cancelRequest && cancelRequest.from !== role)
  const refundRequesterWaiting = Boolean(partialRequest && partialRequest.from === role)
  const refundCounterpartyAsked = Boolean(partialRequest && partialRequest.from !== role)
  const pendingSplit = partialRequest ? partialPayouts(trade, partialRequest.delta) : null
  const proposeLabel = role === 'buyer' ? 'Ask for a Partial Refund' : 'Offer a Partial Refund'
  const proposeHint =
    role === 'buyer'
      ? 'Item arrived slightly damaged or missing a piece'
      : 'Offer a discount for a minor issue or shipping delay'
  const maxDiscount = trade.listing.priceSats - 1
  const timerExpired = Boolean(trade.timeoutAt && liveNow(trade, now) >= trade.timeoutAt)

  async function jumpDemoTimer(remaining: number) {
    if (!trade) return
    await save(jumpClockToRemaining(trade, remaining))
  }

  async function testLowTimerAlert() {
    if (!trade || !timer) return
    const remaining = timer.kind === 'boarding' ? 90 : 23 * 60 * 60
    const jumped = jumpClockToRemaining(trade, remaining)
    await save(jumped)
    const preview = readTradeTimer(jumped, now)
    if (!preview) return
    const permission = await requestTimerAlertPermission()
    if (permission === 'granted') {
      setTimerAlertsEnabled(true)
      const threshold = preview.kind === 'boarding' ? 'boarding-2m' : 'locked-24h'
      const copy = alertCopy(threshold, preview.label, jumped.listing.title)
      await showTimerNotification(copy.title, copy.body, `${stored.id}:demo-preview`, `${window.location.origin}/trades/${stored.id}`)
    } else if (permission !== 'unsupported') {
      setError('Turn on alerts in this browser to preview the phone notification. The in-app warning is showing now.')
    }
  }

  return (
    <section className="stack">
      <p className="kicker">
        {stored.demo ? 'Step-by-Step Demo' : 'Trade'}
        {trade.stage === 'canceled'
          ? ' · Canceled'
          : trade.stage === 'partial'
            ? ' · Partial Refund Applied'
            : ` · Step ${step} of 4`}
      </p>
      <h1>{trade.listing.title}</h1>

      {stored.demo ? (
        <div className="demo-bar">
          <div className="role-switch" role="group" aria-label="Viewing as">
            <span className="muted">Viewing as:</span>
            <button type="button" className={role === 'buyer' ? 'chip on tap' : 'chip tap'} onClick={() => setRole('buyer')}>
              Buyer
            </button>
            <button type="button" className={role === 'seller' ? 'chip on tap' : 'chip tap'} onClick={() => setRole('seller')}>
              Seller
            </button>
          </div>
          {!finished && timer ? (
            <div className="demo-timer-controls" role="group" aria-label="Demo timer controls">
              <span className="muted">Demo timer:</span>
              {timer.kind === 'boarding' ? (
                <button type="button" className="ghost tap" onClick={() => void jumpDemoTimer(90)}>
                  Jump to &lt;2 min left
                </button>
              ) : (
                <button type="button" className="ghost tap" onClick={() => void jumpDemoTimer(23 * 60 * 60)}>
                  Jump to &lt;24h left
                </button>
              )}
              <button type="button" className="ghost tap" onClick={() => void testLowTimerAlert()}>
                Test low-timer alert
              </button>
            </div>
          ) : null}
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

      {refundCounterpartyAsked && partialRequest && pendingSplit ? (
        <article className="panel cancel-banner" role="status">
          <p className="kicker">Partial refund</p>
          <h2>
            {roleLabel(partialRequest.from)} proposed a partial refund of {formatSats(partialRequest.delta)}
          </h2>
          {partialRequest.note ? <p className="cancel-note">“{partialRequest.note}”</p> : null}
          <p>
            If you agree, the trade closes right away: <strong>Buyer gets {formatSats(pendingSplit.buyer)}</strong> and{' '}
            <strong>Seller gets {formatSats(pendingSplit.seller)}</strong> sent to your Lightning Addresses (both deposits
            returned in full).
          </p>
          {stored.demo ? (
            <p className="muted">Demo tip: you are viewing as {roleLabel(role)}. Tap agree to close with this split.</p>
          ) : null}
          <div className="hero-actions">
            <button
              type="button"
              className="primary tap"
              disabled={busy}
              onClick={() =>
                void run(async (state, actors) => {
                  const next = await agreePartialRefund(state, actors, role)
                  const split = partialPayouts(next, next.partialDelta)
                  const chat = [
                    ...(next.chat ?? []),
                    {
                      id: randomId('chat'),
                      from: role,
                      text: `Agreed to a partial refund. Buyer gets ${formatSats(split.buyer)} and Seller gets ${formatSats(split.seller)}.`,
                      createdAt: Math.floor(Date.now() / 1000),
                    },
                  ]
                  return { ...next, chat }
                })
              }
            >
              Agree & Close Trade
            </button>
            <button
              type="button"
              className="ghost tap"
              disabled={busy}
              onClick={() =>
                void run(async (state, actors) => {
                  const next = await declinePartialRefund(state, actors, role)
                  const chat = [
                    ...(next.chat ?? []),
                    {
                      id: randomId('chat'),
                      from: role,
                      text: 'Declined the partial refund. The trade stays open.',
                      createdAt: Math.floor(Date.now() / 1000),
                    },
                  ]
                  return { ...next, chat }
                })
              }
            >
              Decline
            </button>
          </div>
        </article>
      ) : null}

      {refundRequesterWaiting && partialRequest ? (
        <article className="panel cancel-banner waiting" role="status">
          <p className="kicker">Partial refund proposal sent</p>
          <h2>
            Partial refund proposal sent ({formatSats(partialRequest.delta)} off) — waiting for the{' '}
            {roleLabel(other).toLowerCase()} to agree.
          </h2>
          {pendingSplit ? (
            <p>
              If they agree, Buyer gets {formatSats(pendingSplit.buyer)} back (refund + deposit) · Seller gets{' '}
              {formatSats(pendingSplit.seller)} (adjusted payment + deposit).
            </p>
          ) : null}
          {partialRequest.note ? <p className="muted">Your note: “{partialRequest.note}”</p> : null}
          {stored.demo ? (
            <p className="muted">Demo tip: switch to {roleLabel(other)} above to see the approval banner.</p>
          ) : null}
          <button
            type="button"
            className="ghost tap"
            disabled={busy}
            onClick={() =>
              void run(async (state, actors) => {
                const next = await withdrawPartialRefund(state, actors, role)
                const chat = [
                  ...(next.chat ?? []),
                  {
                    id: randomId('chat'),
                    from: role,
                    text: 'Withdrew the partial refund proposal.',
                    createdAt: Math.floor(Date.now() / 1000),
                  },
                ]
                return { ...next, chat }
              })
            }
          >
            Withdraw Proposal
          </button>
        </article>
      ) : null}

      {timer && !finished ? <TradeTimerCard timer={timer} tradeId={stored.id} title={trade.listing.title} /> : null}

      {timer && !finished ? (
        <LowTimerBanner
          timer={timer}
          busy={busy}
          onExtend={
            timer.kind === 'locked' && !pendingProposal
              ? () => void run((state, actors) => rollover(state, actors))
              : undefined
          }
        />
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

      {trade.stage === 'partial' && agreedPartial ? (
        <article className="panel refund-card">
          <h2>Completed — Partial Refund Applied</h2>
          <p>
            The item price was reduced by {formatSats(agreedPartial.delta)}. Both deposits came back in full, and the rest
            of the payment followed that split.
          </p>
          <dl className="spec-grid">
            <div>
              <dt>Buyer receives</dt>
              <dd>{formatSats(agreedPartial.buyer)}</dd>
            </div>
            <div>
              <dt>Buyer Lightning Address</dt>
              <dd>{trade.payouts.buyer ?? trade.buyerLud16}</dd>
            </div>
            <div>
              <dt>Seller receives</dt>
              <dd>{formatSats(agreedPartial.seller)}</dd>
            </div>
            <div>
              <dt>Seller Lightning Address</dt>
              <dd>{trade.payouts.seller ?? trade.sellerLud16}</dd>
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

      {showLockedFixes && !pendingProposal ? (
        <article className="panel cancel-card">
          <h2>{proposeLabel}</h2>
          <p>
            {proposeHint}. Both deposits still come back in full. Only the item price is split by the discount you agree
            on.
          </p>
          {refundFormOpen ? (
            <div className="stack">
              <div className="preset-row" role="group" aria-label="Discount presets">
                {PRESET_PERCENTS.map((percent) => {
                  const amount = partialPresetDelta(trade.listing.priceSats, percent)
                  return (
                    <button
                      key={percent}
                      type="button"
                      className={parsedDelta === amount ? 'chip on tap' : 'chip tap'}
                      onClick={() => setRefundDelta(String(amount))}
                    >
                      {percent}% · {formatSats(amount)}
                    </button>
                  )
                })}
              </div>
              <label>
                Discount / refund amount in sats
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={maxDiscount}
                  step={1}
                  value={refundDelta}
                  onChange={(e) => setRefundDelta(e.target.value)}
                  placeholder={`1 to ${maxDiscount}`}
                />
              </label>
              {preview ? (
                <p className="payout-preview">
                  Buyer gets {formatSats(preview.buyer)} back (refund + deposit) · Seller gets {formatSats(preview.seller)}{' '}
                  (adjusted payment + deposit).
                </p>
              ) : (
                <p className="muted">Enter a whole number from 1 to {formatSats(maxDiscount)}.</p>
              )}
              <label>
                Optional note
                <input
                  value={refundNote}
                  onChange={(e) => setRefundNote(e.target.value)}
                  maxLength={140}
                  placeholder="Small scratch on the corner"
                />
              </label>
              <div className="hero-actions">
                <button type="button" className="primary tap" disabled={busy || !preview} onClick={() => void sendPartialRequest()}>
                  Send Proposal
                </button>
                <button
                  type="button"
                  className="ghost tap"
                  onClick={() => {
                    setRefundFormOpen(false)
                    setRefundDelta('')
                    setRefundNote('')
                  }}
                >
                  Never mind
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="ghost tap" onClick={openRefundForm}>
              {proposeLabel}
            </button>
          )}
        </article>
      ) : null}

      {showLockedFixes && !pendingProposal ? (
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
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                setCancelFormOpen(true)
                setRefundFormOpen(false)
              }}
            >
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
            <h3>{proposeLabel}</h3>
            <p className="muted">
              {proposeHint}. If you both agree, the trade closes with that discount. Both deposits still come back in
              full.
            </p>
            {!pendingProposal ? (
              <button type="button" className="ghost tap" onClick={openRefundForm}>
                {proposeLabel}
              </button>
            ) : (
              <p className="muted">A proposal is already open. Use the banner at the top of this trade.</p>
            )}
          </section>

          <section className="issue-section">
            <h3>Cancel Trade Together (Full Refund)</h3>
            <p className="muted">
              If you both want to stop, ask to cancel. Once the other person agrees, everyone gets 100% of their Bitcoin
              back. This is the calm way to end a trade.
            </p>
            {!pendingProposal ? (
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  setCancelFormOpen(true)
                  setRefundFormOpen(false)
                }}
              >
                Ask to Cancel (Full Refund)
              </button>
            ) : (
              <p className="muted">A proposal is already open. Use the banner at the top of this trade.</p>
            )}
          </section>

          <section className="issue-section">
            <h3>Need more time?</h3>
            <p className="muted">Extend Timer: give yourselves more time to ship, meet, or confirm.</p>
            <button type="button" className="ghost tap" onClick={() => void run((state, actors) => rollover(state, actors))}>
              Extend Timer
            </button>
          </section>

          <section className="issue-section forfeit-section">
            <h3>Other person stopped responding?</h3>
            <p className="muted">
              Last resort: uncooperative dispute. Forfeit and donation only apply if the other side refuses to cooperate
              before the timer expires. This never happens when both sides agree to cancel or to a partial refund.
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
              disabled={!timerExpired}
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

      {tradeSyncStatus && !stored.demo ? <p className="muted">{tradeSyncStatus}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      <Link className="text-link tap" to="/trades">
        Back to My Trades
      </Link>
    </section>
  )
}
