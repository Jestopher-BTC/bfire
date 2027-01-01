import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../../state/AppState'
import { browserDesk, runDesk } from '../../state/v03/browser'
import type { Desk, TradeSummary } from '../../state/v03/desk'
import { exportBackup, openBackup } from '../../state/v03/backup'
import { KeyRing } from '../../state/v03/keys'
import { BrowserStore } from '../../state/v03/store'
import { PACKAGE2_EXTENSIONS } from '../../protocol/v03/ext'
import { readV03Listing } from '../../protocol/v03/listing'
import { activeRelays } from '../../nostr/relayList'
import { setReservedV03Coins, setV03DeskLoaded } from '../../ark/v03Reserved'
import { currentV02TradesAwaitingLock } from '../../lib/v02AwaitingLock'
import { markV03BackupSaved } from '../../lib/v03Backup'
import { setV03OpenTradeCount, v03OpenTradesMarked, v03OpenWorkCount } from '../../lib/v03OpenTrades'
import { setV03TradeSnapshot } from '../../lib/v03TradeSnapshot'
import { subscribeV03Trades, v03TradesEnabled } from '../../lib/v03Trades'
import { v03WatcherUrl } from '../../lib/v03Watcher'
import { Disclosure } from '../Section'
import { alertForTrades } from './alerts'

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
  cancelRestore: () => Promise<void>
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
  cancelRestore: async () => { throw new Error('The v0.3 desk is not running') },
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
  const { session, arkWallet, sandbox, customRelays, listings } = useAppState()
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
  useEffect(() => {
    if ((!v03TradesEnabled() && !v03OpenTradesMarked(user)) || sandbox || !session?.vaultUnlocked || !user || !seedHex || !arkWallet) {
      setDesk(null)
      setV03DeskLoaded(false)
      setV03TradeSnapshot([])
      publish({ ...empty, fault: current.fault })
      return
    }
    let live: Desk
    try {
      const watcher = v03WatcherUrl()
      live = browserDesk({
        user,
        seedHex,
        wallet: arkWallet,
        relays: relaysRef.current,
        ...(watcher ? { watcher } : {}),
        extensions: PACKAGE2_EXTENSIONS,
      })
    } catch (error) {
      setV03DeskLoaded(false)
      publish({ ...empty, fault: error instanceof Error ? error.message : 'The v0.3 desk could not start' })
      return
    }
    setDesk(live)
    setV03DeskLoaded(true)
    const stop = runDesk(live, (error) => publish({ ...current, fault: error instanceof Error ? error.message : String(error) }))
    const off = live.onChange(() => { void sync(live, user, seedHex, relays) })
    void sync(live, user, seedHex, relays)
    const timer = window.setInterval(() => void sync(live, user, seedHex, relays), 5_000)
    return () => {
      off()
      stop()
      window.clearInterval(timer)
      setV03DeskLoaded(false)
      // Keep the last trades on screen while the desk starts again. Clearing them made a live trade vanish.
      publish({ ...current, desk: null })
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

/** One failed request is not news after the next good minute. */
const FAULT_SEC = 60
let faultSince = { text: '', at: 0 }

function freshFault(fault: string): string {
  const now = Date.now() / 1000
  if (fault !== faultSince.text) faultSince = { text: fault, at: now }
  return fault && now - faultSince.at < FAULT_SEC ? fault : ''
}

async function sync(desk: Desk, user: string, seedHex: string, relays: string[]) {
  await desk.clearHalfStartedRestore?.()
  const trades = await desk.list()
  const restoring = await desk.restoring()
  setV03OpenTradeCount(user, v03OpenWorkCount(trades.filter(({ record }) => !record.closed).length, restoring))
  setReservedV03Coins(await desk.reserved())
  try {
    alertForTrades(user, trades)
  } catch {
    // An alert must never stop the trades from updating.
  }
  setV03TradeSnapshot(trades)
  publish({
    ...helpers(desk, user, seedHex),
    desk,
    trades,
    fault: freshFault(current.fault),
    restoring,
    backupNeeded: current.backupNeeded,
    user,
    seedHex,
    relays,
  })
}

function markBackupNeeded() {
  if (current.backupNeeded) return
  publish({ ...current, backupNeeded: true })
}

function helpers(desk: Desk, user: string, seedHex: string): V03RuntimeValue {
  const backupStore = () => ({ store: new BrowserStore(user), keys: new KeyRing(seedHex) })
  return {
    ...empty,
    desk,
    user,
    seedHex,
    refresh: () => sync(desk, user, seedHex, current.relays),
    markBackupNeeded,
    clearBackupNeeded: () => publish({ ...current, backupNeeded: false }),
    async saveBackup() {
      const { store, keys } = backupStore()
      const text = await exportBackup(store, keys)
      markV03BackupSaved(current.trades.flatMap(({ record }) => ('txid' in record.place && record.place.txid ? [record.place.txid] : [])))
      publish({ ...current, backupNeeded: false })
      return text
    },
    async restoreBackup(text) {
      if (currentV02TradesAwaitingLock()) {
        throw new Error('Finish the v0.2 funding that is in progress before you restore.')
      }
      const { keys } = backupStore()
      const opened = await openBackup(text, keys)
      await desk.restore(opened.trades, opened.listings)
      publish({ ...current, restoring: true })
    },
    async restoreFromSeed() {
      if (currentV02TradesAwaitingLock()) {
        throw new Error('Finish the v0.2 funding that is in progress before you restore.')
      }
      await desk.restore()
      publish({ ...current, restoring: true })
    },
    async finishRestore() {
      await desk.endRestore()
      publish({ ...current, restoring: false })
    },
    async cancelRestore() {
      await desk.cancelRestore()
      publish({ ...current, restoring: false })
    },
  }
}

/** Tests bind a real desk to the same runtime store the screens read. */
export function bindV03RuntimeForTests(next: V03RuntimeValue): void {
  publish(next)
}

function V03Banners() {
  const runtime = useV03()
  if (!runtime.fault && !runtime.restoring) return null
  return (
    <div className="v03-banners">
      {runtime.fault ? (
        <div className="notice" role="status" data-v03-runtime-fault="true">
          <p>BFire had a problem with your trades. It tries again by itself.</p>
          <Disclosure title="Details for support"><p className="break">{runtime.fault}</p></Disclosure>
        </div>
      ) : null}
      {runtime.restoring ? (
        <p className="notice" role="status" data-v03-restoring="true">
          Finding your trades. Keep BFire open here, and close it on your other devices. <Link to="/trades">See progress</Link>
        </p>
      ) : null}
    </div>
  )
}
