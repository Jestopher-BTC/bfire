import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { connectNip07, connectNip46, createEphemeralSession } from '../nostr/auth'
import { fetchListings, publishEvent } from '../nostr/relays'
import { listingFromEvent } from '../protocol/listing'
import { sampleListings } from '../sandbox/samples'
import { loadJson, saveJson } from '../lib/storage'
import type { Listing, Session, Theme, TradeState } from '../types'
import { DEFAULT_FORFEIT } from '../protocol/constants'

interface AppStateValue {
  theme: Theme
  setTheme: (theme: Theme) => void
  sandbox: boolean
  setSandbox: (value: boolean) => void
  inspectorOpen: boolean
  setInspectorOpen: (value: boolean) => void
  session: Session | null
  setSession: (session: Session | null) => void
  listings: Listing[]
  relayNote: string
  refreshListings: () => Promise<void>
  addLocalListing: (listing: Listing) => void
  trade: TradeState | null
  setTrade: (trade: TradeState | null) => void
  lud16Draft: string
  setLud16Draft: (value: string) => void
  signInEphemeral: () => Promise<Session>
  signInNip07: () => Promise<void>
  signInNip46: (uri: string) => Promise<void>
  signOut: () => void
}

const AppStateContext = createContext<AppStateValue | null>(null)

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => loadJson<Theme>('theme', 'dark'))
  const [sandbox, setSandboxState] = useState(() => loadJson('sandbox', true))
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [session, setSessionState] = useState<Session | null>(() => loadJson<Session | null>('session', null))
  const [listings, setListings] = useState<Listing[]>(() => sampleListings())
  const [relayNote, setRelayNote] = useState('Showing local sample listings. Live NIP-99 fetch runs in the background.')
  const [trade, setTrade] = useState<TradeState | null>(null)
  const [lud16Draft, setLud16Draft] = useState(() => session?.lud16 ?? 'you@bfire.local')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    saveJson('theme', theme)
  }, [theme])

  useEffect(() => {
    saveJson('sandbox', sandbox)
  }, [sandbox])

  useEffect(() => {
    if (session) saveJson('session', session)
    else localStorage.removeItem('bfire:session')
  }, [session])

  const refreshListings = useCallback(async () => {
    const remote = await fetchListings()
    const parsed = remote
      .map((event) => listingFromEvent(event, false))
      .filter((item): item is Listing => Boolean(item))
    const samples = sampleListings()
    const merged = [...parsed]
    for (const sample of samples) {
      if (!merged.some((item) => item.id === sample.id)) merged.push(sample)
    }
    setListings(merged)
    setRelayNote(
      parsed.length
        ? `Loaded ${parsed.length} live NIP-99 listing${parsed.length === 1 ? '' : 's'} plus local samples.`
        : 'No live BFire listings on the public relays right now. Sample listings stay available for the sandbox.',
    )
  }, [])

  useEffect(() => {
    void refreshListings()
  }, [refreshListings])

  const persistSession = (next: Session | null) => {
    setSessionState(next)
    if (next) setLud16Draft(next.lud16)
  }

  const value = useMemo<AppStateValue>(
    () => ({
      theme,
      setTheme: setThemeState,
      sandbox,
      setSandbox: setSandboxState,
      inspectorOpen,
      setInspectorOpen,
      session,
      setSession: persistSession,
      listings,
      relayNote,
      refreshListings,
      addLocalListing: (listing) => setListings((prev) => [listing, ...prev.filter((item) => item.id !== listing.id)]),
      trade,
      setTrade,
      lud16Draft,
      setLud16Draft,
      signInEphemeral: async () => {
        const next = await createEphemeralSession(lud16Draft || 'you@bfire.local')
        persistSession(next)
        return next
      },
      signInNip07: async () => persistSession(await connectNip07(lud16Draft || 'you@bfire.local', session?.arkSecretHex)),
      signInNip46: async (uri: string) => persistSession(await connectNip46(uri, lud16Draft || 'you@bfire.local')),
      signOut: () => persistSession(null),
    }),
    [theme, sandbox, inspectorOpen, session, listings, relayNote, refreshListings, trade, lud16Draft],
  )

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext)
  if (!value) throw new Error('AppState missing')
  return value
}

export async function publishListingEvent(listing: Listing): Promise<string> {
  const result = await publishEvent(listing.event)
  if (result.ok.length === 0) {
    return 'Saved locally. Public relays rejected or timed out, which is common for NIP-70 protected events without AUTH.'
  }
  return `Published to ${result.ok.length} relay${result.ok.length === 1 ? '' : 's'}.`
}

export { DEFAULT_FORFEIT }
