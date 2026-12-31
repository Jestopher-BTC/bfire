import { useState } from 'react'
import {
  DELIVERY_ARRIVED_TYPE,
  DELIVERY_DETAILS_TYPE,
  DELIVERY_HANDOFF_TYPE,
  arrivedError,
  detailsError,
  handoffError,
  parseDeliveryExt,
  readDelivery,
  type HandoffMethod,
} from '../../protocol/v03/delivery'
import { DELIVERY_EXT } from '../../protocol/v03/ext'
import { messageOf } from '../../state/v03/outbox'
import type { TradeRecord } from '../../state/v03/record'
import type { Trade } from '../../protocol/v03/trade'
import { partyKeys } from './partyKeys'
import { arrivedWords } from './words'
import { useV03 } from './runtime'

function handoffMethod(trade: Trade): HandoffMethod {
  const parsed = parseDeliveryExt(trade.agreement?.ext[DELIVERY_EXT] ?? trade.offer.ext[DELIVERY_EXT])
  return parsed.ok && parsed.value.method === 'ship' ? 'ship' : 'meetup'
}

export function DeliveryPanel({ record, trade }: { record: TradeRecord; trade: Trade }) {
  const runtime = useV03()
  const [details, setDetails] = useState('')
  const [handoff, setHandoff] = useState('')
  const [tracking, setTracking] = useState('')
  const [error, setError] = useState('')
  if (!(DELIVERY_EXT in trade.offer.ext)) return null
  if (!['locked', 'settled', 'expired'].includes(trade.state)) return null
  const keys = partyKeys(record, trade)
  const messages = [...record.sent.map(messageOf), ...record.received]
  const view = readDelivery({
    tradeId: record.id,
    messages,
    buyer: keys.buyer,
    seller: keys.seller,
    state: trade.state,
  })
  const method = handoffMethod(trade)

  async function send(type: string, body: Record<string, unknown>, check: string | null) {
    if (check) {
      setError(check)
      return
    }
    if (!runtime.desk) return
    setError('')
    try {
      await runtime.desk.send(record.id, type, body)
      await runtime.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The delivery message was not sent')
    }
  }

  return (
    <section className="panel stack" data-v03-delivery="true">
      <h2>Delivery</h2>
      {view.details.at(-1) ? <p>Place: {view.details.at(-1)!.details}</p> : <p className="muted">No place yet.</p>}
      {view.handoff ? <p>Handoff: {view.handoff.details}{view.handoff.tracking ? ` · ${view.handoff.tracking}` : ''}</p> : null}
      {view.arrived ? <p>{arrivedWords(record.role)}</p> : null}
      {record.role === 'buyer' ? (
        <>
          <label>
            Address or meetup place
            <textarea value={details} onChange={(event) => setDetails(event.target.value)} rows={3} />
          </label>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              const body = { method, details }
              void send(DELIVERY_DETAILS_TYPE, body, detailsError(body))
            }}
          >
            Send the place
          </button>
          {view.handoff && !view.arrived ? (
            <button type="button" className="ghost tap" onClick={() => void send(DELIVERY_ARRIVED_TYPE, {}, arrivedError({}))}>
              Mark received
            </button>
          ) : null}
        </>
      ) : (
        <>
          <label>
            Handoff note
            <textarea value={handoff} onChange={(event) => setHandoff(event.target.value)} rows={3} />
          </label>
          {method === 'ship' ? (
            <label>
              Tracking
              <input value={tracking} onChange={(event) => setTracking(event.target.value)} />
            </label>
          ) : null}
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              const body = { method, details: handoff, ...(tracking.trim() ? { tracking } : {}) }
              void send(DELIVERY_HANDOFF_TYPE, body, handoffError(body))
            }}
          >
            Mark handed off
          </button>
        </>
      )}
      {error ? <p className="error">{error}</p> : null}
    </section>
  )
}
