import { useState } from 'react'
import { mapsLinkProps, mapsUrl } from '../lib/mapsUrl'
import { sellerDestinationDetails, sellerDestinationLabel } from '../lib/sellerDestination'
import { parseWhat3Words } from '../lib/what3words'
import type { TradeState } from '../types'

export function SellerDestinationCallout({ trade }: { trade: TradeState }) {
  const details = sellerDestinationDetails(trade)
  const latest = trade.deliveryHistory?.at(-1)
  const words = parseWhat3Words(latest?.what3words)
  const hasPin = typeof latest?.lat === 'number' && typeof latest?.lng === 'number'
  const mapsHref = details
    ? mapsUrl({
        lat: hasPin ? latest?.lat : undefined,
        lon: hasPin ? latest?.lng : undefined,
        label: words?.display,
        query: details,
      })
    : null
  const [copied, setCopied] = useState(false)
  const label = sellerDestinationLabel(trade)

  if (!details) return null

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(details)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className="seller-destination" data-seller-destination="true" aria-label={label}>
      <p className="seller-destination-kicker">{label}</p>
      <p className="seller-destination-place">{details}</p>
      {words ? (
        <a className="text-link tap" href={words.url} target="_blank" rel="noreferrer">
          {words.display}
        </a>
      ) : null}
      <div className="seller-destination-actions">
        {mapsHref ? (
          <a className="ghost tap" href={mapsHref} {...mapsLinkProps(mapsHref)}>
            Open in Maps
          </a>
        ) : null}
        <button type="button" className="ghost tap" onClick={() => void copyAddress()}>
          {copied ? 'Copied ✓' : 'Copy address'}
        </button>
      </div>
    </section>
  )
}
