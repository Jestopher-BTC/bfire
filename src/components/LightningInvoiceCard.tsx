import { useEffect, useState } from 'react'
import { qrDataUrl } from '../lib/qr'
import { lightningInvoiceUri } from '../lib/lightning'
import { formatSats } from '../lib/format'
import { useActionFeedback } from '../state/ActionFeedback'
import {
  SWAP_IN_STEPS,
  swapInStatusCopy,
  swapInStepIndex,
  type SwapInPhase,
  type SwapInSurface,
} from '../ark/swapInProgress'

export function LightningInvoiceCard({
  invoice,
  netSats,
  invoiceSats,
  feeSats,
  phase = 'waiting',
  surface = 'payout',
  failure,
  onRetry,
  retryBusy = false,
}: {
  invoice: string
  netSats?: number
  invoiceSats?: number
  feeSats?: number
  phase?: SwapInPhase
  surface?: SwapInSurface
  failure?: string
  onRetry?: () => void
  retryBusy?: boolean
}) {
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState<'invoice' | 'uri' | ''>('')
  const { notify } = useActionFeedback()
  const uri = lightningInvoiceUri(invoice)
  const copy = swapInStatusCopy({ phase, surface, netSats, failure })
  const step = swapInStepIndex(phase)
  const showQr = phase === 'waiting' || phase === 'paid' || phase === 'claiming'
  const failed = phase === 'failed' || phase === 'expired'

  useEffect(() => {
    let cancelled = false
    if (!invoice) {
      setQr('')
      return
    }
    void qrDataUrl(uri || invoice).then((next) => {
      if (!cancelled) setQr(next)
    })
    return () => {
      cancelled = true
    }
  }, [invoice, uri])

  async function copyValue(value: string, kind: 'invoice' | 'uri') {
    await navigator.clipboard.writeText(value)
    setCopied(kind)
    notify('Copied ✓')
  }

  if (!invoice) return null

  return (
    <div className="stack lightning-invoice" data-lightning-invoice="true" data-swap-in-phase={phase}>
      <ol className="swap-in-steps" aria-label="Lightning swap-in progress">
        {SWAP_IN_STEPS.map((item, index) => {
          const state = failed ? 'idle' : index < step ? 'done' : index === step ? 'current' : 'idle'
          return (
            <li key={item.id} className={`swap-in-step swap-in-step-${state}`} data-swap-in-step={item.id}>
              {item.label}
            </li>
          )
        })}
      </ol>
      <div
        className={`swap-in-toast swap-in-toast-${failed ? 'error' : phase === 'credited' ? 'ok' : 'working'}`}
        role="status"
        aria-live="polite"
        data-swap-in-toast="true"
      >
        <strong>{copy.title}</strong>
        <p>{copy.body}</p>
      </div>
      {showQr && qr ? <img className="pairing-qr" src={qr} alt="Lightning invoice QR code" /> : null}
      {netSats != null ? (
        <p>
          You receive <strong>{formatSats(netSats)}</strong> in your BFire wallet.
        </p>
      ) : null}
      {invoiceSats != null ? (
        <p>
          Pay <strong>{formatSats(invoiceSats)}</strong>
          {feeSats ? ` including the ${formatSats(feeSats)} solver fee` : ''}.
        </p>
      ) : null}
      {showQr ? <p className="mono break">{invoice}</p> : null}
      {showQr ? (
        <div className="role-switch">
          <button type="button" className="ghost tap" onClick={() => void copyValue(invoice, 'invoice')}>
            {copied === 'invoice' ? 'Copied ✓' : 'Copy invoice'}
          </button>
          <a className="ghost tap" href={uri}>
            Open in Lightning wallet
          </a>
          <button type="button" className="ghost tap" onClick={() => void copyValue(uri, 'uri')}>
            {copied === 'uri' ? 'Copied ✓' : 'Copy lightning: URI'}
          </button>
        </div>
      ) : null}
      {failed && onRetry ? (
        <button type="button" className="primary tap" disabled={retryBusy} aria-busy={retryBusy || undefined} onClick={onRetry}>
          {retryBusy ? 'Creating Lightning invoice…' : 'Create a new invoice'}
        </button>
      ) : null}
    </div>
  )
}
