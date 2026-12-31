import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useAppState } from '../../state/AppState'
import { browserDesk, runDesk } from '../../state/v03/browser'
import type { Desk, TradeSummary } from '../../state/v03/desk'
import { exportBackup, openBackup } from '../../state/v03/backup'
import { KeyRing } from '../../state/v03/keys'
import { BrowserStore } from '../../state/v03/store'
import { PACKAGE2_EXTENSIONS } from '../../protocol/v03/ext'
import { readV03Listing } from '../../protocol/v03/listing'
import { activeRelays } from '../../nostr/relayList'
import { clearReservedV03Coins, setReservedV03Coins } from '../../ark/v03Reserved'
import { tradeAwaitingEscrowLock } from '../../lib/tradeReservation'
import { setV03OpenTradeCount, v03OpenTradesMarked } from '../../lib/v03OpenTrades'
import { subscribeV03Trades, v03TradesEnabled } from '../../lib/v03Trades'
import type { StoredTrade } from '../../types'

const WATCHER = 'https://bfire.org'

export interface V03RuntimeValue {
  desk: Desk | null
  trades: TradeSummary[]
  fault: string
  restoring: boolean
  backupNeeded: boolean
  user: string
  seedHex: string
  relays: string[]
  refresh: () => Promise<void>
  markBackupNeeded: () => void
  clearBackupNeeded: () => void
  saveBackup: () => Promise<string>
  restoreBackup: (text: string) => Promise<void>
  restoreFromSeed: () => Promise<void>
  finishRestore: () => Promise<void>
}

const empty: V03RuntimeValue = {
  desk: null,
  trades: [],
  fault: '',
  restoring: false,
  backupNeeded: false,
  user: '',
  seedHex: '',
  relays: [],
  refresh: async () => {},
  markBackupNeeded: () => {},
  clearBackupNeeded: () => {},
  saveBackup: async () => { throw new Error('The v0.3 desk is not running') },
  restoreBackup: async () => { throw new Error('The v0.3 desk is not running') },
  restoreFromSeed: async () => { throw new Error('The v0.3 desk is not running') },
  finishRestore: async () => { throw new Error('The v0.3 desk is not running') },
}

let current: V03RuntimeValue = empty
const listeners = new Set<() => void>()

function publish(next: V03RuntimeValue) {
  current = next
  for (const listener of listeners) listener()
}

export function useV03(): V03RuntimeValue {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => current,
  )
}

export function V03Runtime() {
  const { session, arkWallet, sandbox, customRelays, listings, trades: v02Trades } = useAppState()
  const relays = activeRelays(customRelays)
  const relayKey = relays.join('|')
  const relaysRef = useRef(relays)
  useEffect(() => {
    relaysRef.current = relays
  }, [relayKey])
  const user = session?.pubkey ?? ''
  const seedHex = session?.arkSecretHex ?? ''
  const [desk, setDesk] = useState<Desk | null>(null)
  const [switchOn, setSwitchOn] = useState(v03TradesEnabled)
  useEffect(() => subscribeV03Trades(() => setSwitchOn(v03TradesEnabled())), [])
  const v02Ref = useRef(v02Trades)
  useEffect(() => {
    v02Ref.current = v02Trades
  }, [v02Trades])

  useEffect(() => {
    if ((!v03TradesEnabled() && !v03OpenTradesMarked(user)) || sandbox || !session?.vaultUnlocked || !user || !seedHex || !arkWallet) {
      setDesk(null)
      publish({ ...empty, fault: current.fault })
      clearReservedV03Coins()
      return
    }
    let live: Desk
    try {
      live = browserDesk({
        user,
        seedHex,
        wallet: arkWallet,
        relays: relaysRef.current,
        watcher: WATCHER,
        extensions: PACKAGE2_EXTENSIONS,
      })
    } catch (error) {
      publish({ ...empty, fault: error instanceof Error ? error.message : 'The v0.3 desk could not start' })
      return
    }
    setDesk(live)
    const stop = runDesk(live, (error) => publish({ ...current, fault: error instanceof Error ? error.message : String(error) }))
    const off = live.onChange(() => { void sync(live, user, seedHex, relays, v02Ref.current) })
    void sync(live, user, seedHex, relays, v02Ref.current)
    const timer = window.setInterval(() => void sync(live, user, seedHex, relays, v02Ref.current), 5_000)
    return () => {
      off()
      stop()
      window.clearInterval(timer)
      clearReservedV03Coins()
      publish(empty)
      setDesk(null)
    }
  }, [sandbox, session?.vaultUnlocked, user, seedHex, arkWallet, relayKey, switchOn])

  useEffect(() => {
    if (!desk || !session?.pubkey || !v03TradesEnabled()) return
    const now = Math.floor(Date.now() / 1000)
    for (const listing of listings) {
      if (listing.pubkey !== session.pubkey || listing.sample) continue
      const v03 = readV03Listing(listing.event, now)
      if (!v03 || v03.tradeKey !== desk.listingKey(listing.d)) continue
      void desk.addListing(listing.event).catch((error: unknown) => {
        publish({ ...current, fault: error instanceof Error ? error.message : String(error) })
      })
    }
  }, [desk, listings, session?.pubkey, switchOn])

  return <V03Banners />
}

async function sync(desk: Desk, user: string, seedHex: string, relays: string[], v02Trades: StoredTrade[]) {
  const trades = await desk.list()
  setV03OpenTradeCount(user, trades.filter(({ record }) => !record.closed).length)
  setReservedV03Coins(await desk.reserved())
  const restoring = await desk.restoring()
  publish({
    ...helpers(desk, user, seedHex, v02Trades),
    desk,
    trades,
    fault: current.fault,
    restoring,
    backupNeeded: current.backupNeeded,
    user,
    seedHex,
    relays,
  })
}

function helpers(desk: Desk, user: string, seedHex: string, v02Trades: StoredTrade[]): V03RuntimeValue {
  const backupStore = () => ({ store: new BrowserStore(user), keys: new KeyRing(seedHex) })
  return {
    ...empty,
    desk,
    user,
    seedHex,
    refresh: () => sync(desk, user, seedHex, current.relays, v02Trades),
    markBackupNeeded: () => publish({ ...current, backupNeeded: true }),
    clearBackupNeeded: () => publish({ ...current, backupNeeded: false }),
    async saveBackup() {
      const { store, keys } = backupStore()
      const text = await exportBackup(store, keys)
      publish({ ...current, backupNeeded: false })
      return text
    },
    async restoreBackup(text) {
      if (v02Trades.some((item) => tradeAwaitingEscrowLock(item))) {
        throw new Error('Finish the v0.2 funding that is in progress before you restore.')
      }
      const { keys } = backupStore()
      const opened = await openBackup(text, keys)
      await desk.restore(opened.trades, opened.listings)
      publish({ ...current, restoring: true })
    },
    async restoreFromSeed() {
      if (v02Trades.some((item) => tradeAwaitingEscrowLock(item))) {
        throw new Error('Finish the v0.2 funding that is in progress before you restore.')
      }
      await desk.restore()
      publish({ ...current, restoring: true })
    },
    async finishRestore() {
      await desk.endRestore()
      publish({ ...current, restoring: false })
    },
  }
}

function V03Banners() {
  const runtime = useV03()
  if (!runtime.desk) return runtime.fault ? <p className="error">{runtime.fault}</p> : null
  return (
    <div className="v03-banners">
      <p className="notice" data-v03-one-device="true">
        Use this wallet on one device at a time. A second phone can lock the same coins.
      </p>
      {runtime.fault ? <p className="error" data-v03-runtime-fault="true">{runtime.fault}</p> : null}
      {runtime.backupNeeded ? (
        <p className="notice" data-v03-backup-prompt="true">
          Make a new backup now. The seed alone does not bring back every signature after a lock or a change of the terms.
        </p>
      ) : null}
      {runtime.restoring ? (
        <p className="notice" data-v03-restoring="true">
          Restore is reading copies from the relays. Keep this app open. Then finish the restore.
        </p>
      ) : null}
    </div>
  )
}
