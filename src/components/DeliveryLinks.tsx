import { openStreetMapUrl, parseWhat3Words } from '../lib/what3words'
import type { DeliveryHistoryEntry } from '../types'

export function DeliveryLinks({
  entry,
}: {
  entry: Pick<DeliveryHistoryEntry, 'lat' | 'lng' | 'what3words'>
}) {
  const words = parseWhat3Words(entry.what3words)
  const hasPin = typeof entry.lat === 'number' && typeof entry.lng === 'number'
  if (!words && !hasPin) return null
  return (
    <p className="delivery-links">
      {hasPin ? (
        <a className="text-link tap" href={openStreetMapUrl(entry.lat!, entry.lng!)} target="_blank" rel="noreferrer">
          Open in Maps
        </a>
      ) : null}
      {words ? (
        <a className="text-link tap" href={words.url} target="_blank" rel="noreferrer">
          {words.display}
        </a>
      ) : null}
    </p>
  )
}
