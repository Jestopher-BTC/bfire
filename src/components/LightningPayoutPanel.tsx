import { useEffect, useMemo, useState } from 'react'
import { useAppState } from '../state/AppState'
import { createSwapAdapter, type LightningPayQuote, type SwapAdapter } from '../ark/swap'
import { planPartialPayout, sizeExactDrain, sizePartialPayout } from '../ark/partialPayout'
import { loadPayoutSweep, runPayoutSweep, startPayoutSweep, sweepProgress, type PayoutSweepRecord } from '../ark/payoutSweep'
import { lightningSolverLimitsFor } from '../ark/solverLimits'
import { isLightningAddress } from '../lib/lightning'
import { formatSats } from '../lib/format'
import { loadAutoWithdraw, saveAutoWithdraw } from '../lib/autoWithdraw'
import { ARKADE_DUST_SATS } from '../protocol/constants'

export function LightningPayoutPanel({
  heading = 'Withdraw to Lightning',
  compact = false,
}: {
  heading?: string
  compact?: boolean
}) {
  const { sandbox, session, arkWallet, arkStatus, arkOpening, refreshArkWallet } = useAppState()
  const saved = session?.lud16 ?? ''
  const limits = lightningSolverLimitsFor()
  const walletSyncing = Boolean(arkOpening || (!sandbox && arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats ?? 0
  const [destination, setDestination] = useState(saved)
  const [amount, setAmount] = useState('')
  const [quote, setQuote] = useState<LightningPayQuote | null>(null)
  const [adapter, setAdapter] = useState<SwapAdapter | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [autoWithdraw, setAutoWithdraw] = useState(() => loadAutoWithdraw())
  const [sweep, setSweep] = useState<PayoutSweepRecord | null>(() => loadPayoutSweep())
  const parsedAmount = useMemo(() => Number.parseInt(amount, 10), [amount])
  const drain = sizeExactDrain({ balanceSats, limits, dustSats: ARKADE_DUST_SATS })
  const progress = sweepProgress(sweep)

  useEffect(() => {
    if (saved && !destination) setDestination(saved)
  }, [saved, destination])

  useEffect(() => {
    if (sandbox || !arkWallet) return
    let cancelled = false
    void createSwapAdapter({ wallet: arkWallet.wallet, network: arkWallet.network, mode: 'live' })
      .then((next) => {
        if (cancelled) {
          void next.dispose()
          return
        }
        setAdapter(next)
      })
      .catch((error: unknown) => {
        if (!cancelled) setStatus(error instanceof Error ? error.message : 'Lightning solver unreachable')
      })
    return () => {
      cancelled = true
    }
  }, [arkWallet, sandbox])

  useEffect(() => {
    return () => {
      void adapter?.dispose()
    }
  }, [adapter])

  useEffect(() => {
    if (!adapter?.quotePayLightning || !isLightningAddress(destination) || !parsedAmount) {
      setQuote(null)
      return
    }
    let cancelled = false
    void adapter
      .quotePayLightning(destination, parsedAmount)
      .then((next) => {
        if (!cancelled) setQuote(next)
      })
      .catch(() => {
        if (!cancelled) setQuote(null)
      })
    return () => {
      cancelled = true
    }
  }, [adapter, destination, parsedAmount])

  if (sandbox) {
    return (
      <article className="panel stack">
        <h2>{heading}</h2>
        <p>Practice mode keeps payouts simulated. Switch to Live mode to withdraw real sats.</p>
      </article>
    )
  }

  async function runSweep(drainAll: boolean, requested?: number) {
    if (!adapter) return
    if (!isLightningAddress(destination)) {
      setStatus('Enter a Lightning Address like you@strike.me')
      return
    }
    setBusy(true)
    setStatus(drainAll ? 'Withdrawing available balance…' : 'Sending Lightning payout…')
    try {
      const record = startPayoutSweep({
        destination,
        balanceSats,
        requestedReceiveSats: requested,
        drain: drainAll,
        limits,
        dustSats: ARKADE_DUST_SATS,
      })
      setSweep(record)
      if (!record.chunks.length) {
        setStatus('Nothing to withdraw after solver limits, fees, and the 330-sat dust floor.')
        return
      }
      const finished = await runPayoutSweep({ adapter, record, limits })
      setSweep(finished)
      await refreshArkWallet()
      const next = sweepProgress(finished)
      setStatus(
        next.remainingSats
          ? `Sent ${formatSats(next.sentSats)} of ${formatSats(next.totalSats)}. Remaining payout ${formatSats(next.remainingSats)}.`
          : `Sent ${formatSats(next.sentSats)} to ${destination}. Confirm the payment in your Lightning wallet.`,
      )
    } catch (error) {
      setSweep(loadPayoutSweep())
      setStatus(
        error instanceof Error
          ? `${error.message} You can retry with a smaller chunk; already submitted chunks will not be paid twice.`
          : 'Lightning payout failed.',
      )
    } finally {
      setBusy(false)
    }
  }

  const partialPlan =
    Number.isInteger(parsedAmount) && parsedAmount > 0
      ? planPartialPayout({
          balanceSats,
          requestedReceiveSats: parsedAmount,
          limits,
          dustSats: ARKADE_DUST_SATS,
        })
      : null

  return (
    <article className="panel stack" data-lightning-payout="true">
      <h2>{heading}</h2>
      {!compact ? (
        <p>
          Settled trade funds land in your embedded BFire wallet. Withdraw them to your Lightning Address when you are
          ready.
        </p>
      ) : null}
      <p>
        Available: <strong>{walletSyncing ? 'Syncing wallet balance…' : formatSats(balanceSats)}</strong>
      </p>
      <label>
        Lightning Address
        <input
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
          placeholder="you@strike.me"
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      <label>
        Partial payout amount in sats
        <input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="numeric" />
      </label>
      {quote ? (
        <p className="muted">
          Live solver quote: recipient gets {formatSats(quote.receiveSats)}, wallet pays {formatSats(quote.walletCostSats)}{' '}
          including {formatSats(quote.feeSats)} fee.
        </p>
      ) : parsedAmount ? (
        <p className="muted">
          Estimated solver fee {formatSats(Math.ceil((parsedAmount * limits.feeBps) / 10_000))} at {limits.feeBps} bps.
        </p>
      ) : null}
      {partialPlan?.chunks.length ? (
        <p className="muted">
          This payout splits into {partialPlan.chunks.length} Lightning chunk
          {partialPlan.chunks.length === 1 ? '' : 's'} so leftover change stays 0 or at least {ARKADE_DUST_SATS} sats.
        </p>
      ) : null}
      {saved ? (
        <button
          type="button"
          className="primary tap"
          disabled={!adapter || busy || drain.receiveSats <= 0}
          onClick={() => {
            setDestination(saved)
            void runSweep(true)
          }}
        >
          Withdraw to {saved}
        </button>
      ) : (
        <p className="muted">Save a Lightning Address to enable one-tap withdraw.</p>
      )}
      <button
        type="button"
        className="ghost tap"
        disabled={!adapter || busy || !parsedAmount}
        onClick={() => {
          const sized = sizePartialPayout({
            balanceSats,
            requestedReceiveSats: parsedAmount,
            limits,
            dustSats: ARKADE_DUST_SATS,
          })
          void runSweep(false, sized.receiveSats || parsedAmount)
        }}
      >
        Send partial payout
      </button>
      <label className="check">
        <input
          type="checkbox"
          checked={autoWithdraw}
          onChange={(event) => {
            const next = event.target.checked
            setAutoWithdraw(next)
            saveAutoWithdraw(next)
          }}
        />
        Auto-withdraw to my Lightning Address
      </label>
      <p className="muted">
        Auto-withdraw runs while this app is open. Status stays pending until your Lightning wallet confirms the payment.
      </p>
      {sweep ? (
        <div className="stack">
          <p>
            Sweep progress: {formatSats(progress.sentSats)} / {formatSats(progress.totalSats)} · remaining{' '}
            {formatSats(progress.remainingSats)}
          </p>
          {sweep.chunks.map((chunk) => (
            <p key={chunk.id} className="muted">
              Chunk {chunk.id}: {formatSats(chunk.receiveSats)} · {chunk.status}
              {chunk.error ? ` · ${chunk.error}` : ''}
            </p>
          ))}
          {progress.remainingSats > 0 ? (
            <button type="button" className="ghost tap" disabled={!adapter || busy} onClick={() => void runSweep(sweep.drain)}>
              Retry remaining chunks
            </button>
          ) : null}
        </div>
      ) : null}
      {status ? <p>{status}</p> : null}
    </article>
  )
}
