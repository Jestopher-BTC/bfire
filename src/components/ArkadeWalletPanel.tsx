import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { subscribeV03DeskLoaded, v03DeskLoaded } from '../ark/v03Reserved'
import { useAppState } from '../state/AppState'
import { qrDataUrl } from '../lib/qr'
import { formatSats } from '../lib/format'
import {
  ARKADE_NETWORK,
  addressPrefixFor,
  minSendAmountFor,
  networkLabelFor,
  operatorUrlFor,
  parseArkadeNetwork,
} from '../protocol/constants'
import { deriveMadEscrow } from '../protocol/madEscrow'
import { fundMadEscrow, getEscrowBalance } from '../ark/escrow'
import { validateArkadeSend } from '../ark/wallet'
import { createSwapAdapter, type SwapAdapter, type SwapRecordView } from '../ark/swap'
import { isPendingSwapOpen, isSwapResumable, loadPendingSwaps, openPendingSwapIn } from '../ark/recoveryStore'
import { swapInQuote } from '../lib/bolt11'
import { withLightningInvoiceTimeout } from '../lib/lightningInvoiceTimeout'
import { LightningInvoiceCard } from './LightningInvoiceCard'
import { LightningBusyLabel, LightningInvoiceError, LightningInvoiceLoading } from './LightningInvoiceLoading'
import { useSwapInWatch } from '../hooks/useSwapInWatch'
import { AdvancedSettings, SettingGroup, SettingRow } from './SettingRow'
import { LightningPayoutPanel } from './LightningPayoutPanel'
import { ONE_SIDED_ESCROW_REFUSED } from '../ark/liveEscrow'
import type { MadEscrowContract } from '../types'
import { randomSecretHex, pubkeyFromSecret } from '../nostr/keys'
import { useActionFeedback } from '../state/ActionFeedback'
import { useSwapRefundClock } from '../hooks/useSwapRefundClock'
import { reservedForTradesNote, summarizeWalletBalances } from '../lib/walletBalance'
import { isSwapRefundReady, refundReadySwaps } from '../lib/swapRefundNotify'

/** Refund locktimes are Unix seconds (or ms); show them as a local date and time. */
function formatRefundLocktime(locktime: number): string {
  const ms = locktime > 1e12 ? locktime : locktime * 1000
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? String(locktime) : date.toLocaleString()
}

function AddressBlock({
  label,
  value,
  qr,
  onCopy,
}: {
  label: string
  value: string
  qr: string
  onCopy: () => void
}) {
  return (
    <div className="stack ark-address">
      <p className="muted">{label}</p>
      <p className="mono break">{value}</p>
      {qr ? <img className="pairing-qr" src={qr} alt={`${label} QR code`} /> : null}
      <button type="button" className="ghost tap" onClick={onCopy}>
        Copy {label.toLowerCase()}
      </button>
    </div>
  )
}

export function ArkadeWalletPanel() {
  const { sandbox, session, arkWallet, arkStatus, arkError, arkOpening, refreshArkWallet, trades } = useAppState()
  const deskLoaded = useSyncExternalStore(subscribeV03DeskLoaded, v03DeskLoaded, () => false)
  const reservedSummary = summarizeWalletBalances(arkStatus?.balanceSats, trades ?? [], session)
  const { notify } = useActionFeedback()
  const [status, setStatus] = useState('')
  const [addressQr, setAddressQr] = useState('')
  const [boardingQr, setBoardingQr] = useState('')
  const [sendAddress, setSendAddress] = useState('')
  const [sendAmount, setSendAmount] = useState('')
  const [confirmSend, setConfirmSend] = useState(false)
  const [sendBusy, setSendBusy] = useState(false)
  const [escrowBuyerDraft, setEscrowBuyerDraft] = useState('')
  const escrowBuyer = escrowBuyerDraft || session?.arkPubkey || ''
  const [escrowSeller, setEscrowSeller] = useState('')
  const [escrow, setEscrow] = useState<MadEscrowContract | null>(null)
  const [escrowBalance, setEscrowBalance] = useState<number | null>(null)
  const [escrowBusy, setEscrowBusy] = useState(false)
  const [swapInAmount, setSwapInAmount] = useState('')
  const [swapOutAmount, setSwapOutAmount] = useState('')
  const [swapInvoice, setSwapInvoice] = useState('')
  const [swapId, setSwapId] = useState('')
  const [swapQuote, setSwapQuote] = useState<{ netSats: number; invoiceSats: number; feeSats: number } | null>(null)
  const [swapOutDest, setSwapOutDest] = useState(session?.lud16 ?? '')
  const [swapBusy, setSwapBusy] = useState(false)
  const [swapInBusy, setSwapInBusy] = useState(false)
  const [swapInError, setSwapInError] = useState('')
  const swapInFlight = useRef(false)
  const [adapter, setAdapter] = useState<SwapAdapter | null>(null)
  const [liveSwaps, setLiveSwaps] = useState<SwapRecordView[]>([])
  useSwapRefundClock()
  const pendingSwaps = loadPendingSwaps()
  const nowSec = Math.floor(Date.now() / 1000)
  const refundReadyCount = refundReadySwaps(pendingSwaps, nowSec).length
  const swapWatch = useSwapInWatch({
    adapter,
    swapId,
    invoice: swapInvoice,
    surface: 'payout',
    netSats: swapQuote?.netSats,
    onCredited: () => {
      void refreshArkWallet()
    },
  })

  const liveNetwork = parseArkadeNetwork(arkStatus?.network ?? arkWallet?.network ?? ARKADE_NETWORK)
  const networkLabel = networkLabelFor(liveNetwork)
  const prefix = addressPrefixFor(liveNetwork)
  const minimum = minSendAmountFor(liveNetwork)
  const operator = arkStatus?.operator || operatorUrlFor(liveNetwork)

  useEffect(() => {
    let cancelled = false
    async function paint() {
      if (!arkStatus?.address) {
        setAddressQr('')
        setBoardingQr('')
        return
      }
      const [nextAddress, nextBoarding] = await Promise.all([
        qrDataUrl(arkStatus.address),
        arkStatus.boardingAddress ? qrDataUrl(arkStatus.boardingAddress) : Promise.resolve(''),
      ])
      if (!cancelled) {
        setAddressQr(nextAddress)
        setBoardingQr(nextBoarding)
      }
    }
    void paint()
    return () => {
      cancelled = true
    }
  }, [arkStatus?.address, arkStatus?.boardingAddress])

  useEffect(() => {
    if (!arkWallet) return
    let stop: (() => void) | undefined
    let cancelled = false
    void arkWallet.notifyIncomingFunds(() => {
      void refreshArkWallet()
    }).then((unsubscribe) => {
      if (cancelled) unsubscribe()
      else stop = unsubscribe
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [arkWallet, refreshArkWallet])

  useEffect(() => {
    if (!arkWallet || sandbox) return
    let cancelled = false
    void createSwapAdapter({ wallet: arkWallet.wallet, network: arkWallet.network, mode: 'live' })
      .then(async (next) => {
        if (cancelled) {
          await next.dispose()
          return
        }
        setAdapter(next)
        setLiveSwaps(await next.listSwaps().catch(() => []))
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
    const pending = openPendingSwapIn()
    if (!pending?.invoice) return
    setSwapInvoice(pending.invoice)
    setSwapId(pending.id)
    const quote = swapInQuote(pending.netSats ?? pending.amountSats, pending.invoice)
    setSwapQuote(quote)
    setSwapInAmount(String(pending.netSats ?? pending.amountSats))
    setStatus(`Scan or copy this invoice. After it pays, this wallet should gain ${formatSats(quote.netSats)}.`)
  }, [])

  const parsedAmount = useMemo(() => Number.parseInt(sendAmount, 10), [sendAmount])
  const parsedSwapInAmount = useMemo(() => Number.parseInt(swapInAmount, 10), [swapInAmount])
  const parsedSwapOutAmount = useMemo(() => Number.parseInt(swapOutAmount, 10), [swapOutAmount])

  if (sandbox) return null

  async function copy(value: string, _label: string) {
    await navigator.clipboard.writeText(value)
    setStatus('Copied ✓')
    notify('Copied ✓')
  }

  async function reviewSend() {
    if (reservedSummary.reservedSats > 0) {
      setConfirmSend(false)
      setStatus(`${reservedForTradesNote(reservedSummary.reservedSats, reservedSummary.reservedTrades.length)} Sends from this wallet resume once it locks or the trade ends.`)
      return
    }
    try {
      validateArkadeSend({ address: sendAddress, amount: parsedAmount })
      setConfirmSend(true)
      setStatus('')
    } catch (error) {
      setConfirmSend(false)
      setStatus(error instanceof Error ? error.message : 'Could not review that send.')
    }
  }

  async function submitSend() {
    if (!arkWallet) return
    if (reservedSummary.reservedSats > 0) {
      setConfirmSend(false)
      setStatus(`${reservedForTradesNote(reservedSummary.reservedSats, reservedSummary.reservedTrades.length)} Sends from this wallet resume once it locks or the trade ends.`)
      return
    }
    setSendBusy(true)
    try {
      const txid = await arkWallet.send({ address: sendAddress, amount: parsedAmount })
      setStatus(`Sent. Transaction ${txid}`)
      setConfirmSend(false)
      setSendAddress('')
      setSendAmount('')
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Send failed.')
    } finally {
      setSendBusy(false)
    }
  }

  async function settleBoarding() {
    if (!arkWallet) return
    setSendBusy(true)
    try {
      const txid = await arkWallet.settleBoarding()
      setStatus(`Boarding settled. Transaction ${txid}`)
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not settle boarding deposits.')
    } finally {
      setSendBusy(false)
    }
  }

  async function renewVtxos() {
    if (!arkWallet) return
    setSendBusy(true)
    try {
      const txid = await arkWallet.renewExpiringVtxos()
      setStatus(`Renewed expiring virtual outputs. Transaction ${txid}`)
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not renew virtual outputs.')
    } finally {
      setSendBusy(false)
    }
  }

  async function recoverVtxos() {
    if (!arkWallet) return
    setSendBusy(true)
    try {
      const txid = await arkWallet.recoverVtxos()
      setStatus(`Recovered virtual outputs. Transaction ${txid}`)
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not recover virtual outputs.')
    } finally {
      setSendBusy(false)
    }
  }

  async function swapIn() {
    if (!adapter || swapInFlight.current) return
    swapInFlight.current = true
    setSwapBusy(true)
    setSwapInBusy(true)
    setSwapInError('')
    setSwapInvoice('')
    setSwapId('')
    setSwapQuote(null)
    try {
      const request = await withLightningInvoiceTimeout(adapter.receiveLightning(parsedSwapInAmount))
      setSwapInvoice(request.invoice)
      setSwapId(request.swapId ?? openPendingSwapIn()?.id ?? '')
      setSwapQuote({ netSats: request.netSats, invoiceSats: request.invoiceSats, feeSats: request.feeSats })
      setStatus(
        `You receive ${formatSats(request.netSats)}. Pay ${formatSats(request.invoiceSats)} including the solver fee.`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lightning solver unreachable'
      setSwapInError(message)
      setStatus(message)
    } finally {
      swapInFlight.current = false
      setSwapInBusy(false)
      setSwapBusy(false)
    }
  }

  async function swapOut() {
    if (!adapter) return
    if (reservedSummary.reservedSats > 0) {
      setStatus(`${reservedForTradesNote(reservedSummary.reservedSats, reservedSummary.reservedTrades.length)} Lightning payments from this wallet resume once it locks or the trade ends.`)
      return
    }
    setSwapBusy(true)
    try {
      const result = await adapter.payLightning(swapOutDest.trim(), parsedSwapOutAmount)
      setStatus(`Lightning swap submitted. ${result.txid}`)
      await refreshArkWallet()
      setLiveSwaps(await adapter.listSwaps().catch(() => []))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Lightning solver unreachable')
    } finally {
      setSwapBusy(false)
    }
  }

  async function resumeSwap(id: string) {
    if (!adapter) return
    setSwapBusy(true)
    try {
      const recovered = await adapter.recoverSwap(id)
      setStatus(`Swap ${id} is ${recovered.status}.`)
      setLiveSwaps(await adapter.listSwaps().catch(() => []))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not resume that swap.')
    } finally {
      setSwapBusy(false)
    }
  }

  async function deriveEscrow() {
    setEscrowBusy(true)
    try {
      const seller = escrowSeller.trim() || pubkeyFromSecret(randomSecretHex())
      if (!escrowSeller.trim()) setEscrowSeller(seller)
      const timeoutAt = Math.floor(Date.now() / 1000) + 60 * 60 * 48
      const next = await deriveMadEscrow({
        buyerPubkey: escrowBuyer.trim() || session?.arkPubkey || '',
        sellerPubkey: seller,
        timeoutAt,
        serverPubkey: arkStatus?.serverPubkey,
      })
      setEscrow(next)
      setEscrowBalance(null)
      setStatus(next.source === 'arkade-sdk' ? 'MAD escrow address derived.' : next.notes[0] ?? 'Fallback escrow address.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not derive the escrow.')
    } finally {
      setEscrowBusy(false)
    }
  }

  async function fundEscrow() {
    setEscrowBusy(true)
    try {
      await fundMadEscrow(arkWallet!, escrow?.address ?? '', 0)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : ONE_SIDED_ESCROW_REFUSED)
    } finally {
      setEscrowBusy(false)
    }
  }

  async function inspectEscrow() {
    if (!escrow) return
    setEscrowBusy(true)
    try {
      const balance = await getEscrowBalance(escrow.pkScript, operator)
      setEscrowBalance(balance.availableSats)
      setStatus(`Escrow holds ${formatSats(balance.availableSats)} across ${balance.vtxoCount} unspent output(s).`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not read the escrow balance.')
    } finally {
      setEscrowBusy(false)
    }
  }

  const openSwaps = pendingSwaps.filter(isPendingSwapOpen).length
  return (
    <>
      {arkOpening ? <p>Opening the BFire wallet…</p> : null}
      {arkError ? <p className="error">{arkError}</p> : null}
      {status ? <p role="status">{status}</p> : null}
      <SettingGroup title="Move money">
        <SettingRow id="add-funds" title="Add funds" open={Boolean(swapInvoice) || swapInBusy || Boolean(swapInError) || undefined}>
      <p className="muted">
        Create a swap-in invoice. Large amounts can be split because the solver currently allows 335–400,000 sats per
        swap.
      </p>
      <label>
        Swap-in amount in sats
        <input value={swapInAmount} onChange={(e) => setSwapInAmount(e.target.value)} inputMode="numeric" />
      </label>
      <button
        type="button"
        className="primary tap"
        onClick={() => void swapIn()}
        disabled={!adapter || swapBusy || swapInBusy || !parsedSwapInAmount}
        aria-busy={swapInBusy || undefined}
      >
        <LightningBusyLabel idle="Create Lightning swap-in invoice" busy={swapInBusy} />
      </button>
      {swapInBusy ? <LightningInvoiceLoading /> : null}
      {swapInError && !swapInBusy ? (
        <LightningInvoiceError message={swapInError} busy={swapInBusy} onRetry={() => void swapIn()} />
      ) : null}
      {swapQuote && !swapInBusy ? (
        <div className="stack">
          <p>
            You receive <strong>{formatSats(swapQuote.netSats)}</strong> in this BFire wallet.
          </p>
          <p>
            Invoice amount <strong>{formatSats(swapQuote.invoiceSats)}</strong>
            {swapQuote.feeSats ? ` (includes ${formatSats(swapQuote.feeSats)} solver fee)` : ''}.
          </p>
        </div>
      ) : null}
      {swapInvoice && !swapInBusy ? (
        <LightningInvoiceCard
          invoice={swapInvoice}
          netSats={swapQuote?.netSats}
          invoiceSats={swapQuote?.invoiceSats}
          feeSats={swapQuote?.feeSats}
          phase={swapWatch.phase}
          surface="payout"
          failure={swapWatch.progress?.failure}
          retryBusy={swapInBusy}
          onRetry={() => void swapIn()}
        />
      ) : null}
        </SettingRow>
        <SettingRow id="withdraw" title="Withdraw">
          <LightningPayoutPanel heading="Withdraw over Lightning" compact />
        </SettingRow>
      </SettingGroup>
      <AdvancedSettings>
      <SettingGroup title="For experts">
        <SettingRow title="Pay a Lightning invoice">
      <label>
        Swap-out amount in sats
        <input value={swapOutAmount} onChange={(e) => setSwapOutAmount(e.target.value)} inputMode="numeric" />
      </label>
      <label>
        BOLT11 invoice or Lightning Address
        <input
          value={swapOutDest}
          onChange={(e) => setSwapOutDest(e.target.value)}
          placeholder="lnbc… or you@wallet.com"
          autoCapitalize="none"
        />
      </label>
      <button type="button" className="ghost tap" onClick={() => void swapOut()} disabled={!adapter || swapBusy || !swapOutDest.trim() || reservedSummary.reservedSats > 0}>
        Swap out over Lightning
      </button>
        </SettingRow>
        <SettingRow title="Receive from Arkade or Bitcoin">
      <p className="muted">
        Live {networkLabel} wallet on {operator}. Addresses use the {prefix} prefix. Minimum send is {minimum} sat
        {minimum === 1 ? '' : 's'}.
      </p>
      {arkStatus?.address ? (
        <AddressBlock
          label="Arkade address"
          value={arkStatus.address}
          qr={addressQr}
          onCopy={() => void copy(arkStatus.address!, 'Arkade address')}
        />
      ) : null}
      {arkStatus?.boardingAddress ? (
        <AddressBlock
          label="Boarding address"
          value={arkStatus.boardingAddress}
          qr={boardingQr}
          onCopy={() => void copy(arkStatus.boardingAddress!, 'Boarding address')}
        />
      ) : null}
      <p className="muted">
        Boarding: {formatSats(arkStatus?.boardingSats ?? 0)}
        {arkStatus?.boardingConfirmedSats != null
          ? ` (${formatSats(arkStatus.boardingConfirmedSats)} confirmed, ${formatSats(arkStatus.boardingUnconfirmedSats ?? 0)} unconfirmed)`
          : ''}
        .
      </p>
      {arkStatus?.boardingSats ? (
        <button type="button" className="ghost tap" onClick={() => void settleBoarding()} disabled={!arkWallet || sendBusy}>
          Settle boarding deposits
        </button>
      ) : null}
      {liveNetwork === 'mutinynet' ? (
        <p className="muted">
          Fund this wallet from the Mutinynet faucet at https://faucet.mutinynet.com using the boarding address.
        </p>
      ) : (
        <p className="muted">Mainnet sends need at least 330 sats. This wallet uses real bitcoin.</p>
      )}
        </SettingRow>
        <SettingRow title="Send to an Arkade address">
        <label>
          Destination Arkade address
          <input
            value={sendAddress}
            onChange={(e) => {
              setSendAddress(e.target.value)
              setConfirmSend(false)
            }}
            placeholder={`${prefix}…`}
            autoCapitalize="none"
            autoCorrect="off"
          />
        </label>
        <label>
          Amount in sats
          <input
            value={sendAmount}
            onChange={(e) => {
              setSendAmount(e.target.value)
              setConfirmSend(false)
            }}
            inputMode="numeric"
          />
        </label>
        {!confirmSend ? (
          <button type="button" className="primary tap" onClick={() => void reviewSend()} disabled={!arkWallet}>
            Review send
          </button>
        ) : (
          <div className="stack">
            <p>
              Send {formatSats(parsedAmount)} to <span className="mono break">{sendAddress.trim()}</span>?
            </p>
            <button type="button" className="primary tap" onClick={() => void submitSend()} disabled={sendBusy}>
              {sendBusy ? 'Sending…' : 'Confirm send'}
            </button>
            <button type="button" className="ghost tap" onClick={() => setConfirmSend(false)}>
              Cancel
            </button>
          </div>
        )}
        </SettingRow>
        <SettingRow
          id="lightning-swaps"
          title="Lightning swaps"
          value={refundReadyCount ? `${refundReadyCount} refund ready` : openSwaps ? `${openSwaps} open` : undefined}
          warn={openSwaps > 0}
        >
        {pendingSwaps.filter(isPendingSwapOpen).length === 0 && liveSwaps.length === 0 ? (
          <p className="muted">No pending Lightning swaps.</p>
        ) : null}
        {pendingSwaps.map((swap) => (
          <div key={swap.id} className="stack">
            <p>
              {swap.direction === 'in' ? 'Swap in' : 'Swap out'} {formatSats(swap.amountSats)} · {swap.status}
            </p>
            {swap.invoice ? <p className="mono break">{swap.invoice}</p> : null}
            {swap.refundLocktime ? (
              <p className="muted">Refund locktime {formatRefundLocktime(swap.refundLocktime)}</p>
            ) : null}
            {isSwapResumable(swap) ? (
              <div className="swap-actions">
                <button
                  type="button"
                  className="ghost tap"
                  onClick={() => void resumeSwap(swap.id)}
                  disabled={!adapter || swapBusy}
                >
                  Resume / refund
                </button>
                {isSwapRefundReady(swap, nowSec) ? (
                  <span className="swap-refund-ready" data-refund-ready="true">
                    Refund ready
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
        {liveSwaps.map((swap) => (
          <p key={swap.id} className="muted">
            Solver swap {swap.id}: {swap.status}
          </p>
        ))}
        </SettingRow>
        <SettingRow title="Wallet recovery and escrow tools" value={networkLabel}>
          <button type="button" className="ghost tap" onClick={() => void refreshArkWallet()} disabled={!arkWallet}>
            Refresh balance
          </button>
        <h3 className="section-heading">Recovery and diagnostics</h3>
        <p className="muted">Virtual outputs: {arkStatus?.vtxoCount ?? '—'}.</p>
        <p className="muted">
          Expiring soon: {arkStatus?.expiringVtxoCount ?? 0} output(s)
          {arkStatus?.expiringSats ? ` totaling ${formatSats(arkStatus.expiringSats)}` : ''}.
        </p>
        <p className="muted">Recoverable: {formatSats(arkStatus?.recoverableSats ?? 0)}.</p>
        <p className="muted">Unrolled: {formatSats(arkStatus?.unrolledSats ?? 0)}.</p>
        {arkStatus?.exitDelay ? <p className="muted">Unilateral exit delay: {arkStatus.exitDelay}.</p> : null}
        <p className="muted">
          Unilateral exit needs both buyer and seller signatures on the CSV leaf. Timeout forfeit spends the pinned
          beneficiary output after the trade deadline.
        </p>
        <button type="button" className="ghost tap" onClick={() => void renewVtxos()} disabled={!arkWallet || sendBusy}>
          Renew expiring virtual outputs
        </button>
        <button type="button" className="ghost tap" onClick={() => void recoverVtxos()} disabled={!arkWallet || sendBusy}>
          Recover virtual outputs
        </button>

        <h3 className="section-heading">Escrow contract</h3>
        <p className="muted">
          Derive a MAD escrow address and read its live virtual-output balance. Funding is atomic: both buyer and seller
          sign the 2-of-2 transaction on the trade screen. One-sided sends into escrow are refused.
        </p>
        <label>
          Buyer Arkade pubkey
          <input value={escrowBuyer} onChange={(e) => setEscrowBuyerDraft(e.target.value)} autoCapitalize="none" />
        </label>
        <label>
          Seller Arkade pubkey
          <input
            value={escrowSeller}
            onChange={(e) => setEscrowSeller(e.target.value)}
            placeholder="Leave blank to use a one-off demo key"
            autoCapitalize="none"
          />
        </label>
        <button type="button" className="ghost tap" onClick={() => void deriveEscrow()} disabled={escrowBusy}>
          Derive MAD escrow
        </button>
        {escrow ? (
          <div className="stack">
            <p className="mono break">{escrow.address}</p>
            <p className="muted">Source: {escrow.source}</p>
            <button type="button" className="primary tap" onClick={() => void fundEscrow()} disabled={escrowBusy}>
              Fund escrow from wallet
            </button>
            <button type="button" className="ghost tap" onClick={() => void inspectEscrow()} disabled={escrowBusy}>
              Check escrow balance
            </button>
            {escrowBalance != null ? <p>Escrow balance: {formatSats(escrowBalance)}</p> : null}
          </div>
        ) : null}
        </SettingRow>
      </SettingGroup>
      </AdvancedSettings>
    </>
  )
}
