import { useState } from 'react'
import { listingFitsRelays } from '../protocol/listing'
import {
  oversizedListingRebroadcastMessage,
  rebroadcastListingEvent,
  type RebroadcastResult,
} from '../lib/rebroadcast'
import type { Listing } from '../types'

export function RebroadcastListing({
  listing,
  relays,
  onResult,
}: {
  listing: Listing
  relays: string[]
  onResult?: (result: RebroadcastResult) => void
}) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const oversized = !listingFitsRelays(listing.event)

  async function rebroadcast() {
    setBusy(true)
    setStatus('Broadcasting to relays…')
    try {
      const result = await rebroadcastListingEvent(listing, relays)
      setStatus(result.oversized ? '' : result.message)
      onResult?.(result)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not rebroadcast this listing.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="panel advanced-box">
      <summary>Advanced</summary>
      <p className="muted">
        Send this already-signed listing to relays again if the first publish missed some or all of them. This does not
        create a new signature.
      </p>
      {oversized ? <p className="error">{oversizedListingRebroadcastMessage(listing.event)}</p> : null}
      <button type="button" className="ghost tap" onClick={() => void rebroadcast()} disabled={busy}>
        {busy ? 'Broadcasting…' : 'Rebroadcast to relays'}
      </button>
      {status ? <p>{status}</p> : null}
    </details>
  )
}
