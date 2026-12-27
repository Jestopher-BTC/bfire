import { useEffect, useMemo, useState } from 'react'
import { useAppState } from '../state/AppState'
import { createSwapAdapter, type SwapAdapter } from '../ark/swap'
import { canLockWithBalance, chooseFillChunk, fillProgress, lockupNeed, planFillChunk } from '../ark/partialFill'
import { lightningSolverLimitsFor } from '../ark/solverLimits'
import { openPendingSwapIn } from '../ark/recoveryStore'
import { swapInQuote } from '../lib/bolt11'
import { formatSats } from '../lib/format'
import { LightningInvoiceCard } from './LightningInvoiceCard'
import { ARKADE_DUST_SATS } from '../protocol/constants'
import { useSwapInWatch } from '../hooks/useSwapInWatch'

export function LightningFundingPanel({
  lockSats,
  onReadyChange,
}: {
  lockSats: number
  onReadyChange?: (ready: boolean) => void
}) {
  const { sandbox, arkWallet, arkStatus, arkOpening, refreshArkWallet } = useAppState()
  const limits = lightningSolverLimitsFor()
  const walletSyncing = Boolean(arkOpening || (!sandbox && arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats ?? 0
  const need = lockupNeed({ lockSats, balanceSats, dustSats: ARKADE_DUST_SATS })
  const progress = fillProgress(balanceSats, Math.max(lockSats, balanceSats + need.remainingSats))
  const plan = planFillChunk(need.remainingSats, limits)
  const [chunkSats, setChunkSats] = useState(plan.defaultChunkSats)
  const [custom, setCustom] = useState('')
  const [adapter, setAdapter] = useState<SwapAdapter | null>(null)
  const [invoice, setInvoice] = useState('')
  const [swapId, setSwapId] = useState('')
  const [quote, setQuote] = useState<{ netSats: number; invoiceSats: number; feeSats: number } | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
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

  const parsedCustom = useMemo(() => Number.parseInt(custom, 10), [custom])

  useEffect(() => {
    const pending = openPendingSwapIn()
    if (!pending?.invoice) return
    setInvoice(pending.invoice)
    setSwapId(pending.id)
    const nextQuote = swapInQuote(pending.netSats ?? pending.amountSats, pending.invoice)
    setQuote(nextQuote)
    setStatus(`Scan or copy this invoice. After it pays, this wallet should gain ${formatSats(nextQuote.netSats)}.`)
  }, [])

  if (sandbox) return null

  async function createInvoice(amount = chunkSats) {
    if (!adapter) return
    const nextAmount = chooseFillChunk(amount, need.remainingSats, limits)
    if (nextAmount <= 0) return
    setBusy(true)
    setStatus('')
    try {
      const request = await adapter.receiveLightning(nextAmount)
      setInvoice(request.invoice)
      setSwapId(request.swapId ?? openPendingSwapIn()?.id ?? '')
      setQuote({ netSats: request.netSats, invoiceSats: request.invoiceSats, feeSats: request.feeSats })
      setStatus(`Scan or copy this invoice. After it pays, this wallet should gain ${formatSats(request.netSats)}.`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not create a Lightning invoice.')
    } finally {
      setBusy(false)
    }
  }

  const showFundingControls = need.remainingSats > 0 || Boolean(invoice)

  return (
    <article className="panel stack" data-lightning-funding="true">
      <p className="kicker">Fund this lock</p>
      <h2>Lightning funding</h2>
      <p>
        Embedded wallet balance:{' '}
        <strong>{walletSyncing ? 'Syncing wallet balance…' : formatSats(balanceSats)}</strong>
      </p>
      <p>
        Lock needs <strong>{formatSats(lockSats)}</strong>
        {need.remainingSats
          ? `. Still needed: ${formatSats(need.remainingSats)} (includes the ${ARKADE_DUST_SATS}-sat dust floor when leftover change would be too small).`
          : '. Your wallet already covers this lock.'}
      </p>
      <p className="muted">
        Funded {formatSats(progress.fundedSats)} / {formatSats(progress.targetSats)} · remaining{' '}
        {formatSats(need.remainingSats)}
      </p>
      {showFundingControls ? (
        <>
          {need.remainingSats > 0 ? (
            <>
              <p className="muted">
                Large Lightning payments can fail on solver limits ({formatSats(limits.minSats)}–
                {formatSats(limits.maxSats)} per swap) or routing liquidity. Fund in smaller invoices if needed.
              </p>
              <div className="role-switch" role="group" aria-label="Funding chunk presets">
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
                Custom chunk in sats
                <input
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  inputMode="numeric"
                  placeholder={String(plan.defaultChunkSats)}
                />
              </label>
              <button
                type="button"
                className="primary tap"
                disabled={!adapter || busy}
                onClick={() => void createInvoice(Number.isInteger(parsedCustom) && parsedCustom > 0 ? parsedCustom : chunkSats)}
              >
                {busy ? 'Creating invoice…' : 'Create Lightning swap-in invoice'}
              </button>
            </>
          ) : (
            <p>Lock is enabled. After this trade settles, withdraw immediately to your Lightning Address. BFire is for active trades, not storage.</p>
          )}
          {invoice ? (
            <LightningInvoiceCard
              invoice={invoice}
              netSats={quote?.netSats}
              invoiceSats={quote?.invoiceSats}
              feeSats={quote?.feeSats}
              phase={watch.phase}
              surface="trade"
              failure={watch.progress?.failure}
              onRetry={() => void createInvoice(quote?.netSats ?? chunkSats)}
            />
          ) : null}
          <button type="button" className="ghost tap" onClick={() => void refreshArkWallet()} disabled={!arkWallet}>
            Refresh balance
          </button>
        </>
      ) : (
        <p>Lock is enabled. After this trade settles, withdraw immediately to your Lightning Address. BFire is for active trades, not storage.</p>
      )}
      {status && watch.phase === 'waiting' ? <p>{status}</p> : null}
    </article>
  )
}
