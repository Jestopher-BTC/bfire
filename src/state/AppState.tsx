import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  connectNip07,
  connectNip46,
  createEphemeralSession,
  createSignerConnectUri,
  waitForNostrConnect,
} from '../nostr/auth'
import { activeRelays, migrateStoredRelays } from '../nostr/relayList'
import { fetchListings, onRelayReconnect } from '../nostr/relays'
import { listingFromEvent } from '../protocol/listing'
import { sampleListings } from '../sandbox/samples'
import { createActors, createLiveActors, createTrade, startBoarding, type SandboxActors } from '../sandbox/engine'
import { loadLocalListings, mergeListings, saveLocalListings } from '../lib/listingsStore'
import { loadJson, removeKey, saveJson, STORAGE_KEYS } from '../lib/storage'
import { migrateToV02 } from '../lib/migrate'
import { markOnboardingComplete, needsOnboarding } from '../lib/onboarding'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'
import { notificationPermission, showTradeNotification } from '../lib/notifications'
import {
  applyIncomingTradeWrap,
  fetchTradeWraps,
  publishLiveTrade,
  readTradeWrap,
  shouldRememberTradeWrap,
  subscribeTradeWraps,
} from '../nostr/tradeSync'
import { roleForStoredTrade } from '../protocol/tradeSync'
import type { Listing, Role, Session, StoredTrade, Theme, TradeState, TradeToast } from '../types'
import type { Event as NostrEvent } from 'nostr-tools'
import { DEFAULT_FORFEIT } from '../protocol/constants'
import { diagLog } from '../lib/diagLog'
import {
  disposeArkWallet,
  ensureArkWallet,
  getActiveArkWallet,
  type ArkWalletStatus,
  type ManagedArkWallet,
} from '../ark/wallet'

interface AppStateValue {
  theme: Theme
  setTheme: (theme: Theme) => void
  sandbox: boolean
  setSandbox: (value: boolean) => void
  advanced: boolean
  setAdvanced: (value: boolean) => void
  inspectorOpen: boolean
  setInspectorOpen: (value: boolean) => void
  session: Session | null
  setSession: (session: Session | null) => void
  listings: Listing[]
  refreshListings: () => Promise<void>
  addLocalListing: (listing: Listing) => void
  trade: TradeState | null
  setTrade: (trade: TradeState | null) => void
  trades: StoredTrade[]
  upsertTrade: (stored: StoredTrade) => void
  startTrade: (listing: Listing, options?: { demo?: boolean; userRole?: Role }) => Promise<StoredTrade>
  unreadTradeCount: number
  unreadTradeIds: string[]
  markTradesRead: (tradeId?: string) => void
  refreshTradeSync: () => Promise<void>
  tradeSyncStatus: string
  tradeToast: TradeToast | null
  dismissTradeToast: () => void
  lud16Draft: string
  setLud16Draft: (value: string) => void
  saveLightningAddress: (value: string) => Promise<Session>
  customRelays: string[]
  setCustomRelays: (relays: string[]) => void
  signInEphemeral: () => Promise<Session>
  signInNip07: () => Promise<void>
  signInNip46: (uri: string) => Promise<void>
  beginSignerPairing: () => string
  finishSignerPairing: (uri: string) => Promise<void>
  signOut: () => void
  arkWallet: ManagedArkWallet | null
  arkStatus: ArkWalletStatus | null
  arkError: string
  arkOpening: boolean
  refreshArkWallet: () => Promise<void>
  displayName: string
  setDisplayName: (value: string) => void
  onboardingNeeded: boolean
  completeOnboarding: () => void
  setupToast: string
  dismissSetupToast: () => void
}

migrateToV02()

const AppStateContext = createContext<AppStateValue | null>(null)

function relaysFromText(value: string[]): string[] {
  return value.map((item) => item.trim()).filter(Boolean)
}

function readStoredSession(): Session | null {
  const stored = loadJson<Session | null>(STORAGE_KEYS.session, null)
  if (!stored || typeof stored !== 'object' || !stored.pubkey) return null
  return stored
}

function persistTrades(trades: StoredTrade[]): void {
  if (saveJson(STORAGE_KEYS.trades, trades)) return
  const slim = trades.map((item) => ({
    ...item,
    trade: {
      ...item.trade,
      listing: {
        ...item.trade.listing,
        image: item.trade.listing.image.startsWith('data:') ? '/listings/camera.svg' : item.trade.listing.image,
      },
    },
  }))
  saveJson(STORAGE_KEYS.trades, slim)
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => loadJson<Theme>(STORAGE_KEYS.theme, 'dark'))
  const [sandbox, setSandboxState] = useState(() => loadJson(STORAGE_KEYS.sandbox, true))
  const [advanced, setAdvancedState] = useState(() => loadJson(STORAGE_KEYS.advanced, false))
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [session, setSessionState] = useState<Session | null>(() => readStoredSession())
  const [localListings, setLocalListings] = useState<Listing[]>(() => loadLocalListings())
  const [listings, setListings] = useState<Listing[]>(() => mergeListings([], loadLocalListings(), sampleListings()))
  const [trade, setTrade] = useState<TradeState | null>(null)
  const [trades, setTrades] = useState<StoredTrade[]>(() => loadJson<StoredTrade[]>(STORAGE_KEYS.trades, []))
  const [lud16Draft, setLud16DraftState] = useState(() => readStoredSession()?.lud16 || loadJson(STORAGE_KEYS.lud16, ''))
  const [customRelays, setCustomRelaysState] = useState<string[]>(() =>
    migrateStoredRelays(loadJson<string[]>(STORAGE_KEYS.relays, [])),
  )
  const signedOut = useRef(false)
  const hydrated = useRef(false)
  const [arkWallet, setArkWallet] = useState<ManagedArkWallet | null>(null)
  const [arkStatus, setArkStatus] = useState<ArkWalletStatus | null>(null)
  const [arkError, setArkError] = useState('')
  const [arkOpening, setArkOpening] = useState(false)
  const [unreadTradeIds, setUnreadTradeIds] = useState<string[]>(() => loadJson<string[]>(STORAGE_KEYS.unreadTrades, []))
  const [tradeSyncStatus, setTradeSyncStatus] = useState('')
  const [tradeToast, setTradeToast] = useState<TradeToast | null>(null)
  const tradesRef = useRef(trades)
  const listingsRef = useRef(listings)
  const sessionRef = useRef(session)
  const sandboxRef = useRef(sandbox)
  const customRelaysRef = useRef(customRelays)
  const seenWrapIds = useRef(new Set(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, [])))
  const inFlightWrapIds = useRef(new Set<string>())
  const [relayEpoch, setRelayEpoch] = useState(0)
  const [displayName, setDisplayNameState] = useState(() => loadJson(STORAGE_KEYS.displayName, ''))
  const [setupToast, setSetupToast] = useState('')
  const [onboardingEpoch, setOnboardingEpoch] = useState(0)

  useEffect(() => {
    hydrated.current = true
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    saveJson(STORAGE_KEYS.theme, theme)
  }, [theme])

  useEffect(() => {
    saveJson(STORAGE_KEYS.sandbox, sandbox)
  }, [sandbox])

  useEffect(() => {
    saveJson(STORAGE_KEYS.advanced, advanced)
    if (!advanced) setInspectorOpen(false)
  }, [advanced])

  useEffect(() => {
    if (!hydrated.current && !session) return
    if (session) saveJson(STORAGE_KEYS.session, session)
    else if (signedOut.current) removeKey(STORAGE_KEYS.session)
  }, [session])

  useEffect(() => {
    persistTrades(trades)
    tradesRef.current = trades
  }, [trades])

  useEffect(() => {
    listingsRef.current = listings
  }, [listings])

  useEffect(() => {
    sessionRef.current = session
  }, [session])

  useEffect(() => {
    sandboxRef.current = sandbox
  }, [sandbox])

  useEffect(() => {
    customRelaysRef.current = customRelays
  }, [customRelays])

  useEffect(() => {
    saveJson(STORAGE_KEYS.unreadTrades, unreadTradeIds)
  }, [unreadTradeIds])

  useEffect(() => {
    saveJson(STORAGE_KEYS.relays, customRelays)
  }, [customRelays])

  useEffect(() => {
    saveLocalListings(localListings)
  }, [localListings])

  const setLud16Draft = useCallback((value: string) => {
    setLud16DraftState(value)
    saveJson(STORAGE_KEYS.lud16, value)
  }, [])

  const persistSession = useCallback((next: Session | null) => {
    setSessionState(next)
    sessionRef.current = next
    if (next) {
      signedOut.current = false
      const previous = sessionRef.current
      if (!previous || previous.pubkey !== next.pubkey || previous.method !== next.method) {
        diagLog('auth', 'signer-connect', {
          method: next.method,
          pubkey: next.pubkey.slice(0, 8),
        })
      }
      saveJson(STORAGE_KEYS.session, next)
      if (next.lud16) {
        saveJson(STORAGE_KEYS.lud16, next.lud16)
        setLud16DraftState(next.lud16)
      }
      if (next.nip46ClientSecretHex) saveJson(STORAGE_KEYS.nip46ClientSecret, next.nip46ClientSecretHex)
      return
    }
    signedOut.current = true
    if (sessionRef.current) diagLog('auth', 'signer-disconnect', { method: sessionRef.current.method })
    removeKey(STORAGE_KEYS.session)
  }, [])

  const refreshArkWallet = useCallback(async () => {
    const current = getActiveArkWallet()
    if (!current) return
    const next = await current.refresh()
    setArkStatus(next)
    setArkError('')
  }, [])

  useEffect(() => {
    let cancelled = false
    async function syncWallet() {
      if (sandbox || !session?.arkSecretHex || !session.vaultUnlocked) {
        await disposeArkWallet()
        if (!cancelled) {
          setArkWallet(null)
          setArkStatus(null)
          setArkError('')
          setArkOpening(false)
        }
        return
      }
      setArkOpening(true)
      try {
        const managed = await ensureArkWallet(session.arkSecretHex)
        const status = await managed.refresh()
        if (!cancelled) {
          setArkWallet(managed)
          setArkStatus(status)
          setArkError('')
        }
      } catch (error) {
        await disposeArkWallet()
        if (!cancelled) {
          setArkWallet(null)
          setArkStatus(null)
          const message = error instanceof Error ? error.message : 'Could not open the Arkade wallet.'
          setArkError(message)
          diagLog('arkade', 'wallet-init', { ok: false, error: message }, 'error')
        }
      } finally {
        if (!cancelled) setArkOpening(false)
      }
    }
    void syncWallet()
    return () => {
      cancelled = true
    }
  }, [sandbox, session?.arkSecretHex, session?.vaultUnlocked])

  const signInEphemeral = useCallback(async () => {
    const next = await createEphemeralSession(lud16Draft)
    persistSession(next)
    return next
  }, [lud16Draft, persistSession])

  useEffect(() => {
    if (session) return
    const stored = readStoredSession()
    if (stored) persistSession(stored)
  }, [session, persistSession])

  const refreshListings = useCallback(async () => {
    const remote = await fetchListings(undefined, activeRelays(customRelays))
    const parsed = remote
      .map((event) => listingFromEvent(event, false))
      .filter((item): item is Listing => Boolean(item))
    const local = loadLocalListings()
    setLocalListings(local)
    setListings(mergeListings(parsed, local, sampleListings()))
  }, [customRelays])

  useEffect(() => {
    void refreshListings()
  }, [refreshListings])

  const addLocalListing = useCallback((listing: Listing) => {
    setLocalListings((prev) => {
      const next = [listing, ...prev.filter((item) => item.id !== listing.id)]
      saveLocalListings(next)
      return next
    })
    setListings((prev) => [listing, ...prev.filter((item) => item.id !== listing.id)])
  }, [])

  const rememberWrapId = useCallback((id: string) => {
    seenWrapIds.current.add(id)
    saveJson(STORAGE_KEYS.seenTradeWraps, [...seenWrapIds.current].slice(-400))
  }, [])

  const publishStoredTrade = useCallback(
    async (stored: StoredTrade, created = false) => {
      const currentSession = sessionRef.current
      if (!currentSession || stored.demo || stored.trade.sandbox || sandboxRef.current) return
      try {
        const result = await publishLiveTrade(stored, currentSession, customRelaysRef.current, { created })
        if (result.message) setTradeSyncStatus(result.message)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not send this trade update.'
        setTradeSyncStatus(message)
        diagLog('trade', 'publish', { tradeId: stored.id, error: message }, 'error')
      }
    },
    [],
  )

  const upsertTrade = useCallback(
    (stored: StoredTrade, options?: { publish?: boolean; created?: boolean }) => {
      const now = Math.floor(Date.now() / 1000)
      const stamped: StoredTrade = {
        ...stored,
        updatedAt: options?.publish === false ? (stored.updatedAt ?? now) : now,
        userRole: roleForStoredTrade(stored, sessionRef.current?.pubkey),
      }
      setTrades((prev) => {
        const next = [stamped, ...prev.filter((item) => item.id !== stamped.id)]
        persistTrades(next)
        tradesRef.current = next
        return next
      })
      setTrade(stamped.trade)
      if (options?.publish !== false) {
        void publishStoredTrade(stamped, options?.created)
      }
    },
    [publishStoredTrade],
  )

  const markTradesRead = useCallback((tradeId?: string) => {
    setUnreadTradeIds((prev) => (tradeId ? prev.filter((id) => id !== tradeId) : []))
  }, [])

  const dismissTradeToast = useCallback(() => setTradeToast(null), [])

  const notifyIncomingTrade = useCallback((stored: StoredTrade, created: boolean) => {
    setUnreadTradeIds((prev) => (prev.includes(stored.id) ? prev : [stored.id, ...prev]))
    const title = created ? 'New trade' : 'Trade update'
    const body = created
      ? `${stored.trade.listing.title} — a buyer started this trade.`
      : `${stored.trade.listing.title} — the other person updated this trade.`
    setTradeToast({ tradeId: stored.id, title, body })
    if (notificationPermission() === 'granted') {
      void showTradeNotification(title, body, `trade:${stored.id}:${stored.updatedAt ?? 0}`, `${window.location.origin}/trades/${stored.id}`)
    }
  }, [])

  const ingestTradeWrap = useCallback(
    async (wrap: NostrEvent) => {
      const currentSession = sessionRef.current
      if (!currentSession || sandboxRef.current) return
      if (seenWrapIds.current.has(wrap.id) || inFlightWrapIds.current.has(wrap.id)) return
      inFlightWrapIds.current.add(wrap.id)
      try {
        const read = await readTradeWrap(currentSession, wrap)
        if ('skipped' in read) {
          if (shouldRememberTradeWrap(read)) rememberWrapId(wrap.id)
          if (read.nip44 || read.retryable) setTradeSyncStatus(read.reason)
          return
        }
        rememberWrapId(wrap.id)
        const existing = tradesRef.current.find((item) => item.id === read.payload.tradeId)
        const cachedListing =
          listingsRef.current.find((item) => item.d === read.payload.listingD && item.pubkey === read.payload.sellerPubkey) ??
          existing?.trade.listing
        const merged = applyIncomingTradeWrap({
          existing,
          incoming: read,
          sessionPubkey: currentSession.pubkey,
          cachedListing,
          seenWrapIds: seenWrapIds.current,
        })
        if (!merged.accepted || !merged.stored) {
          diagLog('trade', merged.duplicate ? 'merge-duplicate' : 'merge-rejected', {
            tradeId: read.payload.tradeId,
            listingD: read.payload.listingD,
          })
          return
        }
        diagLog('trade', 'merge', {
          tradeId: merged.stored.id,
          listingD: read.payload.listingD,
          incoming: merged.incoming,
        })
        let next = merged.stored
        const localRole = roleForStoredTrade(next, currentSession.pubkey)
        next = {
          ...next,
          userRole: localRole,
          actors: {
            ...next.actors,
            buyerSecret: localRole === 'buyer' ? currentSession.secretHex ?? next.actors.buyerSecret : next.actors.buyerSecret,
            sellerSecret: localRole === 'seller' ? currentSession.secretHex ?? next.actors.sellerSecret : next.actors.sellerSecret,
            buyerArkSecret: localRole === 'buyer' ? currentSession.arkSecretHex : next.actors.buyerArkSecret,
            sellerArkSecret: localRole === 'seller' ? currentSession.arkSecretHex : next.actors.sellerArkSecret,
            buyerArkPk: next.actors.buyerArkPk || (localRole === 'buyer' ? currentSession.arkPubkey : ''),
            sellerArkPk: next.actors.sellerArkPk || (localRole === 'seller' ? currentSession.arkPubkey : ''),
          },
          trade: {
            ...next.trade,
            buyerArkPk: next.trade.buyerArkPk || (localRole === 'buyer' ? currentSession.arkPubkey : next.trade.buyerArkPk),
            sellerArkPk: next.trade.sellerArkPk || (localRole === 'seller' ? currentSession.arkPubkey : next.trade.sellerArkPk),
            sellerLud16:
              localRole === 'seller' && currentSession.lud16 && isLightningAddress(currentSession.lud16)
                ? currentSession.lud16
                : next.trade.sellerLud16,
          },
        }
        const sellerFilled =
          localRole === 'seller' &&
          (!existing?.trade.sellerArkPk || existing.trade.sellerLud16 !== next.trade.sellerLud16)
        upsertTrade(next, { publish: sellerFilled })
        if (merged.incoming) notifyIncomingTrade(next, !existing)
      } finally {
        inFlightWrapIds.current.delete(wrap.id)
      }
    },
    [notifyIncomingTrade, rememberWrapId, upsertTrade],
  )

  const refreshTradeSync = useCallback(async () => {
    const currentSession = sessionRef.current
    if (!currentSession || sandboxRef.current) return
    setTradeSyncStatus('Checking relays for trade updates…')
    try {
      const wraps = await fetchTradeWraps(currentSession, customRelaysRef.current)
      for (const wrap of wraps) {
        await ingestTradeWrap(wrap)
      }
      setTradeSyncStatus((prev) => (prev === 'Checking relays for trade updates…' ? '' : prev))
    } catch (error) {
      setTradeSyncStatus(error instanceof Error ? error.message : 'Could not refresh trades from relays.')
    }
  }, [ingestTradeWrap])

  useEffect(() => {
    if (sandbox || !session?.pubkey) return
    return onRelayReconnect(() => {
      setRelayEpoch((value) => value + 1)
      void refreshTradeSync()
    })
  }, [sandbox, session?.pubkey, refreshTradeSync])

  useEffect(() => {
    if (sandbox || !session?.pubkey) return
    let closed = false
    void refreshTradeSync()
    const sub = subscribeTradeWraps(session, customRelays, (wrap) => {
      if (!closed) void ingestTradeWrap(wrap)
    })
    return () => {
      closed = true
      sub.close()
    }
  }, [sandbox, session, customRelays, refreshTradeSync, ingestTradeWrap, relayEpoch])

  const startTrade = useCallback(
    async (listing: Listing, options?: { demo?: boolean; userRole?: Role }) => {
      const demo = options?.demo ?? sandbox
      const userRole = options?.userRole ?? 'buyer'
      if (!demo && !session) throw new Error('Sign in before starting a live trade.')
      if (!demo && !listing.pubkey) throw new Error('This listing is missing the seller Nostr key.')
      const actors: SandboxActors = demo || !session ? createActors(listing) : createLiveActors(listing, session, userRole)
      const payout = session?.lud16 && isLightningAddress(session.lud16) ? session.lud16 : 'you@wallet.com'
      const created = createTrade(
        listing,
        actors,
        userRole === 'buyer' ? payout : 'buyer@wallet.com',
        userRole === 'seller' ? payout : demo ? (listing.sample ? 'seller@wallet.com' : payout) : '',
        demo,
      )
      const boarded = await startBoarding({ ...created, sandbox: demo })
      const stored: StoredTrade = {
        id: boarded.tradeId,
        demo,
        userRole: demo ? userRole : roleForStoredTrade({ id: boarded.tradeId, demo, userRole, trade: boarded, actors }, session?.pubkey),
        trade: boarded,
        actors,
        updatedAt: Math.floor(Date.now() / 1000),
      }
      upsertTrade(stored, { created: true })
      return stored
    },
    [sandbox, session, upsertTrade],
  )

  const saveLightningAddress = useCallback(
    async (value: string) => {
      const lud16 = normalizeLightningAddress(value)
      if (!isLightningAddress(lud16)) {
        throw new Error('Enter a Lightning Address like you@strike.me')
      }
      setLud16Draft(lud16)
      saveJson(STORAGE_KEYS.lud16, lud16)
      const current = session ?? readStoredSession()
      if (current) {
        const next = { ...current, lud16 }
        persistSession(next)
        return next
      }
      const next = await createEphemeralSession(lud16)
      persistSession(next)
      return next
    },
    [session, persistSession, setLud16Draft],
  )

  const signInNip07 = useCallback(async () => {
    persistSession(await connectNip07(lud16Draft, session?.arkSecretHex))
  }, [lud16Draft, persistSession, session?.arkSecretHex])

  const signInNip46 = useCallback(
    async (uri: string) => {
      persistSession(await connectNip46(uri, lud16Draft, session))
    },
    [lud16Draft, persistSession, session],
  )

  const beginSignerPairing = useCallback(() => {
    return createSignerConnectUri(session?.nip46ClientSecretHex, customRelays)
  }, [customRelays, session?.nip46ClientSecretHex])

  const finishSignerPairing = useCallback(
    async (uri: string) => {
      persistSession(await waitForNostrConnect(uri, lud16Draft, session))
    },
    [lud16Draft, persistSession, session],
  )

  const value = useMemo<AppStateValue>(
    () => ({
      theme,
      setTheme: setThemeState,
      sandbox,
      setSandbox: (value: boolean) => {
        diagLog('ui', 'mode-switch', { mode: value ? 'practice' : 'live' })
        setSandboxState(value)
      },
      advanced,
      setAdvanced: setAdvancedState,
      inspectorOpen,
      setInspectorOpen,
      session,
      setSession: persistSession,
      listings,
      refreshListings,
      addLocalListing,
      trade,
      setTrade,
      trades,
      upsertTrade,
      startTrade,
      unreadTradeCount: unreadTradeIds.length,
      unreadTradeIds,
      markTradesRead,
      refreshTradeSync,
      tradeSyncStatus,
      tradeToast,
      dismissTradeToast,
      lud16Draft,
      setLud16Draft,
      saveLightningAddress,
      customRelays,
      setCustomRelays: (relays) => setCustomRelaysState(relaysFromText(relays)),
      signInEphemeral,
      signInNip07,
      signInNip46,
      beginSignerPairing,
      finishSignerPairing,
      signOut: () => {
        persistSession(null)
      },
      arkWallet,
      arkStatus,
      arkError,
      arkOpening,
      refreshArkWallet,
      displayName,
      setDisplayName: (value: string) => {
        setDisplayNameState(value)
        saveJson(STORAGE_KEYS.displayName, value)
      },
      onboardingNeeded: needsOnboarding(session),
      completeOnboarding: () => {
        if (session?.pubkey) markOnboardingComplete(session.pubkey)
        setOnboardingEpoch((value) => value + 1)
        setSetupToast("You're set. On another device, just connect the same account.")
      },
      setupToast,
      dismissSetupToast: () => setSetupToast(''),
    }),
    [
      theme,
      sandbox,
      advanced,
      inspectorOpen,
      session,
      persistSession,
      listings,
      refreshListings,
      addLocalListing,
      trade,
      trades,
      upsertTrade,
      startTrade,
      unreadTradeIds,
      markTradesRead,
      refreshTradeSync,
      tradeSyncStatus,
      tradeToast,
      dismissTradeToast,
      lud16Draft,
      setLud16Draft,
      saveLightningAddress,
      customRelays,
      signInEphemeral,
      signInNip07,
      signInNip46,
      beginSignerPairing,
      finishSignerPairing,
      arkWallet,
      arkStatus,
      arkError,
      arkOpening,
      refreshArkWallet,
      displayName,
      setupToast,
      onboardingEpoch,
    ],
  )

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext)
  if (!value) throw new Error('AppState missing')
  return value
}

export { publishListingEvent } from '../lib/publishListing'
export { DEFAULT_FORFEIT }
