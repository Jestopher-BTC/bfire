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
import { connectNip07, connectNip46, createEphemeralSession } from '../nostr/auth'
import { fetchListings, publishEvent } from '../nostr/relays'
import { listingFromEvent } from '../protocol/listing'
import { sampleListings } from '../sandbox/samples'
import { createActors, createTrade, startBoarding, type SandboxActors } from '../sandbox/engine'
import { loadJson, saveJson } from '../lib/storage'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'
import type { Listing, Role, Session, StoredTrade, Theme, TradeState } from '../types'
import { DEFAULT_FORFEIT, DEFAULT_RELAYS } from '../protocol/constants'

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
  signOut: () => void
}

const AppStateContext = createContext<AppStateValue | null>(null)

function relaysFromText(value: string[]): string[] {
  return value.map((item) => item.trim()).filter(Boolean)
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => loadJson<Theme>('theme', 'dark'))
  const [sandbox, setSandboxState] = useState(() => loadJson('sandbox', true))
  const [advanced, setAdvancedState] = useState(() => loadJson('advanced', false))
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [session, setSessionState] = useState<Session | null>(() => loadJson<Session | null>('session', null))
  const [listings, setListings] = useState<Listing[]>(() => sampleListings())
  const [trade, setTrade] = useState<TradeState | null>(null)
  const [trades, setTrades] = useState<StoredTrade[]>(() => loadJson<StoredTrade[]>('trades', []))
  const [lud16Draft, setLud16Draft] = useState(() => session?.lud16 ?? '')
  const [customRelays, setCustomRelaysState] = useState<string[]>(() => loadJson<string[]>('relays', []))
  const creatingSession = useRef(false)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    saveJson('theme', theme)
  }, [theme])

  useEffect(() => {
    saveJson('sandbox', sandbox)
  }, [sandbox])

  useEffect(() => {
    saveJson('advanced', advanced)
    if (!advanced) setInspectorOpen(false)
  }, [advanced])

  useEffect(() => {
    if (session) saveJson('session', session)
    else localStorage.removeItem('bfire:session')
  }, [session])

  useEffect(() => {
    saveJson('trades', trades)
  }, [trades])

  useEffect(() => {
    saveJson('relays', customRelays)
  }, [customRelays])

  const persistSession = (next: Session | null) => {
    setSessionState(next)
    if (next) setLud16Draft(next.lud16)
  }

  const signInEphemeral = useCallback(async () => {
    const next = await createEphemeralSession(lud16Draft)
    persistSession(next)
    return next
  }, [lud16Draft])

  useEffect(() => {
    if (session || creatingSession.current) return
    creatingSession.current = true
    void createEphemeralSession(lud16Draft)
      .then((next) => persistSession(next))
      .finally(() => {
        creatingSession.current = false
      })
  }, [session, lud16Draft])

  const refreshListings = useCallback(async () => {
    const remote = await fetchListings(3500, customRelays.length ? customRelays : DEFAULT_RELAYS)
    const parsed = remote
      .map((event) => listingFromEvent(event, false))
      .filter((item): item is Listing => Boolean(item))
    const samples = sampleListings()
    const merged = [...parsed]
    for (const sample of samples) {
      if (!merged.some((item) => item.id === sample.id)) merged.push(sample)
    }
    setListings(merged)
  }, [customRelays])

  useEffect(() => {
    void refreshListings()
  }, [refreshListings])

  const upsertTrade = useCallback((stored: StoredTrade) => {
    setTrades((prev) => [stored, ...prev.filter((item) => item.id !== stored.id)])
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
      if (session) {
        const next = { ...session, lud16 }
        persistSession(next)
        return next
      }
      const next = await createEphemeralSession(lud16)
      persistSession(next)
      return next
    },
    [session],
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
      addLocalListing: (listing) => setListings((prev) => [listing, ...prev.filter((item) => item.id !== listing.id)]),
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
      signInNip07: async () => persistSession(await connectNip07(lud16Draft, session?.arkSecretHex)),
      signInNip46: async (uri: string) => persistSession(await connectNip46(uri, lud16Draft)),
      signOut: () => persistSession(null),
    }),
    [
      theme,
      sandbox,
      advanced,
      inspectorOpen,
      session,
      listings,
      refreshListings,
      trade,
      trades,
      upsertTrade,
      startTrade,
      lud16Draft,
      saveLightningAddress,
      customRelays,
      signInEphemeral,
    ],
  )

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext)
  if (!value) throw new Error('AppState missing')
  return value
}

export async function publishListingEvent(listing: Listing, relays: string[] = DEFAULT_RELAYS): Promise<string> {
  const result = await publishEvent(listing.event, relays)
  if (result.ok.length === 0) {
    return 'Saved on this phone. You can still copy the share link and send it to a buyer.'
  }
  return 'Your listing is live. Copy the link and share it anywhere.'
}

export { DEFAULT_FORFEIT }
