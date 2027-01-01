import { useEffect, useState } from 'react'
import { currentRelayPool } from '../../nostr/relays'

export type Connection = 'online' | 'reconnecting' | 'offline'

/** A short gap is normal when a page opens or a laptop wakes. Say nothing until it lasts. */
export const RECONNECT_GRACE_MS = 8_000
const LOOK_MS = 2_000

function anyRelayOpen(relays: string[]): boolean {
  try {
    const status = currentRelayPool().listConnectionStatus()
    const open = [...status].filter(([, connected]) => connected).map(([url]) => url.replace(/\/+$/, ''))
    return relays.some((url) => open.includes(url.replace(/\/+$/, '')))
  } catch {
    return false
  }
}

/** Can this device reach the other person now? It looks at the browser first, then at the relays of this account. */
export function useConnection(relays: string[]): Connection {
  const [connection, setConnection] = useState<Connection>(() => (navigator.onLine === false ? 'offline' : 'online'))
  const key = relays.join('|')
  useEffect(() => {
    let lostAt = 0
    function look() {
      if (navigator.onLine === false) {
        setConnection('offline')
        return
      }
      if (!key || anyRelayOpen(key.split('|'))) {
        lostAt = 0
        setConnection('online')
        return
      }
      lostAt ||= Date.now()
      setConnection((now) => (Date.now() - lostAt >= RECONNECT_GRACE_MS ? 'reconnecting' : now === 'offline' ? 'reconnecting' : now))
    }
    look()
    const timer = window.setInterval(look, LOOK_MS)
    window.addEventListener('online', look)
    window.addEventListener('offline', look)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', look)
      window.removeEventListener('offline', look)
    }
  }, [key])
  return connection
}
