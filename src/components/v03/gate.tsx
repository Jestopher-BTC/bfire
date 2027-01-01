import { useEffect, useState, type ComponentType } from 'react'
import { useAppState } from '../../state/AppState'
import { subscribeV03FeeWallet, v03FeeWalletMarked } from '../../lib/v03FeeWallet'
import { subscribeV03OpenTrades, v03OpenTradesMarked } from '../../lib/v03OpenTrades'
import { subscribeV03Trades, v03TradesEnabled } from '../../lib/v03Trades'

function shouldLoad(user: string): boolean {
  return v03TradesEnabled() || v03OpenTradesMarked(user) || v03FeeWalletMarked(user)
}

/** Loads the v0.3 runtime when the switch is on, when this wallet still has an open v0.3 trade, or when fee coins remain. */
export function V03Gate() {
  const { session } = useAppState()
  const user = session?.pubkey ?? ''
  const [load, setLoad] = useState(() => shouldLoad(user))
  const [Runtime, setRuntime] = useState<ComponentType | null>(null)

  useEffect(() => {
    const sync = () => setLoad(shouldLoad(user))
    sync()
    const offSwitch = subscribeV03Trades(sync)
    const offOpen = subscribeV03OpenTrades(sync)
    const offFees = subscribeV03FeeWallet(sync)
    return () => {
      offSwitch()
      offOpen()
      offFees()
    }
  }, [user])

  useEffect(() => {
    if (!load) {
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
  }, [load])

  return Runtime ? <Runtime /> : null
}
