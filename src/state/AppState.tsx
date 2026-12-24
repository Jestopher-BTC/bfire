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
import { describeListingPublish, fetchListings, publishEvent, type PublishResult } from '../nostr/relays'
import { listingFromEvent } from '../protocol/listing'
import { sampleListings } from '../sandbox/samples'
import { createActors, createTrade, startBoarding, type SandboxActors } from '../sandbox/engine'
import { loadLocalListings, mergeListings, saveLocalListings } from '../lib/listingsStore'
import { loadJson, removeKey, saveJson, STORAGE_KEYS } from '../lib/storage'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'
import type { Listing, Role, Session, StoredTrade, Theme, TradeState } from '../types'
import { DEFAULT_FORFEIT, DEFAULT_RELAYS } from '../protocol/constants'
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
}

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
  const creatingSession = useRef(false)
  const signedOut = useRef(false)
  const hydrated = useRef(false)
  const [arkWallet, setArkWallet] = useState<ManagedArkWallet | null>(null)
  const [arkStatus, setArkStatus] = useState<ArkWalletStatus | null>(null)
  const [arkError, setArkError] = useState('')
  const [arkOpening, setArkOpening] = useState(false)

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
  }, [trades])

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
    if (next) {
      signedOut.current = false
      saveJson(STORAGE_KEYS.session, next)
      if (next.lud16) {
        saveJson(STORAGE_KEYS.lud16, next.lud16)
        setLud16DraftState(next.lud16)
      }
      if (next.nip46ClientSecretHex) saveJson(STORAGE_KEYS.nip46ClientSecret, next.nip46ClientSecretHex)
      return
    }
    signedOut.current = true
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
      if (sandbox || !session?.arkSecretHex) {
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
          setArkError(error instanceof Error ? error.message : 'Could not open the Arkade wallet.')
        }
      } finally {
        if (!cancelled) setArkOpening(false)
      }
    }
    void syncWallet()
    return () => {
      cancelled = true
    }
  }, [sandbox, session?.arkSecretHex])

  const signInEphemeral = useCallback(async () => {
    const next = await createEphemeralSession(lud16Draft)
    persistSession(next)
    return next
  }, [lud16Draft, persistSession])

  useEffect(() => {
    if (session || creatingSession.current) return
    const stored = readStoredSession()
    if (stored) {
      persistSession(stored)
      return
    }
    creatingSession.current = true
    void createEphemeralSession(lud16Draft)
      .then((next) => persistSession(next))
      .finally(() => {
        creatingSession.current = false
      })
  }, [session, lud16Draft, persistSession])

  const refreshListings = useCallback(async () => {
    const remote = await fetchListings(3500, activeRelays(customRelays))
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

  const upsertTrade = useCallback((stored: StoredTrade) => {
    setTrades((prev) => {
      const next = [stored, ...prev.filter((item) => item.id !== stored.id)]
      persistTrades(next)
      return next
    })
    setTrade(stored.trade)
  }, [])

  const startTrade = useCallback(
    async (listing: Listing, options?: { demo?: boolean; userRole?: Role }) => {
      const demo = options?.demo ?? sandbox
      const userRole = options?.userRole ?? 'buyer'
      const actors: SandboxActors = createActors(listing)
      const payout = session?.lud16 && isLightningAddress(session.lud16) ? session.lud16 : 'you@wallet.com'
      const created = createTrade(
        listing,
        actors,
        userRole === 'buyer' ? payout : 'buyer@wallet.com',
        userRole === 'seller' ? payout : listing.sample ? 'seller@wallet.com' : payout,
      )
      const boarded = await startBoarding({ ...created, sandbox: demo })
      const stored: StoredTrade = {
        id: boarded.tradeId,
        demo,
        userRole,
        trade: boarded,
        actors,
      }
      upsertTrade(stored)
      return stored
    },
    [sandbox, session?.lud16, upsertTrade],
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
      setSandbox: setSandboxState,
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
      signOut: () => persistSession(null),
      arkWallet,
      arkStatus,
      arkError,
      arkOpening,
      refreshArkWallet,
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
    ],
  )

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext)
  if (!value) throw new Error('AppState missing')
  return value
}

export async function publishListingEvent(
  listing: Listing,
  relays: string[] = DEFAULT_RELAYS,
): Promise<PublishResult & { live: boolean; message: string }> {
  const targets = activeRelays(relays)
  const result = await publishEvent(listing.event, targets)
  return { ...result, ...describeListingPublish(result, targets.length) }
}

export { DEFAULT_FORFEIT }
