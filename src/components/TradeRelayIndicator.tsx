import { useEffect, useState } from 'react'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import { latestUnackedOutgoing, peerAckedSeq } from '../protocol/tradeRuntime'
import { tradeDeliveriesFor } from '../protocol/tradeOutbox'
import type { Role, StoredTrade } from '../types'

export const PEER_UNACKED_HINT_MS = 120_000

export function TradeRelayIndicator({
  tradeId,
  stored,
  role,
  localTradePubkey,
  customRelays,
  epoch,
  onRetry,
}: {
  tradeId: string
  stored: StoredTrade
  role: Role
  localTradePubkey?: string
  customRelays: string[]
  epoch: number
  onRetry: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 2000)
    return () => window.clearInterval(timer)
  }, [])
  void epoch
  const relays = relayConnectionSnapshot(customRelays)
  const connected = relays.filter((relay) => relay.connected).length
  const stuck = tradeDeliveriesFor(tradeId).some((record) => record.status === 'failed')
  const live = connected > 0
  const local = localTradePubkey || ''
  const latest = local ? latestUnackedOutgoing(stored, local) : null
  const acked = local ? peerAckedSeq(stored, local) : (stored.peerAckSeq ?? 0)
  const unackedLongEnough =
    latest != null &&
    latest.envelope.seq > acked &&
    now - latest.createdAt * 1000 >= PEER_UNACKED_HINT_MS
  const peerLabel = role === 'buyer' ? 'seller' : 'buyer'
  return (
    <div
      className="relay-pip"
      data-relay-status="true"
      data-relay-connected={String(connected)}
      aria-label={`${connected} of ${relays.length} relays connected`}
    >
      <span className={`relay-dot ${live ? 'on' : 'off'}`} aria-hidden="true" />
      <span className="relay-pip-count">
        {connected}/{relays.length}
      </span>
      {stuck ? (
        <button type="button" className="relay-stuck" data-delivery-state="true" onClick={onRetry}>
          Not delivered, retry
        </button>
      ) : live && unackedLongEnough ? (
        <span className="relay-stuck" data-peer-ack-state="true">
          Not received by {peerLabel} yet
        </span>
      ) : null}
    </div>
  )
}
