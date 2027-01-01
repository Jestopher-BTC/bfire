import { useEffect, useRef, useState } from 'react'
import { useNow } from '../hooks/useNow'
import { connectionLight, lastSendResult, type Light } from '../lib/connectionLight'
import { relayLastSyncLabel } from '../lib/listingFeed'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import { relayLastSyncAt } from '../nostr/relaySync'
import { useAppState } from '../state/AppState'

const LOOK_MS = 1_500
const RADIUS = 9.5
/** The part of each section that is a gap. */
const GAP = 0.24

/** A dot for the result of communication, inside one ring section for each relay. */
export function ConnectionRing({ light, relays, size = 24 }: { light: Light; relays: boolean[]; size?: number }) {
  const count = relays.length
  const gap = count > 1 ? GAP : 0
  return (
    <svg className={`connection-ring ${light}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {relays.map((connected, index) => (
        <circle
          key={index}
          data-ring-section={connected ? 'on' : 'off'}
          className={connected ? 'section on' : 'section'}
          cx="12"
          cy="12"
          r={RADIUS}
          pathLength={count}
          strokeDasharray={`${1 - gap} ${count - 1 + gap}`}
          transform={`rotate(${-90 + ((index + gap / 2) * 360) / count} 12 12)`}
        />
      ))}
      <circle className="dot" cx="12" cy="12" r="4.5" />
    </svg>
  )
}

export function ConnectionLight() {
  const { customRelays = [], sandbox } = useAppState()
  const [open, setOpen] = useState(false)
  const [, look] = useState(0)
  const now = useNow(1000)
  const [lostAt, setLostAt] = useState<number | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const again = () => look((value) => value + 1)
    const timer = window.setInterval(again, LOOK_MS)
    window.addEventListener('online', again)
    window.addEventListener('offline', again)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', again)
      window.removeEventListener('offline', again)
    }
  }, [])

  const relays = sandbox ? [] : relayConnectionSnapshot(customRelays)
  const connected = relays.filter((relay) => relay.connected).length
  useEffect(() => {
    setLostAt((since) => (connected > 0 ? null : since ?? Date.now()))
  }, [connected])

  useEffect(() => {
    if (!open) return
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (sandbox) return null
  const { light, words } = connectionLight({
    online: navigator.onLine !== false,
    connected,
    total: relays.length,
    lostForMs: connected > 0 || lostAt === null ? 0 : now * 1000 - lostAt,
    send: lastSendResult(),
    now: now * 1000,
  })
  const ring = relays.map((relay) => relay.connected)

  return (
    <>
      <button
        type="button"
        className="connection-light"
        data-connection-light={light}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Connection: ${words}`}
        title={words}
        onClick={() => setOpen(true)}
      >
        <ConnectionRing light={light} relays={ring} />
      </button>
      {open ? (
        <div className="trade-confirm-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <div
            className="trade-confirm panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="connection-title"
            data-connection-sheet="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="trade-confirm-header connection-head">
              <ConnectionRing light={light} relays={ring} size={56} />
              <h2 id="connection-title">{words}</h2>
            </div>
            <div className="trade-confirm-body">
              <p>{connected} of {relays.length} message servers are connected. BFire needs only one, and uses several so that messages arrive.</p>
              <ul className="connection-list">
                {relays.map((relay) => (
                  <li key={relay.url}>
                    <span className={relay.connected ? 'on' : ''} aria-hidden="true" />
                    <strong>{relay.url.replace(/^wss:\/\//, '')}</strong>
                    <span className="muted">{relay.connected ? relayLastSyncLabel(relayLastSyncAt(relay.url), now * 1000) : 'Reconnecting'}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="trade-confirm-actions">
              <button ref={closeRef} type="button" className="ghost tap" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
