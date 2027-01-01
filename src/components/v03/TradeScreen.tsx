import { useEffect, useState, useSyncExternalStore } from 'react'
import { Link, useParams } from 'react-router-dom'
import { applyAmend } from '../../protocol/v03/agreement'
import { lockBlocker } from '../../protocol/v03/consent'
import { REOFFER_WARNING } from '../../protocol/v03/reoffer'
import { bondEscrow1, bondParams, DUST_SATS } from '../../ark/bondEscrow1/terms'
import { matchedBuyerDeposit, maxPriceIncreaseSats, originalBuyerDepositOf, priceIncreaseCapError } from './amendPrice'
import { TradeConfirmModal } from '../TradeConfirmModal'
import { TermsCard } from './TermsCard'
import { ChatPanel } from './ChatPanel'
import { DeliveryPanel } from './DeliveryPanel'
import { BitcoinPayoutHook } from './BitcoinPayoutHook'
import { BackupPanel } from './BackupPanel'
import { useV03 } from './runtime'
import { listingDifferences, listingPriceSats, listingTitle, readListingBond, termsView } from './offerTerms'
import {
  addFundsHelpWords,
  allocationWords,
  amendChangeWords,
  amendOverCapWords,
  amendPreviewWords,
  amendPriceHelpWords,
  buyerAutoFullRefund,
  earlyPayoutHelpWords,
  faultWords,
  PENDING_TOP_UP,
  pendingTopUp,
  releasePreviewWords,
  TOP_UP_UPDATE_REQUIRED,
  topUpPreviewWords,
  viewerCopy,
  viewerStateOf,
} from './words'
import { reofferState, sellerAgreedReoffer } from './reofferView'
import { WaitingOnPhone } from '../WaitingOnPhone'
import { TradeActionProgress } from '../TradeActionProgress'
import { subscribeV03RelayAction, v03RelayAction } from '../../lib/v03RelayAction'
import { v03BackupSaved } from '../../lib/v03Backup'
import { v03WatcherUrl } from '../../lib/v03Watcher'
import type { Place } from '../../state/v03/record'
import { BOND_ESCROW_1 } from '../../ark/bondEscrow1/terms'
import { readV03Listing } from '../../protocol/v03/listing'
import type { Amend } from '../../protocol/v03/types'
import type { Proposal } from '../../protocol/v03/trade'
import type { TradeSummary } from '../../state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

export function V03TradeScreen() {
  const { id = '' } = useParams()
  const runtime = useV03()
  const [summary, setSummary] = useState<TradeSummary | null>(null)
  const [error, setError] = useState('')
  const now = Math.floor(Date.now() / 1000)

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!runtime.desk) return
      const next = await runtime.desk.get(id)
      if (!cancelled) setSummary(next)
    }
    void load()
    const timer = window.setInterval(() => void load(), 3_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [id, runtime.desk, runtime.trades])

  if (!runtime.desk) return <p className="muted">Opening v0.3 trades…</p>
  if (!summary) return <p className="muted">This trade is not on this device.</p>
  return (
    <TradeBody
      summary={summary}
      now={now}
      error={error}
      setError={setError}
      onReload={async () => {
        const next = await runtime.desk!.get(id)
        setSummary(next)
        await runtime.refresh()
      }}
    />
  )
}

function TradeBody({
  summary,
  now,
  error,
  setError,
  onReload,
}: {
  summary: TradeSummary
  now: number
  error: string
  setError: (value: string) => void
  onReload: () => Promise<void>
}) {
  const runtime = useV03()
  const { record, trade } = summary
  const terms = trade.agreement ?? { price: trade.offer.price, params: trade.offer.params }
  const [confirm, setConfirm] = useState<null | { title: string; body: string; confirmLabel?: string; run: () => Promise<void> }>(null)
  const [amendPrice, setAmendPrice] = useState('')
  const [amendDeposit, setAmendDeposit] = useState('')
  const [advanceTotal, setAdvanceTotal] = useState('')
  const [deadlineHours, setDeadlineHours] = useState('')
  const [amendError, setAmendError] = useState('')
  const [topUpAmount, setTopUpAmount] = useState('')
  const [topUpError, setTopUpError] = useState('')
  const [overCap, setOverCap] = useState(false)
  const fault = faultWords(record.fault)

  const desk = runtime.desk
  const refresh = runtime.refresh
  const markBackupNeeded = runtime.markBackupNeeded
  const placeTxid = txidOf(record.place)

  useEffect(() => {
    if (record.role === 'seller' && trade.state === 'offered' && !record.opened) {
      void desk?.open(record.id).then(() => refresh())
    }
  }, [record.id, record.role, record.opened, trade.state, desk, refresh])

  useEffect(() => {
    if ((record.place.kind === 'locked' || record.place.kind === 'published') && placeTxid && !v03BackupSaved(placeTxid)) {
      markBackupNeeded()
    }
  }, [record.place.kind, placeTxid, markBackupNeeded])

  async function run(task: () => Promise<void>) {
    setError('')
    try {
      await task()
      await onReload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That step failed')
    }
  }

  const openProposals = trade.proposals.filter((item) => !item.rejected)
  const listingEvent = record.listing as NostrEvent
  const listing = listingEvent?.tags ? readV03Listing(listingEvent, 0) : null
  const listingBond = listing?.contracts.find((item) => item.id === BOND_ESCROW_1)
  const bond = listingBond ? readListingBond(listingBond.params) : null
  const agreedTerms = trade.agreement ?? { price: trade.offer.price, params: trade.offer.params }
  const listingDiffOpen = trade.state === 'offered' || trade.state === 'accepted'
  const differences = bond && listingDiffOpen
    ? listingDifferences(bond, agreedTerms, listingPriceSats(listingEvent), record.role)
    : []
  const copy = viewerCopy(record.role, viewerStateOf({ record, trade }))
  const topUpProposal = pendingTopUp(trade)
  const buyerCanCompleteTopUp = Boolean(
    topUpProposal
    && record.role === 'buyer'
    && sellerSignedTopUp(summary, topUpProposal)
    && (topUpProposal.approved || topUpProposal.from === 'buyer'),
  )
  const blocker = trade.state === 'accepted' ? lockBlocker(trade, now) : null
  const lockWait = trade.state === 'accepted' && blocker && !trade.conflict ? blocker : copy.lockWait
  const relayAction = useSyncExternalStore(subscribeV03RelayAction, v03RelayAction, v03RelayAction)

  return (
    <section className="stack v03-trade" data-v03-trade={record.id}>
      <p className="kicker">v0.3 trade · {record.role}</p>
      <h1>{listingTitle(record.listing)}</h1>
      <p data-v03-status="true">{copy.status}</p>
      <WaitingOnPhone show={copy.status.startsWith('Waiting for the ')} />
      {buyerCanCompleteTopUp && topUpProposal ? (
        <div className="stack" data-v03-topup-action="true">
          <button
            type="button"
            className="primary tap"
            data-v03-complete-topup="true"
            onClick={() => setConfirm({
              title: 'Complete the top-up',
              body: proposalWords(topUpProposal, summary),
              confirmLabel: 'Complete the top-up',
              run: () => run(() => runtime.desk!.completeTopUp(record.id, topUpProposal.id)),
            })}
          >
            Complete the top-up
          </button>
          {topUpCoinsListed(summary, topUpProposal) ? (
            <button type="button" className="ghost tap" data-v03-withdraw-topup="true" onClick={() => void run(() => runtime.desk!.withdrawTopUp(record.id, topUpProposal.id))}>Cancel this top-up</button>
          ) : null}
        </div>
      ) : null}
      {relayAction?.recipient === record.peer ? (
        <TradeActionProgress
          action={relayAction}
          onRetry={() => void run(() => runtime.desk!.work(record.id))}
        />
      ) : null}
      {record.role === 'seller' && trade.state === 'offered' ? (
        <SellerAccept
          agreedPrice={sellerAgreedReoffer(runtime.trades, summary)}
          onAccept={() => run(() => runtime.desk!.accept(record.id))}
          onReject={() => run(() => runtime.desk!.reject(record.id))}
        />
      ) : null}
      {fault ? <p className="error" data-v03-fault="true">{fault}</p> : null}
      {!v03WatcherUrl() && (record.place.kind === 'locked' || record.place.kind === 'published') ? (
        <p className="notice" data-v03-no-watcher="true">This build has no watcher. The trade still works. Keep this app open so this device can check Bitcoin.</p>
      ) : null}
      {record.restored ? (
        <p className="notice">This trade came from a restore. It will not start a lock. If the funds are not locked, start a new trade.</p>
      ) : null}

      {record.role === 'buyer' && trade.state === 'accepted' && !record.lockApproved ? (
        <BuyerLateLock summary={summary} now={now} notice={copy.lateLock} onApprove={() => run(() => runtime.desk!.approveLock(record.id))} />
      ) : null}

      <TermsCard terms={terms} role={record.role} now={now} />
      {differences.map((line) => <p key={line} className="notice" data-v03-listing-diff="true">{line}</p>)}

      {trade.state === 'offered' || trade.state === 'accepted' ? (
        <p className="muted" data-v03-lock-wait="true">
          {lockWait}
        </p>
      ) : null}

      {(trade.state === 'offered' || trade.state === 'accepted') && record.role === 'buyer' ? (
        <button type="button" className="ghost tap" onClick={() => void run(() => runtime.desk!.reject(record.id))}>Withdraw this offer</button>
      ) : null}

      {trade.state === 'locked' && trade.agreement ? (
        <ReofferPanel summary={summary} now={now} onConfirm={setConfirm} onRun={run} />
      ) : null}

      {trade.state === 'settled' && record.role === 'buyer' ? <BuyerReofferLink summary={summary} /> : null}

      {trade.state === 'locked' && trade.agreement ? (
        <LockedActions
          summary={summary}
          amendPrice={amendPrice}
          amendDeposit={amendDeposit}
          advanceTotal={advanceTotal}
          deadlineHours={deadlineHours}
          amendError={amendError}
          topUpAmount={topUpAmount}
          topUpError={topUpError}
          overCap={overCap}
          setAmendPrice={setAmendPrice}
          setAmendDeposit={setAmendDeposit}
          setAdvanceTotal={setAdvanceTotal}
          setDeadlineHours={setDeadlineHours}
          setAmendError={setAmendError}
          setTopUpAmount={setTopUpAmount}
          setTopUpError={setTopUpError}
          setOverCap={setOverCap}
          onConfirm={setConfirm}
          onRun={run}
        />
      ) : null}

      {openProposals.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          summary={summary}
          onApprove={() => setConfirm({
            title: proposal.action.kind === 'amend' && proposal.action.topUp ? 'Approve this top-up' : 'Approve this proposal',
            body: proposalWords(proposal, summary),
            confirmLabel: proposal.action.kind === 'amend' && proposal.action.topUp ? 'Approve this top-up' : 'Approve',
            run: () => run(() => runtime.desk!.approve(record.id, proposal.id)),
          })}
          onComplete={() => setConfirm({
            title: 'Complete the top-up',
            body: proposalWords(proposal, summary),
            confirmLabel: 'Complete the top-up',
            run: () => run(() => runtime.desk!.completeTopUp(record.id, proposal.id)),
          })}
          onWithdraw={() => run(() => runtime.desk!.withdrawTopUp(record.id, proposal.id))}
          onReject={() => run(() => runtime.desk!.reject(record.id, proposal.id))}
        />
      ))}

      <ChatPanel record={record} trade={trade} />
      <DeliveryPanel record={record} trade={trade} />
      <BitcoinPayoutHook record={record} />
      {runtime.backupNeeded ? <BackupPanel /> : null}
      {error ? <p className="error">{error}</p> : null}
      <Link className="quiet-link tap" to="/trades">Back to trades</Link>

      {confirm ? (
        <TradeConfirmModal
          title={confirm.title}
          confirmLabel={confirm.confirmLabel ?? 'Approve'}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const task = confirm.run
            setConfirm(null)
            void task()
          }}
        >
          <p>{confirm.body}</p>
        </TradeConfirmModal>
      ) : null}
    </section>
  )
}

function SellerAccept({
  agreedPrice,
  onAccept,
  onReject,
}: {
  agreedPrice: number | null
  onAccept: () => void
  onReject: () => void
}) {
  return (
    <div className="stack" data-v03-accept="true">
      {agreedPrice ? <p className="notice">This is the agreed re-offer at {agreedPrice} sats.</p> : null}
      <button type="button" className="primary tap" data-v03-accept-confirm="true" onClick={onAccept}>
        {agreedPrice ? 'Accept the agreed re-offer' : 'Accept'}
      </button>
      <button type="button" className="ghost tap" onClick={onReject}>Reject</button>
    </div>
  )
}

function ReofferPanel({
  summary,
  now,
  onConfirm,
  onRun,
}: {
  summary: TradeSummary
  now: number
  onConfirm: (value: { title: string; body: string; confirmLabel?: string; run: () => Promise<void> }) => void
  onRun: (task: () => Promise<void>) => Promise<void>
}) {
  const runtime = useV03()
  const { record, trade } = summary
  const [price, setPrice] = useState('')
  const state = reofferState(summary, now)
  const current = trade.agreement?.price

  if (record.role === 'seller') {
    return (
      <article className="panel stack" data-v03-reoffer="true">
        <h2>Refund and re-offer at a new price</h2>
        <p className="muted">Use this when the price must rise by more than the buyer deposit can cover. The funds stay locked until the buyer agrees.</p>
        {state.pending ? (
          <p className="notice">
            Waiting for the buyer to agree to {state.pending.price} sats.
            {state.timedOut ? ' The buyer\'s app needs an update for this.' : ''}
          </p>
        ) : null}
        {state.declined ? <p className="notice">The buyer declined. The trade stays locked.</p> : null}
        {state.agreed ? <p className="notice">The buyer agreed to {state.agreed} sats. The refund is next. Nothing is held after it settles.</p> : null}
        {!state.pending && !state.agreed ? (
          <>
            <p className="notice">{REOFFER_WARNING}</p>
            <label>Re-offer price in sats<input inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} /></label>
            <button
              type="button"
              className="ghost tap"
              onClick={() => onConfirm({
                title: `Refund and re-offer at ${price} sats`,
                body: REOFFER_WARNING,
                confirmLabel: 'Send the request',
                run: () => onRun(() => runtime.desk!.askReoffer(record.id, Number(price))),
              })}
            >
              Refund and re-offer at a new price
            </button>
          </>
        ) : null}
        {current ? <p className="muted">The locked price is {current} sats.</p> : null}
      </article>
    )
  }

  if (!state.pending && !state.agreed && !state.declined) return null
  return (
    <article className="panel stack" data-v03-reoffer="true">
      <h2>Refund and re-offer at a new price</h2>
      {state.pending ? (
        <>
          <p>The seller asks to refund this trade and re-offer at {state.pending.price} sats.</p>
          <p className="notice">{REOFFER_WARNING}</p>
          <button
            type="button"
            className="primary tap"
            onClick={() => onConfirm({
              title: `Agree to refund and re-offer at ${state.pending!.price} sats`,
              body: REOFFER_WARNING,
              confirmLabel: 'I agree',
              run: () => onRun(() => runtime.desk!.agreeReoffer(record.id)),
            })}
          >
            Agree to refund and re-offer
          </button>
          <button type="button" className="ghost tap" onClick={() => void onRun(() => runtime.desk!.declineReoffer(record.id))}>
            Decline. Keep this trade locked
          </button>
        </>
      ) : null}
      {state.agreed ? <p className="notice">You agreed to {state.agreed} sats. The refund can complete. After it settles, you can send a new offer at that price.</p> : null}
      {state.declined ? <p className="notice">You declined. The trade stays locked.</p> : null}
    </article>
  )
}

function BuyerReofferLink({ summary }: { summary: TradeSummary }) {
  const state = reofferState(summary, 0)
  const event = summary.record.listing as NostrEvent
  const d = event?.tags?.find((tag) => tag[0] === 'd')?.[1]
  if (!state.agreed || !event?.pubkey || !d) return null
  return (
    <p className="notice" data-v03-reoffer-next="true">
      The refund is complete. <Link to={`/l/${event.pubkey}/${encodeURIComponent(d)}`}>Re-offer at {state.agreed} sats</Link>. Nothing is held until that offer locks.
    </p>
  )
}

function BuyerLateLock({ summary, now, notice, onApprove }: { summary: TradeSummary; now: number; notice: string | null; onApprove: () => void }) {
  const [review, setReview] = useState(false)
  return (
    <div className="stack" data-v03-late-lock="true">
      {notice ? <p className="notice">{notice}</p> : null}
      {!review ? (
        <button type="button" className="primary tap" onClick={() => setReview(true)}>Review the terms again</button>
      ) : (
        <>
          <TermsCard
            terms={summary.trade.agreement ?? { price: summary.trade.offer.price, params: summary.trade.offer.params }}
            role="buyer"
            now={now}
            title="Check these terms before you lock"
          />
          <button type="button" className="primary tap" data-v03-approve-lock="true" onClick={onApprove}>I still agree to lock</button>
        </>
      )}
    </div>
  )
}

function LockedActions({
  summary,
  amendPrice,
  amendDeposit,
  advanceTotal,
  deadlineHours,
  amendError,
  topUpAmount,
  topUpError,
  overCap,
  setAmendPrice,
  setAmendDeposit,
  setAdvanceTotal,
  setDeadlineHours,
  setAmendError,
  setTopUpAmount,
  setTopUpError,
  setOverCap,
  onConfirm,
  onRun,
}: {
  summary: TradeSummary
  amendPrice: string
  amendDeposit: string
  advanceTotal: string
  deadlineHours: string
  amendError: string
  topUpAmount: string
  topUpError: string
  overCap: boolean
  setAmendPrice: (value: string) => void
  setAmendDeposit: (value: string) => void
  setAdvanceTotal: (value: string) => void
  setDeadlineHours: (value: string) => void
  setAmendError: (value: string) => void
  setTopUpAmount: (value: string) => void
  setTopUpError: (value: string) => void
  setOverCap: (value: boolean) => void
  onConfirm: (value: { title: string; body: string; confirmLabel?: string; run: () => Promise<void> }) => void
  onRun: (task: () => Promise<void>) => Promise<void>
}) {
  const runtime = useV03()
  const { record, trade } = summary
  const agreement = trade.agreement!
  const refund = bondEscrow1.refund(agreement)
  const release = bondEscrow1.release(agreement)
  const params = bondParams(agreement)
  const [depositEdited, setDepositEdited] = useState(false)
  const previewPrice = amendPrice ? Number(amendPrice) : null
  const previewDeposit = amendDeposit
    ? Number(amendDeposit)
    : previewPrice !== null && Number.isSafeInteger(previewPrice)
      ? matchedBuyerDeposit(agreement.price, params.buyerDeposit, previewPrice)
      : null
  const showPreview = previewPrice !== null && previewDeposit !== null && Number.isSafeInteger(previewPrice) && Number.isSafeInteger(previewDeposit)

  function onPriceChange(value: string) {
    setAmendPrice(value)
    if (depositEdited) return
    const nextPrice = Number(value)
    if (value !== '' && Number.isSafeInteger(nextPrice) && nextPrice > 0) {
      setAmendDeposit(String(matchedBuyerDeposit(agreement.price, params.buyerDeposit, nextPrice)))
    } else if (value === '') {
      setAmendDeposit('')
    }
  }

  const canAddFunds = summary.topUpSupported === true
  const topUpPending = Boolean(pendingTopUp(trade))
  const maxMove = maxPriceIncreaseSats({
    originalBuyerDeposit: originalBuyerDepositOf(summary),
    buyerDeposit: params.buyerDeposit,
    price: agreement.price,
  })

  function showOverCap(topUpHint: number) {
    setOverCap(true)
    setAmendError(amendOverCapWords({ role: record.role, maxMove, canAddFunds }))
    if (canAddFunds && topUpHint >= DUST_SATS) setTopUpAmount(String(topUpHint))
  }

  function proposeAmend() {
    setAmendError('')
    setOverCap(false)
    const nextPrice = amendPrice ? Number(amendPrice) : agreement.price
    const nextDeposit = amendDeposit
      ? Number(amendDeposit)
      : amendPrice
        ? matchedBuyerDeposit(agreement.price, params.buyerDeposit, nextPrice)
        : params.buyerDeposit
    const capError = priceIncreaseCapError({
      originalBuyerDeposit: originalBuyerDepositOf(summary),
      buyerDeposit: params.buyerDeposit,
      price: agreement.price,
      newPrice: nextPrice,
    })
    if (capError) {
      showOverCap(Math.max(0, nextPrice - agreement.price))
      return
    }
    const amend: Amend = { params: {} }
    if (amendPrice) amend.price = nextPrice
    if (amendDeposit || amendPrice) amend.params = { ...amend.params, buyerDeposit: nextDeposit }
    if (advanceTotal) amend.params = { ...amend.params, advance: Number(advanceTotal) }
    if (deadlineHours) amend.params = { ...amend.params, deadline: params.deadline + Number(deadlineHours) * 3600 }
    const next = applyAmend(agreement, amend, trade.profile)
    if (!next.ok) {
      const nextPrice = amend.price ?? agreement.price
      const nextDeposit = (amend.params as { buyerDeposit?: number } | undefined)?.buyerDeposit ?? params.buyerDeposit
      if (nextPrice + nextDeposit > agreement.price + params.buyerDeposit) {
        showOverCap(nextPrice + nextDeposit - agreement.price - params.buyerDeposit)
        return
      }
      setAmendError(next.error)
      return
    }
    const nextView = termsView(next.value)
    const before = termsView(agreement)
    const paidNow = bondParams(next.value).advance - params.advance
    const changes = amendChangeWords({
      role: record.role,
      priceFrom: agreement.price,
      priceTo: next.value.price,
      depositFrom: params.buyerDeposit,
      depositTo: bondParams(next.value).buyerDeposit,
      paidNow,
      deadlineMoved: bondParams(next.value).deadline !== params.deadline,
    })
    onConfirm({
      title: 'Propose this change',
      body: `The trade continues. ${changes.join(' ')} ${releasePreviewWords(record.role, nextView.release)} Current release: ${allocationWords(record.role, before.release)}`,
      run: () => onRun(() => runtime.desk!.propose(record.id, { amend })),
    })
  }

  return (
    <div className="stack" data-v03-locked="true">
      {record.role === 'buyer' ? (
        <button
          type="button"
          className="primary tap"
          onClick={() => onConfirm({
            title: 'Release the funds',
            body: `This ends the trade. ${allocationWords(record.role, release)}`,
            confirmLabel: 'Release the funds',
            run: () => onRun(() => runtime.desk!.release(record.id)),
          })}
        >
          Release
        </button>
      ) : null}
      <button
        type="button"
        className="ghost tap"
        onClick={() => onConfirm({
          title: 'Ask for a refund',
          body: `This ends the trade if the other person agrees. ${allocationWords(record.role, refund)}`,
          run: () => onRun(() => runtime.desk!.propose(record.id, { allocation: refund })),
        })}
      >
        Ask for a refund
      </button>
      <article className="panel stack">
        <h2>Change the terms</h2>
        <p className="muted" data-v03-amend-help="true">{amendPriceHelpWords(record.role)}</p>
        <p className="muted">{earlyPayoutHelpWords(record.role, DUST_SATS)}</p>
        <label>New price in sats<input inputMode="numeric" value={amendPrice} onChange={(event) => onPriceChange(event.target.value)} /></label>
        <label>{record.role === 'buyer' ? 'New deposit in sats' : 'New buyer deposit in sats'}<input inputMode="numeric" value={amendDeposit} onChange={(event) => {
          setDepositEdited(event.target.value !== '')
          setAmendDeposit(event.target.value)
        }} /></label>
        <label>New early payout total in sats<input inputMode="numeric" value={advanceTotal} onChange={(event) => setAdvanceTotal(event.target.value)} /></label>
        <label>Add hours to the deadline<input inputMode="numeric" value={deadlineHours} onChange={(event) => setDeadlineHours(event.target.value)} /></label>
        {showPreview ? <p data-v03-amend-preview="true">{amendPreviewWords(record.role, previewPrice, previewDeposit)}</p> : null}
        <button type="button" className="ghost tap" onClick={proposeAmend}>Review this change</button>
        {amendError ? <p className="error">{amendError}</p> : null}
        {overCap && canAddFunds && !topUpPending ? (
          <button type="button" className="primary tap" data-v03-add-funds="true" onClick={() => void proposeTopUp()}>Add funds</button>
        ) : null}
        {overCap && topUpPending ? <p className="notice" data-v03-topup-pending="true">{PENDING_TOP_UP}</p> : null}
      </article>
      <article className="panel stack" data-v03-topup="true">
        <h2>Add funds</h2>
        {topUpPending ? (
          <p className="notice" data-v03-topup-pending="true">{PENDING_TOP_UP}</p>
        ) : canAddFunds ? (
          <>
            <p className="muted">{addFundsHelpWords(record.role)}</p>
            <label>Amount to add in sats<input inputMode="numeric" value={topUpAmount} onChange={(event) => setTopUpAmount(event.target.value)} /></label>
            <button type="button" className="ghost tap" onClick={() => void proposeTopUp()}>Review add funds</button>
            {topUpError ? <p className="error">{topUpError}</p> : null}
          </>
        ) : (
          <p className="notice" data-v03-topup-update="true">{TOP_UP_UPDATE_REQUIRED}</p>
        )}
      </article>
    </div>
  )

  async function proposeTopUp() {
    setTopUpError('')
    if (topUpPending) {
      setTopUpError(PENDING_TOP_UP)
      return
    }
    const topUp = Number(topUpAmount)
    try {
      const preview = await runtime.desk!.previewTopUp(record.id, topUp)
      onConfirm({
        title: 'Add funds to this trade',
        body: topUpPreviewWords({ role: record.role, ...preview }),
        confirmLabel: 'Add funds',
        run: () => onRun(() => runtime.desk!.propose(record.id, { amend: { price: preview.newPrice, topUp } })),
      })
    } catch (caught) {
      setTopUpError(caught instanceof Error ? caught.message : 'That step failed')
    }
  }
}

function ProposalCard({
  proposal,
  summary,
  onApprove,
  onReject,
  onComplete,
  onWithdraw,
}: {
  proposal: Proposal
  summary: TradeSummary
  onApprove: () => void
  onReject: () => void
  onComplete: () => void
  onWithdraw: () => void
}) {
  const mine = proposal.from === summary.record.role
  const topUp = proposal.action.kind === 'amend' ? proposal.action.topUp : undefined
  const buyer = summary.record.role === 'buyer'
  const sellerSigned = topUp ? sellerSignedTopUp(summary, proposal) : false
  const autoRefund = buyerAutoFullRefund(summary.record.role, viewerStateOf(summary), proposal)
  return (
    <article className="panel stack" data-v03-proposal={proposal.id}>
      <h2>{mine ? 'Your proposal' : 'A proposal for you'}</h2>
      <p>{proposalWords(proposal, summary)}</p>
      {!mine && !proposal.approved && !autoRefund ? (
        <>
          <button type="button" className="primary tap" data-v03-approve-proposal="true" onClick={onApprove}>Review and approve</button>
          <button type="button" className="ghost tap" onClick={onReject}>Reject</button>
        </>
      ) : null}
      {autoRefund && !proposal.approved ? <p className="muted">The seller refunded you in full. No action needed.</p> : null}
      {topUp && buyer && sellerSigned && (proposal.approved || proposal.from === 'buyer') ? (
        <button type="button" className="primary tap" data-v03-complete-topup="true" onClick={onComplete}>Complete the top-up</button>
      ) : null}
      {topUp && buyer && topUpCoinsListed(summary, proposal) ? (
        <button type="button" className="ghost tap" data-v03-withdraw-topup="true" onClick={onWithdraw}>Cancel this top-up</button>
      ) : null}
      {proposal.approved && !topUp ? (
        <p className="muted">{autoRefund ? 'Full refund on its way. No action needed.' : 'Approved. Waiting for the contract.'}</p>
      ) : null}
      {proposal.approved && topUp && !sellerSigned ? <p className="muted">Approved. Waiting for the top-up signatures.</p> : null}
    </article>
  )
}

function messageBodies(summary: TradeSummary) {
  return [
    ...summary.record.received,
    ...summary.record.sent.map(({ rumor }) => {
      try {
        return JSON.parse(rumor.content) as { type?: string; re?: string; body?: { contract?: Record<string, unknown> } }
      } catch {
        return {}
      }
    }),
  ]
}

function sellerSignedTopUp(summary: TradeSummary, proposal: Proposal): boolean {
  return messageBodies(summary).some((message) => {
    const contract = message.body?.contract as { tx?: unknown; step?: unknown; proposal?: unknown } | undefined
    if (!contract || typeof contract.tx !== 'string') return false
    if (message.type === 'approve' && message.re === proposal.id) return true
    return message.type === 'lock' && contract.step === 'topup-sign' && contract.proposal === proposal.id
  })
}

function topUpCoinsListed(summary: TradeSummary, proposal: Proposal): boolean {
  const bodies = [proposal.message.body.contract, ...messageBodies(summary).filter((message) => message.re === proposal.id).map((message) => message.body?.contract)]
  return bodies.some((data) => data && typeof data === 'object' && Array.isArray((data as { coins?: unknown }).coins))
}

function txidOf(place: Place): string {
  return 'txid' in place ? place.txid : ''
}

function proposalWords(proposal: Proposal, summary: TradeSummary): string {
  if (proposal.action.kind === 'settle') {
    const { allocation } = proposal.action
    return `This settlement ends the trade. ${allocationWords(summary.record.role, allocation)}`
  }
  const next = proposal.action.next
  const view = termsView(next)
  const before = summary.trade.agreement ? bondParams(summary.trade.agreement).advance : 0
  const paidNow = bondParams(next).advance - before
  const topUp = proposal.action.topUp
  if (topUp) {
    const beforeTotal = summary.trade.agreement ? termsView(summary.trade.agreement).locked : view.locked - topUp
    return `This top-up continues the trade. ${topUpPreviewWords({
      role: summary.record.role,
      topUp,
      newPrice: next.price,
      newTotal: view.locked,
      fee: 0,
      change: null,
    })} Current total locked: ${beforeTotal} sats. ${releasePreviewWords(summary.record.role, view.release)}`
  }
  const preview = amendPreviewWords(summary.record.role, next.price, bondParams(next).buyerDeposit)
  return `This change continues the trade. ${preview}. ${releasePreviewWords(summary.record.role, view.release)}${paidNow ? ` Early payout now: ${paidNow} sats. A later refund does not return that payout.` : ''}`
}
