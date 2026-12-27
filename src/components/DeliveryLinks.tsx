import { mapsLinkProps, mapsUrl } from '../lib/mapsUrl'
import { parseWhat3Words } from '../lib/what3words'
import type { DeliveryHistoryEntry } from '../types'

export function DeliveryLinks({
  entry,
}: {
  entry: Pick<DeliveryHistoryEntry, 'lat' | 'lng' | 'what3words'>
}) {
  const words = parseWhat3Words(entry.what3words)
  const hasPin = typeof entry.lat === 'number' && typeof entry.lng === 'number'
  const mapsHref = hasPin
    ? mapsUrl({ lat: entry.lat, lon: entry.lng, label: words?.display })
    : null
  if (!words && !mapsHref) return null
  return (
    <p className="delivery-links">
      {mapsHref ? (
        <a className="text-link tap" href={mapsHref} {...mapsLinkProps(mapsHref)}>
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
