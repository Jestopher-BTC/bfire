import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { subscribeV03DeskLoaded, v03DeskLoaded } from '../ark/v03Reserved'
import { useAppState } from '../state/AppState'
import { createSwapAdapter, type LightningPayQuote, type SwapAdapter } from '../ark/swap'
import { payoutChunkUiStatus, planPartialPayout, sizeExactDrain, sizeExactDrainFromQuotes, sizePartialPayoutFromQuotes } from '../ark/partialPayout'
import { loadPayoutSweep, reconcilePayoutSweep, runPayoutSweep, startPayoutSweep, sweepProgress, type PayoutSweepRecord } from '../ark/payoutSweep'
import { lightningSolverLimitsFor } from '../ark/solverLimits'
import { isInvoiceExpiredFailure, solverExpiryErrorMessage } from '../ark/invoiceExpiry'
import { isLightningAddress } from '../lib/lightning'
import { bolt11AmountSats, isBolt11Invoice, normalizeBolt11Invoice } from '../lib/bolt11'
import { formatSats } from '../lib/format'
import { AUTO_WITHDRAW_PAUSED_NOTE, loadAutoWithdraw, saveAutoWithdraw, shouldPauseAutoWithdraw } from '../lib/autoWithdraw'
import { loadPendingSwaps } from '../ark/recoveryStore'
import { ARKADE_DUST_SATS } from '../protocol/constants'
import { reservedForTradesNote, summarizeWalletBalances } from '../lib/walletBalance'

export function LightningPayoutPanel({
  heading = 'Withdraw to Lightning',
  compact = false,
}: {
  heading?: string
  compact?: boolean
}) {
  const { sandbox, session, arkWallet, arkStatus, arkOpening, refreshArkWallet, trades } = useAppState()
  const deskLoaded = useSyncExternalStore(subscribeV03DeskLoaded, v03DeskLoaded, () => false)
  const balanceSummary = summarizeWalletBalances(arkStatus?.balanceSats, trades ?? [], session)
  const reservedSats = balanceSummary.reservedSats
  const readySats = balanceSummary.readyToWithdrawSats
  const saved = session?.lud16 ?? ''
  const limits = lightningSolverLimitsFor()
  const walletSyncing = Boolean(arkOpening || (!sandbox && arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats ?? 0
  const [destination, setDestination] = useState(saved)
  const [amount, setAmount] = useState('')
  const [quote, setQuote] = useState<LightningPayQuote | null>(null)
  const [drainQuote, setDrainQuote] = useState<{ receiveSats: number; walletCostSats: number; leftoverSats: number } | null>(null)
  const [adapter, setAdapter] = useState<SwapAdapter | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [autoWithdraw, setAutoWithdraw] = useState(() => loadAutoWithdraw())
  const [sweep, setSweep] = useState<PayoutSweepRecord | null>(() => reconcilePayoutSweep(loadPayoutSweep()))
  const [pendingSwaps, setPendingSwaps] = useState(() => loadPendingSwaps())
  const autoWithdrawPaused = shouldPauseAutoWithdraw(trades ?? [], pendingSwaps)
  const parsedAmount = useMemo(() => Number.parseInt(amount, 10), [amount])
  const trimmedDestination = destination.trim()
  const invoiceDestination = isBolt11Invoice(trimmedDestination)
  const lightningAddressOk = isLightningAddress(trimmedDestination)
  const invoiceSats = invoiceDestination ? bolt11AmountSats(trimmedDestination) : null
  const invoiceHasAmount = invoiceSats != null && invoiceSats > 0
  const invoicePaySats = invoiceHasAmount ? invoiceSats : Number.isInteger(parsedAmount) && parsedAmount > 0 ? parsedAmount : 0
  const invoiceAffordable = invoicePaySats > 0 && invoicePaySats <= balanceSats
  const partialAmountOk = Number.isInteger(parsedAmount) && parsedAmount > 0
  const estimatedDrain = sizeExactDrain({ balanceSats, limits, dustSats: ARKADE_DUST_SATS })
  const drain = drainQuote ?? estimatedDrain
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
  }, [arkWallet, sandbox, deskLoaded])

  useEffect(() => {
    return () => {
      void adapter?.dispose()
    }
  }, [adapter])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = reconcilePayoutSweep(loadPayoutSweep())
      if (next) setSweep(next)
      setPendingSwaps(loadPendingSwaps())
    }, 2_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!adapter?.quotePayLightning || !isLightningAddress(trimmedDestination) || invoiceDestination || !parsedAmount) {
      setQuote(null)
      return
    }
    let cancelled = false
    void adapter
      .quotePayLightning(trimmedDestination, parsedAmount)
      .then((next) => {
        if (!cancelled) setQuote(next)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setQuote(null)
          if (isInvoiceExpiredFailure(error)) setStatus(solverExpiryErrorMessage(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [adapter, trimmedDestination, parsedAmount, invoiceDestination])

  useEffect(() => {
    if (!adapter?.quotePayLightning || !isLightningAddress(trimmedDestination) || invoiceDestination || balanceSats < limits.minSats) {
      setDrainQuote(null)
      return
    }
    let cancelled = false
    void sizeExactDrainFromQuotes({
      balanceSats,
      limits,
      dustSats: ARKADE_DUST_SATS,
      quote: async (receiveSats) => {
        const live = await adapter.quotePayLightning!(trimmedDestination, receiveSats)
        return { receiveSats: live.receiveSats, feeSats: live.feeSats, walletCostSats: live.walletCostSats }
      },
    })
      .then((sized) => {
        if (!cancelled) setDrainQuote(sized)
      })
      .catch(() => {
        if (!cancelled) setDrainQuote(null)
      })
    return () => {
      cancelled = true
    }
  }, [adapter, trimmedDestination, balanceSats, limits.minSats, limits.maxSats, limits.feeBps, invoiceDestination])

  if (sandbox) {
    return (
      <article className="panel stack">
        <h2>{heading}</h2>
        <p>Practice mode keeps payouts simulated. Switch to Live mode to withdraw real sats.</p>
      </article>
    )
  }

  async function runSweep(
    drainAll: boolean,
    requested?: number,
    retryFailed = false,
    payoutDestination = destination.trim(),
  ) {
    if (!adapter) return
    const trimmedPayoutDestination = payoutDestination.trim()
    const invoicePayout = isBolt11Invoice(trimmedPayoutDestination)
    const lightningPayout = isLightningAddress(trimmedPayoutDestination)
    if (reservedSats > 0) {
      // Coin selection cannot tell reserved funding coins apart, so hold every payout until the escrow locks or the trade ends.
      setStatus(`${reservedForTradesNote(reservedSats, balanceSummary.reservedTrades.length)} Withdrawals resume once it locks or the trade ends.`)
      return
    }
    if (!lightningPayout && !invoicePayout) {
      setStatus('Enter a Lightning Address like you@strike.me or paste a BOLT11 invoice')
      return
    }
    setBusy(true)
    setStatus(drainAll ? 'Withdrawing available balance…' : 'Sending Lightning payout…')
    try {
      if (invoicePayout) {
        const invoice = normalizeBolt11Invoice(trimmedPayoutDestination)
        const paySats = bolt11AmountSats(invoice) ?? requested
        await adapter.payLightning(invoice, paySats)
        await refreshArkWallet()
        setStatus(`Paid ${paySats ? formatSats(paySats) : 'the invoice'} to the pasted BOLT11 invoice.`)
        return
      }
      const record = await startPayoutSweep({
        destination: trimmedPayoutDestination,
        balanceSats,
        requestedReceiveSats: requested,
        drain: drainAll,
        limits,
        dustSats: ARKADE_DUST_SATS,
        adapter,
        retryFailed,
      })
      setSweep(record)
      if (!record.chunks.length) {
        setStatus('Nothing to withdraw after solver limits, fees, and the 330-sat dust floor.')
        return
      }
      const finished = await runPayoutSweep({ adapter, record, limits, balanceSats })
      const reconciled = reconcilePayoutSweep(finished) ?? finished
      setSweep(reconciled)
      await refreshArkWallet()
      const next = sweepProgress(reconciled)
      setStatus(
        next.remainingSats
          ? `Sent ${formatSats(next.sentSats)} of ${formatSats(next.totalSats)}. Remaining payout ${formatSats(next.remainingSats)}.`
          : `Sent ${formatSats(next.sentSats)} to ${trimmedPayoutDestination}. Confirm the payment in your Lightning wallet.`,
      )
    } catch (error) {
      setSweep(reconcilePayoutSweep(loadPayoutSweep()))
      const message = error instanceof Error ? error.message : 'Lightning payout failed.'
      setStatus(
        isInvoiceExpiredFailure(error) || /expires too quickly/i.test(message)
          ? message
          : `${message} You can retry with a smaller amount; already submitted chunks will not be paid twice.`,
      )
    } finally {
      setBusy(false)
    }
  }

  const livePartialOk =
    Boolean(quote) &&
    quote!.walletCostSats <= balanceSats &&
    (balanceSats - quote!.walletCostSats === 0 || balanceSats - quote!.walletCostSats >= ARKADE_DUST_SATS)
  const partialPlan =
    Number.isInteger(parsedAmount) && parsedAmount > 0
      ? livePartialOk
        ? {
            chunks: [{ id: 'partial-live', receiveSats: parsedAmount, walletCostSats: quote!.walletCostSats, status: 'pending' as const }],
            receiveSats: parsedAmount,
            walletCostSats: quote!.walletCostSats,
            leftoverSats: balanceSats - quote!.walletCostSats,
            drain: false,
          }
        : planPartialPayout({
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
          Withdraw settled sats to your Lightning Address now. BFire is for active trades, not long-term storage, because
          Arkade funds have a refresh window.
        </p>
      ) : null}
      <p>
        Available:{' '}
        <strong>
          {walletSyncing ? (
            <>
              <span className="skeleton-block skeleton-inline" aria-hidden="true" />
              <span className="visually-hidden">Syncing wallet balance…</span>
            </>
          ) : (
            formatSats(reservedSats > 0 ? readySats : balanceSats)
          )}
        </strong>
      </p>
      {reservedSats > 0 ? (
        <p className="muted" data-payout-reserved-note="true">
          {formatSats(balanceSummary.walletSats)} in wallet. {reservedForTradesNote(reservedSats, balanceSummary.reservedTrades.length)}{' '}
          Withdrawals resume once it locks or the trade ends.
        </p>
      ) : null}
      <label>
        Lightning Address or BOLT11 invoice
        <input
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
          placeholder="you@strike.me or lnbc…"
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
      ) : drain.receiveSats > 0 ? (
        <p className="muted">
          Full-balance withdraw sends {formatSats(drain.receiveSats)} and leaves {formatSats(drain.leftoverSats)} after the
          live solver fee.
        </p>
      ) : null}
      {partialPlan?.chunks.length ? (
        <p className="muted">
          This payout splits into {partialPlan.chunks.length} Lightning chunk
          {partialPlan.chunks.length === 1 ? '' : 's'} so leftover change stays 0 or at least {ARKADE_DUST_SATS} sats.
        </p>
      ) : null}
      {lightningAddressOk ? (
        <button
          type="button"
          className="primary tap"
          disabled={!adapter || busy || drain.receiveSats <= 0 || reservedSats > 0}
          onClick={() => {
            void runSweep(true, undefined, false, trimmedDestination)
          }}
        >
          Withdraw to {trimmedDestination}
        </button>
      ) : invoiceDestination ? (
        <button
          type="button"
          className="primary tap"
          disabled={!adapter || busy || reservedSats > 0 || !invoiceAffordable}
          onClick={() => {
            void runSweep(false, invoiceHasAmount ? (invoiceSats ?? undefined) : parsedAmount, false, trimmedDestination)
          }}
        >
          {invoiceHasAmount && invoiceSats != null ? `Pay ${formatSats(invoiceSats)} invoice` : 'Pay invoice'}
        </button>
      ) : (
        <>
          <button type="button" className="primary tap" disabled>
            Withdraw
          </button>
          <p className="muted">
            Enter a Lightning Address or BOLT11 invoice to withdraw. You can also save a Lightning Address below for
            one-tap withdraw.
          </p>
        </>
      )}
      <button
        type="button"
        className="ghost tap"
        disabled={!adapter || busy || !lightningAddressOk || !partialAmountOk || reservedSats > 0}
        onClick={() => {
          void (async () => {
            if (!adapter?.quotePayLightning) {
              void runSweep(false, parsedAmount, false, trimmedDestination)
              return
            }
            const sized = await sizePartialPayoutFromQuotes({
              balanceSats,
              requestedReceiveSats: parsedAmount,
              limits,
              dustSats: ARKADE_DUST_SATS,
              quote: async (receiveSats) => {
                const live = await adapter.quotePayLightning!(trimmedDestination, receiveSats)
                return { receiveSats: live.receiveSats, feeSats: live.feeSats, walletCostSats: live.walletCostSats }
              },
            })
            void runSweep(false, sized.receiveSats || parsedAmount, false, trimmedDestination)
          })()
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
      {autoWithdraw && autoWithdrawPaused ? <p className="muted">{AUTO_WITHDRAW_PAUSED_NOTE}</p> : null}
      {sweep ? (
        <div className="stack">
          <p>
            Sweep progress: {formatSats(progress.sentSats)} / {formatSats(progress.totalSats)} · remaining{' '}
            {formatSats(progress.remainingSats)}
          </p>
          {sweep.chunks.map((chunk) => (
            <p key={chunk.id} className="muted">
              Chunk {chunk.id}: {formatSats(chunk.receiveSats)} · {payoutChunkUiStatus(chunk.status)}
              {chunk.error ? ` · ${chunk.error}` : ''}
            </p>
          ))}
          {progress.remainingSats > 0 ? (
            <button
              type="button"
              className="ghost tap"
              disabled={!adapter || busy || reservedSats > 0}
              onClick={() => void runSweep(sweep.drain, undefined, true, sweep.destination)}
            >
              Retry remaining chunks
            </button>
          ) : null}
        </div>
      ) : null}
      {status ? <p>{status}</p> : null}
    </article>
  )
}
