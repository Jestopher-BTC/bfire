import { useEffect, useState } from 'react'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import { relayLastSyncLabel } from '../lib/listingFeed'
import { relayLastSyncAt } from '../nostr/relaySync'
import { useAppState } from '../state/AppState'
import { useNow } from '../hooks/useNow'

export function RelayStatusPill() {
  const { customRelays = [], sandbox } = useAppState()
  const [open, setOpen] = useState(false)
  const [tick, setTick] = useState(0)
  const now = useNow(1000)

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1500)
    return () => window.clearInterval(timer)
  }, [])

  void tick
  if (sandbox) return null

  const relays = relayConnectionSnapshot(customRelays)
  const connected = relays.filter((relay) => relay.connected).length
  const reconnecting = connected < relays.length
  const label = `${connected}/${relays.length} relays`

  return (
    <>
      <button
        type="button"
        className={reconnecting ? 'relay-status-pill tap reconnecting' : 'relay-status-pill tap'}
        data-relay-pill="true"
        data-relay-connected={String(connected)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${connected} of ${relays.length} relays${reconnecting ? ', reconnecting' : ''}`}
        onClick={() => setOpen(true)}
      >
        <span className={`relay-dot ${connected > 0 ? 'on' : 'off'}`} aria-hidden="true" />
        {label}
      </button>
      {open ? (
        <div className="trade-confirm-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <div
            className="trade-confirm panel relay-status-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="relay-status-title"
            data-relay-sheet="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="trade-confirm-header">
              <h2 id="relay-status-title">Relay status</h2>
            </div>
            <div className="trade-confirm-body">
              <p className="muted">
                {connected} of {relays.length} relays connected. This list only reads the current connection state.
              </p>
              <ul className="relay-status-list">
                {relays.map((relay) => {
                  const synced = relayLastSyncAt(relay.url)
                  const state = relay.connected ? 'Connected' : relay.lastError ? 'Reconnecting' : 'Disconnected'
                  return (
                    <li key={relay.url}>
                      <strong>{relay.url.replace(/^wss:\/\//, '')}</strong>
                      <span className={relay.connected ? 'muted' : 'due warn'}>{state}</span>
                      <span className="muted">{relayLastSyncLabel(synced, now * 1000)}</span>
                    </li>
                  )
                })}
              </ul>
            </div>
            <div className="trade-confirm-actions">
              <button type="button" className="ghost tap" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
