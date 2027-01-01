import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { subscribeV03DeskLoaded, v03DeskLoaded } from '../ark/v03Reserved'
import { useAppState } from '../state/AppState'
import { createSwapAdapter, type SwapAdapter } from '../ark/swap'
import { canLockWithBalance, chooseFillChunk, lockupNeed, planFillChunk } from '../ark/partialFill'
import { lightningSolverLimitsFor } from '../ark/solverLimits'
import { openPendingSwapIn } from '../ark/recoveryStore'
import { swapInQuote } from '../lib/bolt11'
import { formatSats } from '../lib/format'
import { formatSatsWithUsd } from '../lib/btcPrice'
import { withLightningInvoiceTimeout } from '../lib/lightningInvoiceTimeout'
import { LightningInvoiceCard } from './LightningInvoiceCard'
import { LightningBusyLabel, LightningInvoiceError, LightningInvoiceLoading } from './LightningInvoiceLoading'
import { ARKADE_DUST_SATS } from '../protocol/constants'
import { useSwapInWatch } from '../hooks/useSwapInWatch'

/** The credit message can arrive before the balance does. */
const BALANCE_POLL_MS = 2_000

/**
 * Collects the Lightning payment for a deposit.
 *
 * With `autoPay` on, the user already confirmed the lock. The panel creates each invoice itself,
 * and the trade page locks the deposit when the balance covers it.
 */
export function LightningFundingPanel({
  lockSats,
  autoPay = false,
  onReadyChange,
  onStopAutoPay,
}: {
  lockSats: number
  autoPay?: boolean
  onReadyChange?: (ready: boolean) => void
  onStopAutoPay?: () => void
}) {
  const { sandbox, arkWallet, arkStatus, arkOpening, refreshArkWallet } = useAppState()
  const deskLoaded = useSyncExternalStore(subscribeV03DeskLoaded, v03DeskLoaded, () => false)
  const limits = lightningSolverLimitsFor()
  const walletSyncing = Boolean(arkOpening || (!sandbox && arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats ?? 0
  const { remainingSats } = lockupNeed({ lockSats, balanceSats, dustSats: ARKADE_DUST_SATS })
  const plan = planFillChunk(remainingSats, limits)
  const paymentsLeft = Math.ceil(remainingSats / limits.maxSats)
  const [chunkSats, setChunkSats] = useState(plan.defaultChunkSats)
  const [custom, setCustom] = useState('')
  const [adapter, setAdapter] = useState<SwapAdapter | null>(null)
  const [invoice, setInvoice] = useState('')
  const [swapId, setSwapId] = useState('')
  const [quote, setQuote] = useState<{ netSats: number; invoiceSats: number; feeSats: number } | null>(null)
  const [balanceAtInvoice, setBalanceAtInvoice] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const creatingRef = useRef(false)
  const ready = canLockWithBalance({ lockSats, balanceSats, dustSats: ARKADE_DUST_SATS })
  const watch = useSwapInWatch({
    adapter,
    swapId,
    invoice,
    surface: 'trade',
    netSats: quote?.netSats,
    onCredited: () => {
      void refreshArkWallet()
    },
  })

  useEffect(() => {
    onReadyChange?.(sandbox ? true : ready)
  }, [onReadyChange, ready, sandbox])

  useEffect(() => {
    setChunkSats(plan.defaultChunkSats)
  }, [plan.defaultChunkSats])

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
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not reach the Lightning service.')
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

  const parsedCustom = useMemo(() => Number.parseInt(custom, 10), [custom])

  useEffect(() => {
    const pending = openPendingSwapIn()
    if (!pending?.invoice) return
    setInvoice(pending.invoice)
    setSwapId(pending.id)
    setQuote(swapInQuote(pending.netSats ?? pending.amountSats, pending.invoice))
  }, [])

  async function createInvoice(amount: number) {
    if (!adapter || creatingRef.current) return
    const nextAmount = chooseFillChunk(amount, remainingSats, lightningSolverLimitsFor())
    if (nextAmount <= 0) return
    creatingRef.current = true
    setBusy(true)
    setError('')
    setInvoice('')
    setSwapId('')
    setQuote(null)
    setBalanceAtInvoice(balanceSats)
    try {
      const request = await withLightningInvoiceTimeout(adapter.receiveLightning(nextAmount))
      setInvoice(request.invoice)
      setSwapId(request.swapId ?? openPendingSwapIn()?.id ?? '')
      setQuote({ netSats: request.netSats, invoiceSats: request.invoiceSats, feeSats: request.feeSats })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create a Lightning invoice.')
    } finally {
      creatingRef.current = false
      setBusy(false)
    }
  }

  // Ask for the next payment only after the last one shows in the balance, so nobody pays the same part twice.
  const lastPaymentArrived =
    watch.phase === 'credited' && balanceAtInvoice != null && balanceSats > balanceAtInvoice
  const awaitingBalance = watch.phase === 'credited' && remainingSats > 0 && !lastPaymentArrived
  useEffect(() => {
    if (!awaitingBalance) return
    const timer = window.setInterval(() => void refreshArkWallet(), BALANCE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [awaitingBalance, refreshArkWallet])
  const needsInvoice =
    autoPay && Boolean(adapter) && !walletSyncing && !busy && !error && remainingSats > 0 && (!invoice || lastPaymentArrived)
  useEffect(() => {
    if (!needsInvoice) return
    const timer = window.setTimeout(() => void createInvoice(remainingSats), 0)
    return () => window.clearTimeout(timer)
    // createInvoice reads the current balance. needsInvoice decides when to run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsInvoice, remainingSats])

  if (sandbox) return null

  const showLoading = busy || (autoPay && remainingSats > 0 && !invoice && !error)
  const invoiceCard =
    invoice && !busy ? (
      <LightningInvoiceCard
        invoice={invoice}
        netSats={quote?.netSats}
        invoiceSats={quote?.invoiceSats}
        feeSats={quote?.feeSats}
        phase={watch.phase}
        surface="trade"
        failure={watch.progress?.failure}
        retryBusy={busy}
        onRetry={() => void createInvoice(remainingSats || (quote?.netSats ?? chunkSats))}
      />
    ) : null

  return (
    <article className="panel stack" data-lightning-funding="true" aria-busy={showLoading || undefined}>
      {autoPay ? (
        <>
          <h2>Pay your deposit</h2>
          <p>
            {remainingSats > 0
              ? `Pay this invoice from any Lightning wallet. Your deposit locks by itself when ${paymentsLeft > 1 ? 'the last payment arrives' : 'the payment arrives'}.`
              : 'Payment received. Locking your deposit…'}
          </p>
          {paymentsLeft > 1 ? (
            <p data-payments-left={paymentsLeft}>
              <strong>{paymentsLeft} payments left.</strong> Each Lightning payment can carry up to{' '}
              {formatSatsWithUsd(limits.maxSats)}. The next invoice appears after each payment.
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p>
            {walletSyncing ? (
              <>
                <span className="skeleton-block skeleton-inline" aria-hidden="true" />
                Syncing wallet balance…
              </>
            ) : (
              <>
                Wallet balance: <strong>{formatSats(balanceSats)}</strong>.{' '}
                {remainingSats > 0
                  ? `You need ${formatSatsWithUsd(remainingSats)} more to lock.`
                  : 'This covers your deposit.'}
              </>
            )}
          </p>
        </>
      )}
      {showLoading ? <LightningInvoiceLoading /> : null}
      {invoiceCard}
      {error ? (
        <LightningInvoiceError
          message={error}
          busy={busy}
          onRetry={adapter && remainingSats > 0 ? () => void createInvoice(remainingSats) : undefined}
        />
      ) : null}
      {autoPay && remainingSats > 0 && onStopAutoPay ? (
        <button type="button" className="quiet-link tap" onClick={onStopAutoPay}>
          Stop automatic lock
        </button>
      ) : null}
      <details className="advanced-box" data-disclosure="funding-options">
        <summary>Payment options ▾</summary>
        <div className="stack">
          {remainingSats > 0 ? (
            <>
              <p className="muted">
                If a large payment fails, pay in smaller parts. Each part can be {formatSats(limits.minSats)} to{' '}
                {formatSats(limits.maxSats)}.
              </p>
              <div className="role-switch" role="group" aria-label="Payment size">
                {plan.presets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={chunkSats === preset ? 'chip on tap' : 'chip tap'}
                    onClick={() => {
                      setChunkSats(preset)
                      setCustom('')
                    }}
                  >
                    {formatSats(preset)}
                  </button>
                ))}
              </div>
              <label>
                Other amount in sats
                <input
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  inputMode="numeric"
                  placeholder={String(plan.defaultChunkSats)}
                />
              </label>
              <button
                type="button"
                className="ghost tap"
                disabled={!adapter || busy}
                aria-busy={busy || undefined}
                onClick={() => void createInvoice(Number.isInteger(parsedCustom) && parsedCustom > 0 ? parsedCustom : chunkSats)}
              >
                <LightningBusyLabel idle="Create invoice for this amount" busy={busy} />
              </button>
            </>
          ) : null}
          <button type="button" className="ghost tap" onClick={() => void refreshArkWallet()} disabled={!arkWallet}>
            Refresh balance
          </button>
        </div>
      </details>
    </article>
  )
}
