import { useState } from 'react'
import {
  DELIVERY_DETAILS_TYPE,
  DELIVERY_HANDOFF_TYPE,
  detailsError,
  handoffError,
  type DeliveryView,
} from '../../protocol/v03/delivery'
import type { HandOver } from './stage'

/** The send buttons are in the action bar of the page, so that they stay in reach. */
export const PLACE_FORM = 'v03-place'
export const HAND_OFF_FORM = 'v03-hand-off'

type Send = (type: string, body: Record<string, unknown>) => void

/** The buyer says where the item goes. Only the seller can read it. */
export function PlaceForm({ handOver, onSend }: { handOver: HandOver; onSend: Send }) {
  const [details, setDetails] = useState('')
  const [error, setError] = useState('')
  const ship = handOver === 'ship'
  return (
    <form
      id={PLACE_FORM}
      className="stack"
      data-v03-place-form="true"
      onSubmit={(event) => {
        event.preventDefault()
        const body = { method: ship ? 'ship' : 'meetup', details }
        const problem = details.trim() ? detailsError(body) : ship ? 'Type your address first.' : 'Type a place and a time first.'
        setError(problem ?? '')
        if (!problem) onSend(DELIVERY_DETAILS_TYPE, body)
      }}
    >
      <label>
        {ship ? 'Your address' : 'Place and time'}
        <textarea rows={ship ? 4 : 3} autoComplete={ship ? 'street-address' : 'off'} value={details} onChange={(event) => setDetails(event.target.value)} />
      </label>
      <p className="muted">{ship ? 'Only this seller can read it. It is never public.' : 'Pick a busy place. Only this seller can read it.'}</p>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </form>
  )
}

/** The seller says that the item left. A tracking number is optional. */
export function HandOffForm({ handOver, onSend }: { handOver: HandOver; onSend: Send }) {
  const [note, setNote] = useState('')
  const [tracking, setTracking] = useState('')
  const [error, setError] = useState('')
  const ship = handOver === 'ship'
  return (
    <form
      id={HAND_OFF_FORM}
      className="stack"
      data-v03-handoff-form="true"
      onSubmit={(event) => {
        event.preventDefault()
        const body = {
          method: ship ? 'ship' : 'meetup',
          details: note.trim() || (handOver === 'meet' ? 'I handed it over.' : 'I sent it.'),
          ...(ship && tracking.trim() ? { tracking: tracking.trim() } : {}),
        }
        const problem = handoffError(body)
        setError(problem ?? '')
        if (!problem) onSend(DELIVERY_HANDOFF_TYPE, body)
      }}
    >
      {ship ? (
        <label>Tracking number, if you have one<input value={tracking} onChange={(event) => setTracking(event.target.value)} /></label>
      ) : null}
      {handOver === 'meet' ? null : (
        <label>A note, if you want<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      )}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </form>
  )
}

/** The newest place, and what the seller said about the item. */
export function DeliveryFacts({ view, canCopy }: { view: DeliveryView; canCopy: boolean }) {
  const place = view.details.at(-1)
  const [copied, setCopied] = useState(false)
  if (!place && !view.handoff) return null
  return (
    <section className="panel stack v03-delivery" data-v03-delivery="true">
      {view.handoff ? (
        <div>
          <p className="muted">From the seller</p>
          <p>{view.handoff.details}</p>
          {view.handoff.tracking ? <p>Tracking: <strong className="break">{view.handoff.tracking}</strong></p> : null}
          {view.handoff.photos?.length ? (
            <div className="v03-photos">{view.handoff.photos.map((photo, index) => <img key={photo} src={photo} alt={`Package, photo ${index + 1}`} />)}</div>
          ) : null}
        </div>
      ) : null}
      {place ? (
        <div>
          <p className="muted">{place.method === 'ship' ? 'Goes to' : 'Meet at'}</p>
          <p className="v03-address">{place.details}</p>
          {canCopy || place.method !== 'ship' ? <button type="button" className="ghost tap" onClick={() => void navigator.clipboard?.writeText(place.details).then(() => setCopied(true), () => {})}>
            {copied ? 'Copied' : place.method === 'ship' ? 'Copy the address' : 'Copy the place'}
          </button> : null}
        </div>
      ) : null}
    </section>
  )
}
