import { useEffect, useState } from 'react'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import { tradeDeliveriesFor } from '../protocol/tradeOutbox'

export function TradeRelayIndicator({
  tradeId,
  customRelays,
  epoch,
  onRetry,
}: {
  tradeId: string
  customRelays: string[]
  epoch: number
  onRetry: () => void
}) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 2000)
    return () => window.clearInterval(timer)
  }, [])
  void epoch
  void tick
  const relays = relayConnectionSnapshot(customRelays)
  const connected = relays.filter((relay) => relay.connected).length
  const stuck = tradeDeliveriesFor(tradeId).some((record) => record.status === 'failed')
  const live = connected > 0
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
      ) : null}
    </div>
  )
}
