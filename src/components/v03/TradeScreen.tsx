import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { applyAmend } from '../../protocol/v03/agreement'
import { lockBlocker } from '../../protocol/v03/consent'
import { bondEscrow1, bondParams, DUST_SATS } from '../../ark/bondEscrow1/terms'
import { TradeConfirmModal } from '../TradeConfirmModal'
import { TermsCard } from './TermsCard'
import { ChatPanel } from './ChatPanel'
import { DeliveryPanel } from './DeliveryPanel'
import { BitcoinPayoutHook } from './BitcoinPayoutHook'
import { BackupPanel } from './BackupPanel'
import { useV03 } from './runtime'
import { listingDifferences, listingPriceSats, listingTitle, readListingBond, termsView } from './offerTerms'
import { faultWords, stateWords } from './words'
import { v03BackupSaved } from '../../lib/v03Backup'
import { v03WatcherUrl } from '../../lib/v03Watcher'
import type { Place } from '../../state/v03/record'
import { BOND_ESCROW_1 } from '../../ark/bondEscrow1/terms'
import { readV03Listing } from '../../protocol/v03/listing'
import type { Amend } from '../../protocol/v03/types'
import type { Proposal } from '../../protocol/v03/trade'
import type { PayoutDeadline, TradeSummary } from '../../state/v03/desk'
import { FEE_WALLET_REFRESH_MS } from './FeeWalletPanel'
import { whenWords } from './words'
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
  const fault = faultWords(record.fault)
  const [payout, setPayout] = useState<PayoutDeadline | null>(null)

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

  useEffect(() => {
    if (!desk || record.place.kind !== 'published') {
      setPayout(null)
      return
    }
    let cancelled = false
    async function load() {
      const next = await desk!.payoutDeadline(record.id)
      if (!cancelled) setPayout(next)
    }
    void load()
    const timer = window.setInterval(() => void load(), FEE_WALLET_REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [desk, record.id, record.place.kind])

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
  const differences = bond
    ? listingDifferences(bond, { price: trade.offer.price, params: trade.offer.params }, listingPriceSats(listingEvent))
    : []

  return (
    <section className="stack v03-trade" data-v03-trade={record.id}>
      <p className="kicker">v0.3 trade · {record.role}</p>
      <h1>{listingTitle(record.listing)}</h1>
      <p>{stateWords(trade.state, trade.reason)}</p>
      {fault ? <p className="error" data-v03-fault="true">{fault}</p> : null}
      {!v03WatcherUrl() && (record.place.kind === 'locked' || record.place.kind === 'published') ? (
        <p className="notice" data-v03-no-watcher="true">This build has no watcher. The trade still works. Keep this app open so this device can check Bitcoin.</p>
      ) : null}
      {record.restored ? (
        <p className="notice">This trade came from a restore. It will not start a lock. If the funds are not locked, start a new trade.</p>
      ) : null}
      <TermsCard terms={terms} role={record.role} now={now} />
      {differences.map((line) => <p key={line} className="notice" data-v03-listing-diff="true">{line}</p>)}

      {record.role === 'seller' && trade.state === 'offered' ? (
        <SellerAccept summary={summary} now={now} differences={differences} onAccept={() => run(() => runtime.desk!.accept(record.id))} onReject={() => run(() => runtime.desk!.reject(record.id))} />
      ) : null}

      {record.role === 'buyer' && trade.state === 'accepted' && !record.lockApproved ? (
        <BuyerLateLock summary={summary} now={now} onApprove={() => run(() => runtime.desk!.approveLock(record.id))} />
      ) : null}

      {trade.state === 'offered' || trade.state === 'accepted' ? (
        <p className="muted" data-v03-lock-wait="true">
          {trade.state === 'accepted' ? (lockBlocker(trade, now) ?? (record.lockApproved ? 'The funds lock after both sides are ready. Keep this app open.' : 'Waiting for your approval before the lock.')) : 'The funds stay unlocked until the seller accepts.'}
        </p>
      ) : null}

      {(trade.state === 'offered' || trade.state === 'accepted') && record.role === 'buyer' ? (
        <button type="button" className="ghost tap" onClick={() => void run(() => runtime.desk!.reject(record.id))}>Withdraw this offer</button>
      ) : null}

      {trade.state === 'locked' && trade.agreement ? (
        <LockedActions
          summary={summary}
          amendPrice={amendPrice}
          amendDeposit={amendDeposit}
          advanceTotal={advanceTotal}
          deadlineHours={deadlineHours}
          amendError={amendError}
          setAmendPrice={setAmendPrice}
          setAmendDeposit={setAmendDeposit}
          setAdvanceTotal={setAdvanceTotal}
          setDeadlineHours={setDeadlineHours}
          setAmendError={setAmendError}
          onConfirm={setConfirm}
          onRun={run}
          payout={payout}
        />
      ) : null}

      {openProposals.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          summary={summary}
          payout={payout}
          onApprove={() => setConfirm({
            title: 'Approve this proposal',
            body: proposalWords(proposal, summary, payout),
            run: () => run(() => runtime.desk!.approve(record.id, proposal.id)),
          })}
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
  summary,
  now,
  differences,
  onAccept,
  onReject,
}: {
  summary: TradeSummary
  now: number
  differences: string[]
  onAccept: () => void
  onReject: () => void
}) {
  const [review, setReview] = useState(false)
  return (
    <div className="stack" data-v03-accept="true">
      {!review ? (
        <button type="button" className="primary tap" onClick={() => setReview(true)}>Review the terms</button>
      ) : (
        <>
          <TermsCard terms={{ price: summary.trade.offer.price, params: summary.trade.offer.params }} role="seller" now={now} title="Check these terms before you accept" />
          {differences.map((line) => <p key={line} className="notice">{line}</p>)}
          <button type="button" className="primary tap" data-v03-accept-confirm="true" onClick={onAccept}>Accept these terms</button>
        </>
      )}
      <button type="button" className="ghost tap" onClick={onReject}>Decline</button>
    </div>
  )
}

function BuyerLateLock({ summary, now, onApprove }: { summary: TradeSummary; now: number; onApprove: () => void }) {
  const [review, setReview] = useState(false)
  return (
    <div className="stack" data-v03-late-lock="true">
      <p className="notice">The seller answered after the offer expired. Check the terms again before the funds lock.</p>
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
  setAmendPrice,
  setAmendDeposit,
  setAdvanceTotal,
  setDeadlineHours,
  setAmendError,
  onConfirm,
  onRun,
  payout,
}: {
  summary: TradeSummary
  amendPrice: string
  amendDeposit: string
  advanceTotal: string
  deadlineHours: string
  amendError: string
  setAmendPrice: (value: string) => void
  setAmendDeposit: (value: string) => void
  setAdvanceTotal: (value: string) => void
  setDeadlineHours: (value: string) => void
  setAmendError: (value: string) => void
  onConfirm: (value: { title: string; body: string; confirmLabel?: string; run: () => Promise<void> }) => void
  onRun: (task: () => Promise<void>) => Promise<void>
  payout: PayoutDeadline | null
}) {
  const runtime = useV03()
  const { record, trade } = summary
  const agreement = trade.agreement!
  const refund = bondEscrow1.refund(agreement)
  const release = bondEscrow1.release(agreement)
  const onBitcoin = record.place.kind === 'published'
  const payoutNote = onBitcoin ? bitcoinPayoutNote(payout) : ''
  const refundNote = onBitcoin ? bitcoinPayoutNote(payout) : ''

  function proposeAmend() {
    setAmendError('')
    const params = bondParams(agreement)
    const amend: Amend = { params: {} }
    if (amendPrice) amend.price = Number(amendPrice)
    if (amendDeposit) amend.params = { ...amend.params, buyerDeposit: Number(amendDeposit) }
    if (advanceTotal) amend.params = { ...amend.params, advance: Number(advanceTotal) }
    if (deadlineHours) amend.params = { ...amend.params, deadline: params.deadline + Number(deadlineHours) * 3600 }
    const next = applyAmend(agreement, amend, trade.profile)
    if (!next.ok) {
      setAmendError(next.error)
      return
    }
    const nextView = termsView(next.value)
    const before = termsView(agreement)
    const paidNow = bondParams(next.value).advance - params.advance
    const changes = [
      next.value.price !== agreement.price ? `Price ${agreement.price} → ${next.value.price} sats.` : '',
      bondParams(next.value).buyerDeposit !== params.buyerDeposit ? `Buyer deposit ${params.buyerDeposit} → ${bondParams(next.value).buyerDeposit} sats.` : '',
      paidNow ? `Early payout now: ${paidNow} sats. A later refund does not return that payout.` : '',
      bondParams(next.value).deadline !== params.deadline ? `Deadline moves later.` : '',
    ].filter(Boolean)
    onConfirm({
      title: 'Propose this change',
      body: `The trade continues. ${changes.join(' ')} New release: buyer ${nextView.release.buyer} sats, seller ${nextView.release.seller} sats. Current release: buyer ${before.release.buyer} sats, seller ${before.release.seller} sats.`,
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
            body: `This ends the trade. Buyer gets ${release.buyer} sats. Seller gets ${release.seller} sats.${payoutNote}`,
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
          body: `This ends the trade if the other person agrees. Buyer gets ${refund.buyer} sats. Seller gets ${refund.seller} sats.${refundNote}`,
          run: () => onRun(() => runtime.desk!.propose(record.id, { allocation: refund })),
        })}
      >
        Ask for a refund
      </button>
      {onBitcoin ? (
        <p className="notice" data-v03-no-amend="true">The funds are on Bitcoin. The terms cannot change. Release and refund still work, and they are final.</p>
      ) : (
        <article className="panel stack">
          <h2>Change the terms</h2>
          <p className="muted">The trade continues. An early payout must be at least {DUST_SATS} sats and less than the seller deposit. Enter the new total already paid to the seller.</p>
          <label>New price in sats<input inputMode="numeric" value={amendPrice} onChange={(event) => setAmendPrice(event.target.value)} /></label>
          <label>New buyer deposit in sats<input inputMode="numeric" value={amendDeposit} onChange={(event) => setAmendDeposit(event.target.value)} /></label>
          <label>New early payout total in sats<input inputMode="numeric" value={advanceTotal} onChange={(event) => setAdvanceTotal(event.target.value)} /></label>
          <label>Add hours to the deadline<input inputMode="numeric" value={deadlineHours} onChange={(event) => setDeadlineHours(event.target.value)} /></label>
          <button type="button" className="ghost tap" onClick={proposeAmend}>Review this change</button>
          {amendError ? <p className="error">{amendError}</p> : null}
        </article>
      )}
    </div>
  )
}

function ProposalCard({
  proposal,
  summary,
  payout,
  onApprove,
  onReject,
}: {
  proposal: Proposal
  summary: TradeSummary
  payout: PayoutDeadline | null
  onApprove: () => void
  onReject: () => void
}) {
  const mine = proposal.from === summary.record.role
  return (
    <article className="panel stack" data-v03-proposal={proposal.id}>
      <h2>{mine ? 'Your proposal' : 'A proposal for you'}</h2>
      <p>{proposalWords(proposal, summary, payout)}</p>
      {!mine && !proposal.approved ? (
        <>
          <button type="button" className="primary tap" data-v03-approve-proposal="true" onClick={onApprove}>Review and approve</button>
          <button type="button" className="ghost tap" onClick={onReject}>Reject</button>
        </>
      ) : null}
      {proposal.approved ? <p className="muted">Approved. Waiting for the contract.</p> : null}
    </article>
  )
}

function txidOf(place: Place): string {
  return 'txid' in place ? place.txid : ''
}

function bitcoinPayoutNote(payout: PayoutDeadline | null): string {
  const last = payout?.kind === 'ready' && payout.at !== null ? ` Last safe time: ${whenWords(payout.at)}.` : payout?.text ? ` ${payout.text}` : ''
  const fallback = payout?.fallbackOpen ? ' The fallback is already valid.' : ''
  return ` This signature is final.${last}${fallback}`
}

function proposalWords(proposal: Proposal, summary: TradeSummary, payout: PayoutDeadline | null = null): string {
  if (proposal.action.kind === 'settle') {
    const { allocation } = proposal.action
    const bitcoin = summary.record.place.kind === 'published' ? bitcoinPayoutNote(payout) : ''
    return `This settlement ends the trade. Buyer gets ${allocation.buyer} sats. Seller gets ${allocation.seller} sats.${bitcoin}`
  }
  const next = proposal.action.next
  const view = termsView(next)
  const before = summary.trade.agreement ? bondParams(summary.trade.agreement).advance : 0
  const paidNow = bondParams(next).advance - before
  return `This change continues the trade. New release: buyer ${view.release.buyer} sats, seller ${view.release.seller} sats.${paidNow ? ` Early payout now: ${paidNow} sats. A later refund does not return that payout.` : ''}`
}
