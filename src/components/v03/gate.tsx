import { useEffect, useState, type ComponentType } from 'react'
import { subscribeV03Trades, v03TradesOn } from '../../lib/v03Trades'

/** Loads the v0.3 runtime only while the switch is on. */
export function V03Gate() {
  const [on, setOn] = useState(v03TradesOn)
  const [Runtime, setRuntime] = useState<ComponentType | null>(null)

  useEffect(() => subscribeV03Trades(() => setOn(v03TradesOn())), [])

  useEffect(() => {
    if (!on) {
      setRuntime(null)
      return
    }
    let cancelled = false
    void import('./runtime').then((mod) => {
      if (!cancelled) setRuntime(() => mod.V03Runtime)
    })
    return () => {
      cancelled = true
    }
  }, [on])

  return Runtime ? <Runtime /> : null
}
