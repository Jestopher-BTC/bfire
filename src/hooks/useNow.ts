import { useEffect, useState } from 'react'
import { wallNow } from '../lib/timers'

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => wallNow())

  useEffect(() => {
    const tick = () => setNow(wallNow())
    tick()
    const id = window.setInterval(tick, intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])

  return now
}
