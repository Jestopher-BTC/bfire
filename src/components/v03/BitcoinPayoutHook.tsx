import { useEffect, useState } from 'react'
import { bondEscrow1, bondParams } from '../../ark/bondEscrow1/terms'
import { formatSats } from '../../lib/format'
import { OPERATOR_AWAY, type PayoutDeadline } from '../../state/v03/desk'
import type { TradeRecord } from '../../state/v03/record'
import { TradeConfirmModal } from '../TradeConfirmModal'
import { FEE_WALLET_REFRESH_MS } from './FeeWalletPanel'
import { useV03 } from './runtime'
import { whenWords } from './words'

/**
 * Screens for the fee wallet on this trade, the agreed payout on Bitcoin, and leaving Arkade.
 * Explorer reads stay off the 3-second trade load.
 */
export function BitcoinPayoutHook({ record }: { record: TradeRecord }) {
  const runtime = useV03()
  const desk = runtime.desk
  const [fees, setFees] = useState<{ address: string; balance: number; confirmed: number } | null>(null)
  const [deadline, setDeadline] = useState<PayoutDeadline | null>(null)
  const [limit, setLimit] = useState<number | null>(null)
  const [needed, setNeeded] = useState<number | null>(null)
  const [askStep, setAskStep] = useState<string | null>(null)
  const [capDraft, setCapDraft] = useState('')
  const [operatorGone, setOperatorGone] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<null | { title: string; body: string; confirmLabel: string; run: () => Promise<void> }>(null)
  const now = Math.floor(Date.now() / 1000)
  const terms = record.terms
  const deadlineAt = terms ? bondParams(terms).deadline : 0
  const lockedOrPublished = record.place.kind === 'locked' || record.place.kind === 'published'
  const published = record.place.kind === 'published' || record.place.kind === 'swept'
  const needsCap = Boolean(record.feeAsk)
  const operatorAwayLong = record.operatorAway !== undefined && now - record.operatorAway >= OPERATOR_AWAY
  const mayLeave = record.place.kind === 'locked' && (now > deadlineAt || operatorAwayLong)
  const confirmed = (fees?.confirmed ?? 0) > 0

  useEffect(() => {
    if (!desk || (!lockedOrPublished && !published)) return
    let cancelled = false
    async function load() {
      try {
        const [nextFees, nextDeadline, status] = await Promise.all([
          desk!.feeWallet(),
          record.place.kind === 'published' ? desk!.payoutDeadline(record.id) : Promise.resolve(null),
          desk!.feeStatus(record.id),
        ])
        if (cancelled) return
        setFees(nextFees)
        setDeadline(nextDeadline)
        setLimit(status?.limit ?? null)
        setNeeded(status?.needed ?? record.feeAsk?.sats ?? null)
        setAskStep(status?.step ?? record.feeAsk?.step ?? null)
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Bitcoin could not be read')
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), FEE_WALLET_REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [desk, record.id, record.place.kind, record.feeAsk?.sats, record.feeAsk?.step, lockedOrPublished, published])

  if (!desk || (!lockedOrPublished && !published)) return null

  const release = terms ? bondEscrow1.release(terms) : null
  const refund = terms ? bondEscrow1.refund(terms) : null

  async function run(task: () => Promise<void>) {
    setError('')
    try {
      await task()
      await runtime.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That step failed')
    }
  }

  return (
    <section className="panel stack" data-v03-bitcoin-payout-hook="true">
      <h2>Bitcoin payout</h2>
      {published ? (
        <p>
          The contract output is on Bitcoin. A payout signature is final. Release and refund still work, and they end the trade.
        </p>
      ) : (
        <p className="muted">The funds are locked inside Arkade. You can leave to Bitcoin if the operator is gone.</p>
      )}
      {deadline ? (
        <p data-v03-payout-deadline="true">
          {deadline.kind === 'ready' && deadline.at !== null
            ? `${deadline.text} Last safe time: ${whenWords(deadline.at)}.`
            : deadline.text}
          {deadline.fallbackOpen ? ' The fallback is already valid.' : ''}
        </p>
      ) : null}
      {release && refund && published ? (
        <p data-v03-payout-amounts="true">
          Release pays buyer {formatSats(release.buyer)} and seller {formatSats(release.seller)}.
          Refund pays buyer {formatSats(refund.buyer)} and seller {formatSats(refund.seller)}.
        </p>
      ) : null}
      {fees ? (
        <p className="muted">Fee wallet: {formatSats(fees.balance)} total, {formatSats(fees.confirmed)} confirmed.</p>
      ) : null}
      {limit !== null ? <p className="muted">This trade may spend up to {formatSats(limit)} of miner fees.</p> : null}

      {needsCap ? (
        <div className="stack" data-v03-raise-cap="true">
          <p>
            {askStep ? `The ${askStep} needs ${formatSats(needed ?? record.feeAsk!.sats)}.` : 'The fee is above the current cap.'}
            {' '}Enter a higher maximum in sats. This approval is for this trade only.
          </p>
          <label>
            New maximum in sats
            <input inputMode="numeric" value={capDraft} onChange={(event) => setCapDraft(event.target.value)} />
          </label>
          <button
            type="button"
            className="ghost tap"
            disabled={!Number.isInteger(Number(capDraft)) || Number(capDraft) < 1}
            onClick={() => {
              const maxSats = Number(capDraft)
              setConfirm({
                title: 'Raise the fee cap',
                body: `This trade may spend up to ${formatSats(maxSats)} of miner fees. The day limit still applies. This approval is for this trade only.`,
                confirmLabel: 'Raise the cap',
                run: () => run(() => desk.raiseFeeCap(record.id, maxSats)),
              })
            }}
          >
            Review the new cap
          </button>
        </div>
      ) : null}

      {mayLeave ? (
        <div className="stack" data-v03-leave="true">
          <p>
            Leaving Arkade cannot be undone. It ends all settlements inside Arkade. Miner fees come from the fee wallet
            {limit !== null ? `, up to ${formatSats(limit)} unless you raise the cap` : ''}.
          </p>
          {now <= deadlineAt ? (
            <label>
              <input type="checkbox" checked={operatorGone} onChange={(event) => setOperatorGone(event.target.checked)} />
              The operator is gone
            </label>
          ) : null}
          <button
            type="button"
            className="ghost tap"
            disabled={!confirmed || (now <= deadlineAt && !operatorGone)}
            onClick={() => setConfirm({
              title: 'Leave Arkade',
              body: `This cannot be undone. It ends all settlements inside Arkade. Miner fees come from the fee wallet${limit !== null ? `, up to ${formatSats(limit)} unless you raise the cap` : ''}.${now <= deadlineAt ? ' You confirmed that the operator is gone.' : ''}`,
              confirmLabel: 'Leave Arkade',
              run: () => run(() => desk.leaveArkade(record.id, operatorGone || now > deadlineAt)),
            })}
          >
            Leave Arkade
          </button>
          {!confirmed ? <p className="muted">Leave Arkade needs confirmed coins in the fee wallet.</p> : null}
        </div>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      {confirm ? (
        <TradeConfirmModal
          title={confirm.title}
          confirmLabel={confirm.confirmLabel}
          danger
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
