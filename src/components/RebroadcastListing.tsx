import { useState } from 'react'
import { listingFitsRelays } from '../protocol/listing'
import {
  oversizedListingRebroadcastMessage,
  rebroadcastListingEvent,
  type RebroadcastResult,
} from '../lib/rebroadcast'
import type { Listing } from '../types'
import { useActionFeedback } from '../state/ActionFeedback'
import { InlineConfirm } from './InlineConfirm'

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
  const [done, setDone] = useState(false)
  const { notify } = useActionFeedback()
  const oversized = !listingFitsRelays(listing.event)

  async function rebroadcast() {
    setBusy(true)
    setDone(false)
    setStatus('Broadcasting to relays…')
    notify('Broadcasting to relays…', 'working')
    try {
      const result = await rebroadcastListingEvent(listing, relays)
      const message = result.oversized ? '' : result.message
      setStatus(message)
      setDone(!result.oversized)
      if (message) notify(result.live ? 'Updated ✓' : message)
      onResult?.(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not rebroadcast this listing.'
      setStatus(message)
      notify(message, 'error')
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
        {busy ? 'Broadcasting…' : done ? 'Updated ✓' : 'Rebroadcast to relays'}
      </button>
      {status ? <InlineConfirm message={status} tone={busy ? 'working' : 'ok'} /> : null}
    </details>
  )
}
