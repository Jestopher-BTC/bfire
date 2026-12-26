import { useEffect, useState } from 'react'
import { qrDataUrl } from '../lib/qr'
import { lightningInvoiceUri } from '../lib/lightning'
import { formatSats } from '../lib/format'
import { useActionFeedback } from '../state/ActionFeedback'

export function LightningInvoiceCard({
  invoice,
  netSats,
  invoiceSats,
  feeSats,
}: {
  invoice: string
  netSats?: number
  invoiceSats?: number
  feeSats?: number
}) {
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState<'invoice' | 'uri' | ''>('')
  const { notify } = useActionFeedback()
  const uri = lightningInvoiceUri(invoice)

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

  async function copy(value: string, kind: 'invoice' | 'uri') {
    await navigator.clipboard.writeText(value)
    setCopied(kind)
    notify('Copied ✓')
  }

  if (!invoice) return null

  return (
    <div className="stack lightning-invoice" data-lightning-invoice="true">
      {qr ? <img className="pairing-qr" src={qr} alt="Lightning invoice QR code" /> : null}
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
      <p className="mono break">{invoice}</p>
      <div className="role-switch">
        <button type="button" className="ghost tap" onClick={() => void copy(invoice, 'invoice')}>
          {copied === 'invoice' ? 'Copied ✓' : 'Copy invoice'}
        </button>
        <a className="ghost tap" href={uri}>
          Open in Lightning wallet
        </a>
        <button type="button" className="ghost tap" onClick={() => void copy(uri, 'uri')}>
          {copied === 'uri' ? 'Copied ✓' : 'Copy lightning: URI'}
        </button>
      </div>
    </div>
  )
}
