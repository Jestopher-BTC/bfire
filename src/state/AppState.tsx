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
  createLocalSession,
  createSignerConnectUri,
  restoreLocalSession,
  waitForNostrConnect,
} from '../nostr/auth'
import { activeRelays, migrateStoredRelays } from '../nostr/relayList'
import { fetchListings, onRelayReconnect } from '../nostr/relays'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import {
  nextListingRetryDelayMs,
  type ListingFeedStatus,
} from '../lib/listingFeed'
import { isTrackedTradeAction, type RelayActionStatus } from '../lib/relayAction'
import { listingFromEvent, listingPublishedStatus } from '../protocol/listing'
import {
  listingAcceptedOnNetwork,
  listingNetworkBlockMessage,
  tradeEnvelopeAcceptedOnNetwork,
} from '../protocol/networkIsolation'
import { sampleListingsForMode } from '../sandbox/samples'
import { listingPublisherRole, takerRoleForListing } from '../lib/btcOffers'
import { createActors, createLiveActors, type SandboxActors } from '../sandbox/engine'
import { listingTradePubkey } from '../protocol/tradeEnvelope'
import { resolveCounterpartyTradePubkey } from '../nostr/tradeSync'
import {
  agreedTradeTimeoutAt,
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  eventsForResync,
  missingFromResyncBody,
  healStoredTrade,
  peerTradeKey,
  pendingResend,
  resyncMissingFrom,
  stampPeerAck,
} from '../protocol/tradeRuntime'
import {
  TRADE_ACK_DEBOUNCE_MS,
  createTradeSyncPolicy,
  decideIncomingTradeSync,
  isTradeControlType,
  shouldSynthesizeFundFinalize,
} from '../protocol/tradeSyncPolicy'
import { listingFromTradeSync, type TradeSyncListingMeta } from '../protocol/tradeSync'
import { trimDisplayName, verifyTradeEvent } from '../protocol/tradeReducer'
import { randomId } from '../nostr/keys'
import { loadLocalListings, mergeListings, saveLocalListings } from '../lib/listingsStore'
import { pruneGhostTrades, sameListingTrade, shouldPersistLiveTrade } from '../lib/tradeVisibility'
import {
  canAutoSignListingStatus,
  desiredListingStatusForSeller,
  locallyStatusListing,
  sellerOwnsLiveTrade,
  setListingRestock as publishListingRestock,
  setListingStatus as publishListingStatus,
} from '../lib/markListingSold'
import { relistListing as publishListingRelist } from '../lib/relistListing'
import { loadJson, removeKey, saveJson, STORAGE_KEYS } from '../lib/storage'
import { migrateToV02 } from '../lib/migrate'
import { markOnboardingComplete, needsOnboarding } from '../lib/onboarding'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'
import { notificationPermission, showTradeNotification } from '../lib/notifications'
import { isViewingTradeInForeground, shouldSurfaceTradeUpdate } from '../lib/tradeAttention'
import {
  markTradeDeliveryResult,
  markTradeDeliverySending,
  publishedWrapsFor,
  rememberPublishedWraps,
  tradeDeliveryFor,
} from '../protocol/tradeOutbox'
import { nextUnackedRepublishAt } from '../protocol/unackedRepublish'
import { wrapRelayOkCount } from '../nostr/wrapRelayAcks'
import { currentRelayPool, ensureRelayConnections, resetRelayConnections } from '../nostr/relays'
import { shouldResetDisconnectedPool } from '../nostr/relayStatus'
import {
  EARLY_TRADE_EVENT_LIMIT,
  fetchTradeWraps,
  orderCatchUpWraps,
  publishLiveTrade,
  publishSettlementWrap,
  readSettlementWrap,
  readTradeWrap,
  rememberSeenTradeWrapId,
  SEEN_TRADE_WRAP_FLUSH_MS,
  SEEN_TRADE_WRAP_LIMIT,
  shouldRememberTradeWrap,
  subscribeTradeWraps,
  trimSeenTradeWrapIds,
  type TradeWrapReadResult,
} from '../nostr/tradeSync'
import { arkadeNetwork } from '../ark/config'
import {
  applyRemoteSettlementComplete,
  finishLiveSettlement,
  liveSettlementRequired,
} from '../protocol/liveSettlement'
import { assessSettlementWrap, offerTargetsSession } from '../protocol/settlementPolicy'
import { verifyLiveSettlement } from '../ark/verifyLive'
import { assertSafeLiveTerms } from '../ark/liveTerms'
import {
  isLiveListing,
  LIVE_LISTING_DEMO_OFFER_MESSAGE,
  LIVE_OFFER_ACCOUNT_MESSAGE,
  liveOfferAccountReady,
} from '../lib/liveOfferGate'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { isTradeFinished } from '../lib/tradeGuide'
import { withTradeWriteLock } from '../protocol/tradeWriteLock'
import type { Listing, ListingStatus, Role, Session, StoredTrade, Theme, TradeState, TradeToast } from '../types'
import type { TradeEnvelope } from '../protocol/tradeEnvelope'
import type { Event as NostrEvent } from 'nostr-tools'
import { ARKADE_DUST_SATS, DEFAULT_FORFEIT } from '../protocol/constants'
import { diagLog } from '../lib/diagLog'
import {
  disposeArkWallet,
  ensureArkWallet,
  getActiveArkWallet,
  type ArkWalletStatus,
  type ManagedArkWallet,
} from '../ark/wallet'
import { setVaultPersistListener } from '../ark/vaultPersist'
import { persistPendingSwapsToVault, rememberVaultPassphrase } from '../nostr/localAccount'
import { loadAutoWithdraw, shouldPauseAutoWithdraw } from '../lib/autoWithdraw'
import { loadPendingSwaps } from '../ark/recoveryStore'
import { createSwapAdapter } from '../ark/swap'
import { payoutSweepInFlight, runPayoutSweep, startPayoutSweep } from '../ark/payoutSweep'
import { lightningSolverLimitsFor } from '../ark/solverLimits'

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
  listingFeed: ListingFeedStatus
  refreshListings: () => Promise<void>
  addLocalListing: (listing: Listing) => void
  markListingSold: (listing: Listing, options?: { localOnly?: boolean }) => Promise<Listing>
  setListingStatus: (listing: Listing, status: ListingStatus, options?: { localOnly?: boolean }) => Promise<Listing>
  setListingRestock: (listing: Listing, restock: boolean, options?: { localOnly?: boolean }) => Promise<Listing>
  relistListing: (listing: Listing) => Promise<Listing>
  trade: TradeState | null
  setTrade: (trade: TradeState | null) => void
  trades: StoredTrade[]
  upsertTrade: (stored: StoredTrade) => void
  getStoredTrade: (tradeId: string) => StoredTrade | undefined
  startTrade: (listing: Listing, options?: { demo?: boolean; userRole?: Role }) => Promise<StoredTrade>
  unreadTradeCount: number
  unreadTradeIds: string[]
  markTradesRead: (tradeId?: string) => void
  refreshTradeSync: () => Promise<void>
  tradeSyncStatus: string
  tradeSyncing: boolean
  lastTradeSyncAt: number | null
  relayAction: RelayActionStatus | null
  outboxEpoch: number
  retryTradeDelivery: (tradeId: string) => Promise<void>
  republishUnackedTrade: (tradeId: string) => Promise<void>
  reconnectRelays: () => void
  tradeToast: TradeToast | null
  dismissTradeToast: () => void
  lud16Draft: string
  setLud16Draft: (value: string) => void
  saveLightningAddress: (value: string) => Promise<Session>
  customRelays: string[]
  setCustomRelays: (relays: string[]) => void
  signInEphemeral: () => Promise<Session>
  signInLocal: () => Promise<Session>
  signInWithNsec: (nsec: string) => Promise<Session>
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

const WRAP_RETRY_MS = 10_000
const WRAP_RETRY_MAX = 12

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
  const live = trades.filter((item) => shouldPersistLiveTrade(item))
  if (saveJson(STORAGE_KEYS.trades, live)) return
  const slim = live.map((item) => ({
    ...item,
    trade: {
      ...item.trade,
      listing: {
        ...item.trade.listing,
        image: item.trade.listing.image.startsWith('data:') ? '/listings/camera.svg' : item.trade.listing.image,
        images: (item.trade.listing.images ?? [item.trade.listing.image]).map((url) =>
          url.startsWith('data:') ? '/listings/camera.svg' : url,
        ),
      },
    },
  }))
  saveJson(STORAGE_KEYS.trades, slim)
}

/** Enough for a normal catch-up, and small enough that a stranger cannot fill memory. */
const MAX_EARLY_WRAPS = EARLY_TRADE_EVENT_LIMIT

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => loadJson<Theme>(STORAGE_KEYS.theme, 'light'))
  const [sandbox, setSandboxState] = useState(() => loadJson(STORAGE_KEYS.sandbox, false))
  const [advanced, setAdvancedState] = useState(() => loadJson(STORAGE_KEYS.advanced, false))
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [session, setSessionState] = useState<Session | null>(() => readStoredSession())
  const [localListings, setLocalListings] = useState<Listing[]>(() =>
    loadLocalListings().filter((item) => listingAcceptedOnNetwork(item)),
  )
  const [listings, setListings] = useState<Listing[]>(() =>
    mergeListings(
      [],
      loadLocalListings().filter((item) => listingAcceptedOnNetwork(item)),
      sampleListingsForMode(loadJson(STORAGE_KEYS.sandbox, false)),
    ),
  )
  const [trade, setTrade] = useState<TradeState | null>(null)
  const [trades, setTrades] = useState<StoredTrade[]>(() => {
    const loadedTradePubkey = readStoredSession()?.tradePubkey
    const loaded = loadJson<StoredTrade[]>(STORAGE_KEYS.trades, []).map((stored) =>
      stampPeerAck(healStoredTrade(stored), loadedTradePubkey),
    )
    const kept = pruneGhostTrades(loaded)
    if (kept.length !== loaded.length) persistTrades(kept)
    return kept
  })
  const [lud16Draft, setLud16DraftState] = useState(() => readStoredSession()?.lud16 || loadJson(STORAGE_KEYS.lud16, ''))
  const [customRelays, setCustomRelaysState] = useState<string[]>(() =>
    migrateStoredRelays(loadJson<string[]>(STORAGE_KEYS.relays, [])),
  )
  const signedOut = useRef(false)
  const hydrated = useRef(false)
  const [arkWallet, setArkWallet] = useState<ManagedArkWallet | null>(null)
  const arkWalletRef = useRef(arkWallet)
  const [arkStatus, setArkStatus] = useState<ArkWalletStatus | null>(null)
  const [arkError, setArkError] = useState('')
  const [arkOpening, setArkOpening] = useState(false)
  const [unreadTradeIds, setUnreadTradeIds] = useState<string[]>(() => loadJson<string[]>(STORAGE_KEYS.unreadTrades, []))
  const [tradeSyncStatus, setTradeSyncStatus] = useState('')
  const [tradeSyncing, setTradeSyncing] = useState(false)
  const [lastTradeSyncAt, setLastTradeSyncAt] = useState<number | null>(null)
  const [relayAction, setRelayAction] = useState<RelayActionStatus | null>(null)
  const [listingFeed, setListingFeed] = useState<ListingFeedStatus>({
    phase: 'loading',
    answered: 0,
    total: activeRelays([]).length,
  })
  const listingFetchGen = useRef(0)
  const listingRetryStep = useRef(0)
  const listingRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshListingsRef = useRef<() => Promise<void>>(async () => {})
  const [outboxEpoch, setOutboxEpoch] = useState(0)
  const [tradeToast, setTradeToast] = useState<TradeToast | null>(null)
  const tradesRef = useRef(trades)
  const upsertTradeRef = useRef<(stored: StoredTrade, options?: { publish?: boolean; created?: boolean }) => void>(
    () => undefined,
  )
  const listingsRef = useRef(listings)
  const sessionRef = useRef(session)
  const sandboxRef = useRef(sandbox)
  const customRelaysRef = useRef(customRelays)
  const seenWrapIds = useRef(new Set(trimSeenTradeWrapIds(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, []))))
  const seenWrapDirty = useRef(false)
  const seenWrapFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inFlightWrapIds = useRef(new Set<string>())
  const pendingListingWraps = useRef(new Map<string, NostrEvent>())
  /** Messages that arrived before their offer. Replayed as soon as the offer creates the trade. */
  const earlyWraps = useRef(new Map<string, { tradeId: string; seq: number; wrap: NostrEvent }>())
  const wrapReadCache = useRef(new Map<string, TradeWrapReadResult>())
  const listingStatusAttempts = useRef(new Set(loadJson<string[]>(STORAGE_KEYS.listingStatusTrades, [])))
  const listingStatusInFlight = useRef(new Set<string>())
  const localListingsRef = useRef(localListings)
  const tradeSyncPolicy = useRef(createTradeSyncPolicy())
  const ackTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const wrapRetries = useRef(new Map<string, number>())
  const ingestRef = useRef<(wrap: NostrEvent) => Promise<void>>(async () => undefined)
  const catchUpRef = useRef<() => Promise<void>>(async () => undefined)
  const ingestChain = useRef(Promise.resolve())
  const [relayEpoch, setRelayEpoch] = useState(0)
  const [displayName, setDisplayNameState] = useState(() => loadJson(STORAGE_KEYS.displayName, ''))
  const displayNameRef = useRef(displayName)
  displayNameRef.current = displayName
  const [setupToast, setSetupToast] = useState('')
  const [onboardingEpoch, setOnboardingEpoch] = useState(0)
  const [pendingSwapEpoch, setPendingSwapEpoch] = useState(0)

  useEffect(() => {
    hydrated.current = true
    const timers = ackTimers.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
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
    sessionRef.current = session
    arkWalletRef.current = arkWallet
  }, [session, arkWallet])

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
    localListingsRef.current = localListings
    saveLocalListings(localListings)
  }, [localListings])

  const setLud16Draft = useCallback((value: string) => {
    setLud16DraftState(value)
    saveJson(STORAGE_KEYS.lud16, value)
  }, [])

  const persistSession = useCallback((next: Session | null) => {
    const previous = sessionRef.current
    setSessionState(next)
    sessionRef.current = next
    if (next) {
      signedOut.current = false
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
    if (previous) diagLog('auth', 'signer-disconnect', { method: previous.method })
    rememberVaultPassphrase(undefined)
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

  useEffect(() => {
    setVaultPersistListener(async () => {
      setPendingSwapEpoch((value) => value + 1)
      const current = sessionRef.current
      if (!current) return
      await persistPendingSwapsToVault(current, activeRelays(customRelaysRef.current))
    })
    return () => setVaultPersistListener(null)
  }, [])

  const autoWithdrawBusy = useRef(false)
  useEffect(() => {
    if (sandbox || !loadAutoWithdraw() || !arkWallet || !session?.lud16 || !isLightningAddress(session.lud16)) return
    if (shouldPauseAutoWithdraw(trades, loadPendingSwaps())) return
    const balanceSats = arkStatus?.balanceSats ?? 0
    if (balanceSats < lightningSolverLimitsFor().minSats) return
    if (autoWithdrawBusy.current) return
    if (payoutSweepInFlight()) return
    autoWithdrawBusy.current = true
    void createSwapAdapter({ wallet: arkWallet.wallet, network: arkWallet.network, mode: 'live' })
      .then(async (adapter) => {
        try {
          if (shouldPauseAutoWithdraw(tradesRef.current, loadPendingSwaps())) return
          const record = await startPayoutSweep({
            destination: session.lud16,
            balanceSats,
            drain: true,
            limits: lightningSolverLimitsFor(),
            dustSats: ARKADE_DUST_SATS,
            adapter,
          })
          if (record.chunks.length) await runPayoutSweep({ adapter, record, limits: lightningSolverLimitsFor(), balanceSats })
          await refreshArkWallet()
        } finally {
          await adapter.dispose()
        }
      })
      .catch(() => {
        // Auto-withdraw stays pending until the next balance refresh; the payout panel shows chunk status.
      })
      .finally(() => {
        autoWithdrawBusy.current = false
      })
  }, [sandbox, arkWallet, arkStatus?.balanceSats, session?.lud16, refreshArkWallet, trades, pendingSwapEpoch])

  const signInEphemeral = useCallback(async () => {
    const next = await createEphemeralSession(lud16Draft)
    persistSession(next)
    return next
  }, [lud16Draft, persistSession])

  const signInLocal = useCallback(async () => {
    const next = await createLocalSession(lud16Draft)
    persistSession(next)
    return next
  }, [lud16Draft, persistSession])

  const signInWithNsec = useCallback(
    async (nsec: string) => {
      const next = await restoreLocalSession(nsec, lud16Draft)
      persistSession(next)
      return next
    },
    [lud16Draft, persistSession],
  )

  useEffect(() => {
    if (session) return
    const stored = readStoredSession()
    if (stored) persistSession(stored)
  }, [session, persistSession])

  const replayPendingListingWraps = useCallback(() => {
    if (pendingListingWraps.current.size === 0) return
    const pending = [...pendingListingWraps.current.values()]
    pendingListingWraps.current.clear()
    for (const wrap of pending) void ingestRef.current(wrap)
  }, [])

  useEffect(() => {
    listingsRef.current = listings
    replayPendingListingWraps()
  }, [listings, replayPendingListingWraps])

  const applyRemoteListings = useCallback((events: import('nostr-tools').Event[]) => {
    const parsed = events
      .map((event) => listingFromEvent(event, false))
      .filter((item): item is Listing => Boolean(item))
      .filter((item) => listingAcceptedOnNetwork(item))
    const local = loadLocalListings().filter((item) => listingAcceptedOnNetwork(item))
    setLocalListings(local)
    const merged = mergeListings(parsed, local, sampleListingsForMode(sandboxRef.current))
    listingsRef.current = merged
    setListings(merged)
    replayPendingListingWraps()
    return parsed
  }, [replayPendingListingWraps])

  const refreshListings = useCallback(async () => {
    const gen = listingFetchGen.current + 1
    listingFetchGen.current = gen
    if (listingRetryTimer.current) {
      clearTimeout(listingRetryTimer.current)
      listingRetryTimer.current = null
    }
    const targets = activeRelays(customRelays)
    setListingFeed({
      phase: listingRetryStep.current > 0 ? 'retrying' : 'loading',
      answered: 0,
      total: targets.length,
    })
    const partial: import('nostr-tools').Event[] = []
    const settled: { current: { timedOut: boolean; eventCount: number } | null } = { current: null }
    const remote = await fetchListings(undefined, targets, undefined, {
      onEvent: (event) => {
        if (listingFetchGen.current !== gen) return
        if (partial.some((item) => item.id === event.id)) return
        partial.push(event)
        applyRemoteListings(partial)
      },
      onAnswered: (answered, total) => {
        if (listingFetchGen.current !== gen) return
        setListingFeed((prev) => ({ ...prev, answered, total }))
      },
      onSettled: (info) => {
        settled.current = info
      },
    })
    if (listingFetchGen.current !== gen) return
    const timedOut = settled.current?.timedOut === true
    const unreachable = relayConnectionSnapshot(targets).every((relay) => !relay.connected)
    if ((timedOut || unreachable) && remote.length === 0) {
      setListingFeed({ phase: 'retrying', answered: targets.length, total: targets.length })
      const delay = nextListingRetryDelayMs(listingRetryStep.current)
      listingRetryStep.current += 1
      listingRetryTimer.current = setTimeout(() => {
        void refreshListingsRef.current()
      }, delay)
      return
    }
    listingRetryStep.current = 0
    applyRemoteListings(remote)
    setListingFeed({ phase: 'ready', answered: targets.length, total: targets.length })
  }, [applyRemoteListings, customRelays])

  refreshListingsRef.current = refreshListings

  useEffect(() => {
    void refreshListings()
    return () => {
      listingFetchGen.current += 1
      if (listingRetryTimer.current) {
        clearTimeout(listingRetryTimer.current)
        listingRetryTimer.current = null
      }
    }
  }, [refreshListings])

  const addLocalListing = useCallback((listing: Listing) => {
    setLocalListings((prev) => {
      const next = [listing, ...prev.filter((item) => item.id !== listing.id)]
      saveLocalListings(next)
      localListingsRef.current = next
      return next
    })
    setListings((prev) => {
      const next = [listing, ...prev.filter((item) => item.id !== listing.id)]
      listingsRef.current = next
      return next
    })
  }, [])

  const rememberListingUpdate = useCallback((listing: Listing) => {
    setLocalListings((prev) => {
      const next = [listing, ...prev.filter((item) => item.id !== listing.id)]
      saveLocalListings(next)
      localListingsRef.current = next
      return next
    })
    setListings((prev) => {
      const merged = mergeListings(
        prev.filter((item) => item.id !== listing.id && !item.sample),
        [listing, ...localListingsRef.current.filter((item) => item.id !== listing.id)],
        prev.filter((item) => item.sample),
      )
      listingsRef.current = merged
      return merged
    })
  }, [])

  const setListingStatus = useCallback(
    async (listing: Listing, status: ListingStatus, options?: { localOnly?: boolean }) => {
      const currentSession = sessionRef.current
      if (!currentSession) throw new Error('Sign in before updating this listing.')
      if (listing.pubkey !== currentSession.pubkey) {
        throw new Error('Only the seller can update this listing.')
      }
      if (options?.localOnly) {
        const next = locallyStatusListing(listing, status)
        rememberListingUpdate(next)
        return next
      }
      if (listing.status === status && listingPublishedStatus(listing, status)) {
        rememberListingUpdate(listing)
        return listing
      }
      const next = await publishListingStatus(listing, status, currentSession, customRelaysRef.current)
      rememberListingUpdate(next)
      return next
    },
    [rememberListingUpdate],
  )

  const markListingSold = useCallback(
    async (listing: Listing, options?: { localOnly?: boolean }) => {
      return setListingStatus(listing, 'sold', options)
    },
    [setListingStatus],
  )

  const setListingRestock = useCallback(
    async (listing: Listing, restock: boolean, options?: { localOnly?: boolean }) => {
      const currentSession = sessionRef.current
      if (!currentSession) throw new Error('Sign in before updating this listing.')
      if (listing.pubkey !== currentSession.pubkey) {
        throw new Error('Only the seller can update this listing.')
      }
      if (options?.localOnly) {
        const next = {
          ...listing,
          restock,
          status: restock && listing.status === 'pending' ? 'active' : listing.status,
        }
        rememberListingUpdate(next)
        return next
      }
      const next = await publishListingRestock(listing, restock, currentSession, customRelaysRef.current)
      rememberListingUpdate(next)
      return next
    },
    [rememberListingUpdate],
  )

  const relistListing = useCallback(
    async (listing: Listing) => {
      const currentSession = sessionRef.current
      if (!currentSession) throw new Error('Sign in before listing this item again.')
      if (listing.pubkey !== currentSession.pubkey) {
        throw new Error('Only the seller can list this item again.')
      }
      const next = await publishListingRelist(listing, currentSession, customRelaysRef.current, undefined, arkWalletRef.current?.wallet)
      rememberListingUpdate(next)
      return next
    },
    [rememberListingUpdate],
  )

  const flushSeenTradeWraps = useCallback(() => {
    if (seenWrapFlushTimer.current) {
      clearTimeout(seenWrapFlushTimer.current)
      seenWrapFlushTimer.current = null
    }
    if (!seenWrapDirty.current) return
    seenWrapDirty.current = false
    saveJson(
      STORAGE_KEYS.seenTradeWraps,
      trimSeenTradeWrapIds(seenWrapIds.current, SEEN_TRADE_WRAP_LIMIT),
    )
  }, [])

  const rememberWrapId = useCallback((id: string) => {
    const next = rememberSeenTradeWrapId(seenWrapIds.current, id, SEEN_TRADE_WRAP_LIMIT)
    seenWrapIds.current = new Set(next)
    seenWrapDirty.current = true
    if (seenWrapFlushTimer.current) clearTimeout(seenWrapFlushTimer.current)
    seenWrapFlushTimer.current = setTimeout(() => {
      seenWrapFlushTimer.current = null
      flushSeenTradeWraps()
    }, SEEN_TRADE_WRAP_FLUSH_MS)
  }, [flushSeenTradeWraps])

  useEffect(() => {
    const onPageHide = () => flushSeenTradeWraps()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      flushSeenTradeWraps()
    }
  }, [flushSeenTradeWraps])

  const rememberListingStatusAttempt = useCallback((key: string) => {
    listingStatusAttempts.current.add(key)
    saveJson(STORAGE_KEYS.listingStatusTrades, [...listingStatusAttempts.current].slice(-400))
  }, [])

  useEffect(() => {
    const currentSession = session
    if (!currentSession || sandbox) return
    const seen = new Set<string>()
    for (const stored of trades) {
      if (!sellerOwnsLiveTrade(stored, currentSession)) continue
      const listing =
        listings.find(
          (item) =>
            item.id === stored.trade.listing.id ||
            (item.d === stored.trade.listing.d && item.pubkey === stored.trade.listing.pubkey),
        ) ?? stored.trade.listing
      if (listing.sample || listing.pubkey !== currentSession.pubkey) continue
      if (seen.has(listing.id)) continue
      seen.add(listing.id)
      const desired = desiredListingStatusForSeller(trades, listing, currentSession)
      if (!desired) continue
      const attemptKey = `${listing.id}:${desired}:${stored.id}:${stored.trade.stage}`
      if (listingStatusAttempts.current.has(attemptKey) || listingStatusInFlight.current.has(attemptKey)) continue
      if (listing.status === desired && listingPublishedStatus(listing, desired)) {
        rememberListingStatusAttempt(attemptKey)
        continue
      }
      listingStatusInFlight.current.add(attemptKey)
      rememberListingStatusAttempt(attemptKey)
      if (canAutoSignListingStatus(currentSession)) {
        void setListingStatus(listing, desired)
          .catch((error) => {
            diagLog(
              'trade',
              'listing-status',
              {
                tradeId: stored.id,
                status: desired,
                error: error instanceof Error ? error.message : 'listing status publish failed',
              },
              'warn',
            )
          })
          .finally(() => {
            listingStatusInFlight.current.delete(attemptKey)
          })
      } else {
        void setListingStatus(listing, desired, { localOnly: true }).finally(() => {
          listingStatusInFlight.current.delete(attemptKey)
        })
      }
    }
  }, [listings, rememberListingStatusAttempt, sandbox, session, setListingStatus, trades])

  const publishTradeEvents = useCallback(
    async (
      stored: StoredTrade,
      events: { rumorId: string; envelope: TradeEnvelope }[],
      created = false,
      options?: { untilAcked?: boolean },
    ) => {
      const currentSession = sessionRef.current
      if (!currentSession || stored.demo || stored.trade.sandbox || sandboxRef.current) return
      if (!currentSession.tradeSecretHex || !currentSession.tradePubkey) return
      const policy = tradeSyncPolicy.current
      try {
        for (const event of events) {
          if (event.envelope.type === 'trade.ack' || event.envelope.type === 'trade.resync') continue
          const delivery = tradeDeliveryFor(event.rumorId)
          const delivered = !delivery || delivery.status === 'delivered'
          const claimed = options?.untilAcked
            ? policy.beginRepublish(event.rumorId)
            : policy.beginSend(event.rumorId, delivered)
          if (!claimed) continue
          markTradeDeliverySending({
            rumorId: event.rumorId,
            tradeId: stored.id,
            type: event.envelope.type,
            seq: event.envelope.seq,
          })
          setOutboxEpoch((value) => value + 1)
          const relayTotal = activeRelays(customRelaysRef.current).length
          const trackAction = isTrackedTradeAction(event.envelope.type)
          const confirmed = new Set<string>()
          if (trackAction) {
            setRelayAction({
              tradeId: stored.id,
              type: event.envelope.type,
              rumorId: event.rumorId,
              ok: 0,
              total: relayTotal,
              phase: 'sending',
            })
          }
          try {
            const storedWraps = publishedWrapsFor(event.rumorId)
            const result = await publishLiveTrade(stored, currentSession, customRelaysRef.current, {
              created,
              envelope: event.envelope,
              wraps: storedWraps.length ? storedWraps : undefined,
              observer: trackAction
                ? {
                    onRelay: (relay, ok) => {
                      if (!ok) return
                      confirmed.add(relay.replace(/\/+$/, ''))
                      setRelayAction({
                        tradeId: stored.id,
                        type: event.envelope.type,
                        rumorId: event.rumorId,
                        ok: confirmed.size,
                        total: relayTotal,
                        phase: 'sending',
                      })
                    },
                  }
                : undefined,
            })
            if (!storedWraps.length && result.wraps.length) rememberPublishedWraps(event.rumorId, result.wraps)
            const sessionOk = result.wraps.reduce((count, wrap) => Math.max(count, wrapRelayOkCount(wrap.id)), 0)
            const okCount = Math.max(new Set(result.results.flatMap((item) => item.ok)).size, sessionOk)
            const relayCount = Math.max(
              result.results[0] ? result.results[0].ok.length + result.results[0].failed.length : 0,
              okCount,
              activeRelays(customRelaysRef.current).length,
            )
            markTradeDeliveryResult(event.rumorId, { okCount, relayCount })
            setOutboxEpoch((value) => value + 1)
            if (trackAction) {
              setRelayAction({
                tradeId: stored.id,
                type: event.envelope.type,
                rumorId: event.rumorId,
                ok: okCount,
                total: relayCount || relayTotal,
                phase: okCount > 0 ? 'sent' : 'failed',
              })
            }
            if (okCount > 0) policy.markPublished(event.rumorId)
            if (result.message) setTradeSyncStatus(result.message)
          } catch (error) {
            markTradeDeliveryResult(event.rumorId, { okCount: 0, relayCount: 0 })
            setOutboxEpoch((value) => value + 1)
            if (trackAction) {
              setRelayAction({
                tradeId: stored.id,
                type: event.envelope.type,
                rumorId: event.rumorId,
                ok: 0,
                total: relayTotal,
                phase: 'failed',
              })
            }
            throw error
          } finally {
            policy.endSend(event.rumorId)
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not send this trade update.'
        setTradeSyncStatus(message)
        diagLog('trade', 'publish', { tradeId: stored.id, error: message }, 'error')
      }
    },
    [],
  )

  const publishStoredTrade = useCallback(
    async (stored: StoredTrade, created = false) => {
      const currentSession = sessionRef.current
      if (!currentSession?.tradePubkey) return
      const pending = pendingResend(stored, currentSession.tradePubkey)
      await publishTradeEvents(stored, pending, created)
    },
    [publishTradeEvents],
  )

  const upsertTrade = useCallback(
    (stored: StoredTrade, options?: { publish?: boolean; created?: boolean }) => {
      const now = Math.floor(Date.now() / 1000)
      const prior = tradesRef.current.find((item) => item.id === stored.id)
      const stamped: StoredTrade = stampPeerAck(
        {
          ...stored,
          updatedAt: options?.publish === false ? (stored.updatedAt ?? now) : now,
          userRole: roleForStoredTrade(stored, sessionRef.current),
        },
        sessionRef.current?.tradePubkey,
      )
      const newLocalMessage = (stamped.lastSentSeq ?? 0) > (prior?.lastSentSeq ?? 0)
      const next = [stamped, ...tradesRef.current.filter((item) => item.id !== stamped.id)]
      persistTrades(next)
      tradesRef.current = next
      setTrades(next)
      setTrade(stamped.trade)
      if (isTradeFinished(stamped.trade)) {
        setTradeToast((current) => (current?.tradeId === stamped.id ? null : current))
      }
      if (options?.publish !== false) {
        void publishStoredTrade(stamped, options?.created).then(() => {
          const currentSession = sessionRef.current
          const latest = tradesRef.current.find((item) => item.id === stamped.id) ?? stamped
          if (!currentSession?.tradePubkey || !newLocalMessage) return
          if (!pendingResend(latest, currentSession.tradePubkey).length) return
          // A new local message restarts the unacked backoff. Republish paths pass publish: false.
          upsertTradeRef.current(
            {
              ...latest,
              unackedBackoffStep: 0,
              unackedBackoffAt: Date.now(),
            },
            { publish: false },
          )
        })
      }
    },
    [publishStoredTrade],
  )
  useEffect(() => {
    upsertTradeRef.current = upsertTrade
  }, [upsertTrade])

  const getStoredTrade = useCallback((tradeId: string) => tradesRef.current.find((item) => item.id === tradeId), [])

  const markTradesRead = useCallback((tradeId?: string) => {
    setUnreadTradeIds((prev) => (tradeId ? prev.filter((id) => id !== tradeId) : []))
  }, [])

  const dismissTradeToast = useCallback(() => setTradeToast(null), [])

  const notifyIncomingTrade = useCallback(
    (
      stored: StoredTrade,
      created: boolean,
      options?: { eventType?: string; applied?: boolean; previous?: StoredTrade | null },
    ) => {
      if (!created && isTradeFinished(stored.trade)) {
        setTradeToast((current) => (current?.tradeId === stored.id ? null : current))
        return
      }
      if (isViewingTradeInForeground(stored.id)) {
        setUnreadTradeIds((prev) => prev.filter((id) => id !== stored.id))
        setTradeToast((current) => (current?.tradeId === stored.id ? null : current))
        return
      }
      if (
        options?.eventType === 'trade.split_propose' &&
        options.applied === false &&
        !stored.trade.splitRequest
      ) {
        return
      }
      if (
        !shouldSurfaceTradeUpdate({
          tradeId: stored.id,
          created,
          eventType: options?.eventType,
          applied: options?.applied,
          previous: options?.previous,
          next: stored,
        })
      ) {
        return
      }
      setUnreadTradeIds((prev) => (prev.includes(stored.id) ? prev : [stored.id, ...prev]))
      const title = created ? 'New trade' : 'Trade update'
      const proposal =
        options?.eventType === 'trade.split_propose' || options?.eventType === 'trade.cancel_request'
      const declined = options?.eventType === 'trade.split_decline'
      const body = created
        ? `${stored.trade.listing.title} — a buyer started this trade.`
        : proposal
          ? `${stored.trade.listing.title} — the other person sent a request that needs your answer.`
          : declined
            ? `${stored.trade.listing.title} — the other app did not accept your request.`
            : `${stored.trade.listing.title} — the other person updated this trade.`
      setTradeToast({ tradeId: stored.id, title, body })
      if (notificationPermission() === 'granted') {
        void showTradeNotification(title, body, `trade:${stored.id}`, `${window.location.origin}/trades/${stored.id}`)
      }
    },
    [],
  )

  const flushTradeAck = useCallback(async (tradeId: string) => {
    const currentSession = sessionRef.current
    if (!currentSession?.tradePubkey || sandboxRef.current) return
    const ack = await withTradeWriteLock(tradeId, () => {
      const stored = tradesRef.current.find((item) => item.id === tradeId)
      if (!stored || stored.demo || stored.trade.sandbox) return null
      const peerSeq = tradeSyncPolicy.current.takeAckSeq(tradeId)
      if (peerSeq == null) return null
      const localRole = roleForStoredTrade(stored, currentSession)
      const next = applyLocalAction(stored, currentSession, localRole, 'trade.ack')
      upsertTrade(next.stored, { publish: false })
      return next
    })
    if (!ack) return
    try {
      await publishLiveTrade(ack.stored, currentSession, customRelaysRef.current, { envelope: ack.event.envelope })
      tradeSyncPolicy.current.markPublished(ack.event.rumorId)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not send this trade update.'
      setTradeSyncStatus(message)
      diagLog('trade', 'publish', { tradeId, error: message }, 'error')
    }
  }, [upsertTrade])

  /** The operator can lag behind a settlement message. Retry a few times instead of waiting for a relay reconnect. */
  const retryWrapLater = useCallback((wrap: NostrEvent) => {
    const attempt = (wrapRetries.current.get(wrap.id) ?? 0) + 1
    if (attempt > WRAP_RETRY_MAX) return
    wrapRetries.current.set(wrap.id, attempt)
    const timer = setTimeout(() => {
      ackTimers.current.delete(wrap.id)
      void ingestRef.current(wrap)
    }, WRAP_RETRY_MS)
    ackTimers.current.set(wrap.id, timer)
  }, [])

  const ingestTradeWrapNow = useCallback(
    async (wrap: NostrEvent) => {
      const currentSession = sessionRef.current
      if (!currentSession || sandboxRef.current) return
      if (!currentSession.tradePubkey || !currentSession.tradeSecretHex) return
      if (seenWrapIds.current.has(wrap.id) || inFlightWrapIds.current.has(wrap.id)) return
      inFlightWrapIds.current.add(wrap.id)
      try {
        const settlementRead = await readSettlementWrap(currentSession, wrap)
        if (settlementRead) {
          const { payload } = settlementRead
          const existing = tradesRef.current.find((item) => item.id === payload.tradeId)
          // Relays can deliver a settlement before the funding events. Leave it unseen so a later refresh retries it.
          if (!existing || !liveSettlementRequired(existing)) return
          if (existing.trade.settleArkTxid) {
            rememberWrapId(wrap.id)
            return
          }
          const localRole = roleForStoredTrade(existing, currentSession)
          const decision = assessSettlementWrap({
            stored: existing,
            localRole,
            selfTradePubkey: currentSession.tradePubkey,
            authorTradePubkey: settlementRead.rumorPubkey,
            payload,
          })
          const latest = () => tradesRef.current.find((item) => item.id === existing.id) ?? existing
          if (decision.kind === 'reject') {
            rememberWrapId(wrap.id)
            setTradeSyncStatus(`Blocked a settlement request. ${decision.reason}.`)
            if (/receipt|amendment|extra shipping|does not settle/i.test(decision.reason)) {
              upsertTrade(
                {
                  ...existing,
                  trade: {
                    ...existing.trade,
                    peerNeedsUpdate:
                      "The other person's app needs updating before this payout can settle. Funds stay locked.",
                  },
                },
                { publish: false },
              )
            }
            diagLog('arkade', 'settlement-rejected', { tradeId: existing.id, reason: decision.reason }, 'warn')
            return
          }
          if (decision.kind === 'echo') {
            rememberWrapId(wrap.id)
            upsertTrade(
              { ...existing, settlement: { action: payload.action, status: 'proposed', proposal: payload } },
              { publish: false },
            )
            return
          }
          if (decision.kind === 'complete') {
            const check = await verifyLiveSettlement({ stored: existing, complete: payload, network: arkadeNetwork() })
            if (check.status === 'pending') retryWrapLater(wrap)
            else rememberWrapId(wrap.id)
            if (check.status === 'verified') {
              upsertTrade(applyRemoteSettlementComplete(latest(), payload), { publish: false })
              void refreshArkWallet()
              return
            }
            setTradeSyncStatus(`Settlement not confirmed. ${check.reason}.`)
            diagLog('arkade', 'settlement-unconfirmed', { tradeId: existing.id, reason: check.reason }, 'warn')
            return
          }
          try {
            const finished = await finishLiveSettlement({
              stored: existing,
              session: currentSession,
              role: localRole,
              proposal: payload,
              network: arkadeNetwork(),
            })
            rememberWrapId(wrap.id)
            // Chat and delivery events can land while the operator responds. Settle on top of the newest copy.
            const settled = applyRemoteSettlementComplete(latest(), finished.complete)
            upsertTrade({ ...settled, settlement: finished.stored.settlement }, { publish: false })
            void refreshArkWallet()
            await publishSettlementWrap(currentSession, settled, finished.complete, customRelaysRef.current)
          } catch (error) {
            // The wrap stays unseen, so an agreed settlement is retried instead of lost.
            retryWrapLater(wrap)
            const message = error instanceof Error ? error.message : 'Settlement broadcast failed. Escrow stays locked.'
            setTradeSyncStatus(message)
            diagLog('arkade', 'settlement', { tradeId: existing.id, error: message }, 'error')
          }
          return
        }
        const cachedRead = wrapReadCache.current.get(wrap.id)
        wrapReadCache.current.delete(wrap.id)
        const read = cachedRead ?? (await readTradeWrap(currentSession, wrap))
        if ('skipped' in read) {
          if (shouldRememberTradeWrap(read)) rememberWrapId(wrap.id)
          if (read.nip44 || read.retryable) setTradeSyncStatus(read.reason)
          return
        }
        const verified = verifyTradeEvent({
          rumorId: read.rumorId,
          authorTradePubkey: read.rumorPubkey,
          createdAt: read.createdAt,
          payload: read.payload,
        })
        if (!verified) {
          rememberWrapId(wrap.id)
          diagLog('trade', 'merge-rejected', { tradeId: read.payload.tradeId, reason: 'invalid envelope' })
          return
        }
        const locked = await withTradeWriteLock(read.payload.tradeId, () => {
        const existing = tradesRef.current.find((item) => item.id === read.payload.tradeId)
        const listingFromBody = read.payload.body.listing
        const listingD =
          listingFromBody && typeof listingFromBody === 'object' && 'd' in listingFromBody
            ? String((listingFromBody as { d?: string }).d ?? '')
            : existing?.trade.listing.d ?? ''
        const listingNaddr =
          typeof read.payload.body.listingNaddr === 'string' ? read.payload.body.listingNaddr : existing?.trade.listing.naddr ?? ''
        const sellerPubkey =
          typeof read.payload.body.sellerPubkey === 'string'
            ? read.payload.body.sellerPubkey
            : existing?.actors.sellerPubkey ?? ''
        const cachedListing =
          listingsRef.current.find(
            (item) =>
              (listingD && item.d === listingD && (!sellerPubkey || item.pubkey === sellerPubkey)) ||
              (listingNaddr && item.naddr === listingNaddr),
          ) ??
          existing?.trade.listing ??
          (listingFromBody && typeof listingFromBody === 'object'
            ? listingFromTradeSync(listingFromBody as TradeSyncListingMeta)
            : undefined)
        if (!existing && read.payload.type !== 'trade.offer') {
          // Relays deliver in any order, so a chat or a control event can arrive before the offer.
          // Leave it unseen and hold it, so it applies once the offer creates the trade.
          if (!earlyWraps.current.has(wrap.id) && earlyWraps.current.size >= MAX_EARLY_WRAPS) {
            const oldest = earlyWraps.current.keys().next().value
            if (oldest) earlyWraps.current.delete(oldest)
          }
          earlyWraps.current.set(wrap.id, { tradeId: read.payload.tradeId, seq: read.payload.seq, wrap })
          diagLog('trade', 'merge-rejected', { tradeId: read.payload.tradeId, reason: 'unknown trade' })
          return null
        }
        if (!cachedListing && !existing) {
          // Listing fetch can lag the gift wrap. Keep the wrap retryable instead of dropping the offer.
          pendingListingWraps.current.set(wrap.id, wrap)
          diagLog('trade', 'merge-rejected', { tradeId: read.payload.tradeId, reason: 'missing listing' })
          return null
        }
        if (!existing && cachedListing && !tradeEnvelopeAcceptedOnNetwork(read.payload, cachedListing)) {
          rememberWrapId(wrap.id)
          diagLog('trade', 'merge-rejected', { tradeId: read.payload.tradeId, reason: 'listing is on a different network' })
          return null
        }
        if (!existing && !offerTargetsSession(read.payload.body, cachedListing, currentSession)) {
          rememberWrapId(wrap.id)
          diagLog('trade', 'merge-rejected', { tradeId: read.payload.tradeId, reason: 'offer is not for this seller' })
          return null
        }
        pendingListingWraps.current.delete(wrap.id)
        const base =
          existing ??
          createOfferTrade({
            listing: cachedListing!,
            tradeId: read.payload.tradeId,
            session: currentSession,
            demo: false,
            userRole: 'seller',
            actors: createLiveActors(cachedListing!, currentSession, 'seller'),
            buyerLud16: typeof read.payload.body.buyerLud16 === 'string' ? read.payload.body.buyerLud16 : '',
            sellerLud16: currentSession.lud16 || '',
            buyerDisplayName: trimDisplayName(read.payload.body.buyerDisplayName),
            sellerDisplayName: trimDisplayName(displayNameRef.current),
          })
        const applied = applyVerifiedEvent(base, verified, currentSession)
        if (!applied.buffered) rememberWrapId(wrap.id)
        if (!applied.applied && applied.duplicate) {
          diagLog('trade', 'merge-duplicate', { tradeId: read.payload.tradeId })
          return null
        }
        let next = applied.stored
        if (!existing && !listingsRef.current.includes(cachedListing!)) next = { ...next, termsFromPeer: true }
        const localRole = roleForStoredTrade(next, currentSession)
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
            buyerTradePubkey: next.actors.buyerTradePubkey || (localRole === 'buyer' ? currentSession.tradePubkey : ''),
            sellerTradePubkey: next.actors.sellerTradePubkey || (localRole === 'seller' ? currentSession.tradePubkey : ''),
            buyerTradeSecret: localRole === 'buyer' ? currentSession.tradeSecretHex : next.actors.buyerTradeSecret,
            sellerTradeSecret: localRole === 'seller' ? currentSession.tradeSecretHex : next.actors.sellerTradeSecret,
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
        const incoming = verified.authorTradePubkey !== currentSession.tradePubkey
        let finalizeEvent: { rumorId: string; envelope: TradeEnvelope } | null = null
        let declineEvent: { rumorId: string; envelope: TradeEnvelope } | null = null
        if (
          incoming &&
          verified.envelope.type === 'trade.split_propose' &&
          applied.ignored &&
          next.trade.ignoredProposal
        ) {
          const declined = applyLocalAction(next, currentSession, localRole, 'trade.split_decline', {
            reason: next.trade.ignoredProposal.reason,
            notAccepted: true,
          })
          if (declined.applied) {
            next = declined.stored
            declineEvent = declined.event
          }
        }
        if (shouldSynthesizeFundFinalize(next)) {
          const timeoutAt = agreedTradeTimeoutAt(next)
          if (timeoutAt) {
            const finalized = applyLocalAction(next, currentSession, localRole, 'trade.fund_finalize', { timeoutAt })
            next = finalized.stored
            finalizeEvent = finalized.event
          }
        }
        upsertTrade(next, { publish: false })
        if (incoming) {
          notifyIncomingTrade(next, !existing, {
            eventType: verified.envelope.type,
            applied: applied.applied,
            previous: existing ?? null,
          })
        }
        return { next, existing, applied, localRole, incoming, finalizeEvent, declineEvent }
        })
        if (!locked) return
        if (!locked.existing) {
          const replay = [...earlyWraps.current.entries()]
            .filter(([, early]) => early.tradeId === locked.next.id)
            .sort((left, right) => left[1].seq - right[1].seq || left[1].wrap.created_at - right[1].wrap.created_at || left[0].localeCompare(right[0]))
          for (const [wrapId, early] of replay) {
            earlyWraps.current.delete(wrapId)
            void ingestRef.current(early.wrap)
          }
        }
        let next = locked.next
        const applied = locked.applied
        const localRole = locked.localRole
        const finalizeEvent = locked.finalizeEvent
        const declineEvent = locked.declineEvent

        if (!next.demo && currentSession.tradePubkey) {
          if (finalizeEvent) {
            await publishTradeEvents(next, [finalizeEvent])
          }
          if (declineEvent) {
            await publishTradeEvents(next, [declineEvent])
          }
          const decision = decideIncomingTradeSync({
            stored: next,
            selfTradePubkey: currentSession.tradePubkey,
            envelope: verified.envelope,
            authorTradePubkey: verified.authorTradePubkey,
            applied: applied.applied,
            duplicate: applied.duplicate,
            needsResync: applied.needsResync,
            policy: tradeSyncPolicy.current,
          })
          if (decision.resync && tradeSyncPolicy.current.shouldEmitResync(next.id)) {
            diagLog('trade', 'needs-resync', { tradeId: next.id }, 'warn')
            // Claim the cooldown before awaiting the write lock, so a concurrent refresh cannot emit a second resync.
            tradeSyncPolicy.current.markResync(next.id)
            const resync = await withTradeWriteLock(next.id, () => {
              const latest = tradesRef.current.find((item) => item.id === next.id) ?? next
              const peer = peerTradeKey(latest, localRole)
              const emitted = applyLocalAction(latest, currentSession, localRole, 'trade.resync', {
                missingFrom: resyncMissingFrom(latest, peer),
              })
              upsertTrade(emitted.stored, { publish: false })
              return emitted
            })
            next = resync.stored
            await publishLiveTrade(next, currentSession, customRelaysRef.current, { envelope: resync.event.envelope })
            tradeSyncPolicy.current.markPublished(resync.event.rumorId)
          }
          if (decision.respondToResync) {
            tradeSyncPolicy.current.markResyncResponse(next.id)
            const missingFrom = missingFromResyncBody(verified.envelope.body)
            const missing = eventsForResync(next, currentSession.tradePubkey, missingFrom)
            for (const event of missing) {
              const policy = tradeSyncPolicy.current
              if (isTradeControlType(event.envelope.type)) continue
              if (!policy.beginReplay(event.rumorId)) continue
              try {
                await publishLiveTrade(next, currentSession, customRelaysRef.current, { envelope: event.envelope })
                policy.markPublished(event.rumorId)
              } finally {
                policy.endSend(event.rumorId)
              }
            }
          }
          if (decision.resync || decision.respondToResync || verified.envelope.type === 'trade.resync') {
            void catchUpRef.current()
          } else if (decision.ack) {
            tradeSyncPolicy.current.noteAckNeeded(next.id, verified.envelope.seq)
            if (!ackTimers.current.has(next.id)) {
              const tradeId = next.id
              const timer = setTimeout(() => {
                ackTimers.current.delete(tradeId)
                void flushTradeAck(tradeId)
              }, TRADE_ACK_DEBOUNCE_MS)
              ackTimers.current.set(tradeId, timer)
            }
          }
        }
      } finally {
        inFlightWrapIds.current.delete(wrap.id)
      }
    },
    [flushTradeAck, notifyIncomingTrade, publishTradeEvents, refreshArkWallet, rememberWrapId, retryWrapLater, upsertTrade],
  )

  const ingestTradeWrap = useCallback((wrap: NostrEvent) => {
    const run = ingestChain.current.then(() => ingestTradeWrapNow(wrap))
    ingestChain.current = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }, [ingestTradeWrapNow])

  useEffect(() => {
    ingestRef.current = ingestTradeWrap
  }, [ingestTradeWrap])

  const catchUpInFlight = useRef(false)
  const catchUpTradeWraps = useCallback(async () => {
    const currentSession = sessionRef.current
    if (!currentSession || sandboxRef.current) return
    if (!currentSession.tradePubkey || !currentSession.tradeSecretHex) return
    if (catchUpInFlight.current) return
    catchUpInFlight.current = true
    try {
      const wraps = await fetchTradeWraps(currentSession, customRelaysRef.current, undefined, undefined, {
        deep: tradesRef.current.length === 0,
      })
      const reads = new Map<string, TradeWrapReadResult>()
      const ordered = await orderCatchUpWraps(currentSession, wraps, reads)
      for (const [id, read] of reads) wrapReadCache.current.set(id, read)
      for (const wrap of ordered) {
        await ingestTradeWrap(wrap)
      }
      flushSeenTradeWraps()
    } finally {
      catchUpInFlight.current = false
    }
  }, [flushSeenTradeWraps, ingestTradeWrap])

  useEffect(() => {
    catchUpRef.current = catchUpTradeWraps
  }, [catchUpTradeWraps])

  // Trade wrap sync uses the local Trade Key only. Never query, subscribe to,
  // or decrypt kind:1059 gift wraps with the user's NIP-46 / session.pubkey.
  const refreshTradeSync = useCallback(async () => {
    const currentSession = sessionRef.current
    if (!currentSession || sandboxRef.current) return
    if (!currentSession.tradePubkey || !currentSession.tradeSecretHex) return
    setTradeSyncStatus('Checking relays for trade updates…')
    setTradeSyncing(true)
    try {
      await catchUpTradeWraps()
      if (currentSession.tradePubkey) {
        for (const stored of tradesRef.current) {
          if (stored.demo || stored.trade.sandbox) continue
          const pending = pendingResend(stored, currentSession.tradePubkey)
          await publishTradeEvents(stored, pending, false, { untilAcked: true })
          if (pending.length) {
            const latest = tradesRef.current.find((item) => item.id === stored.id) ?? stored
            upsertTrade(
              {
                ...stampPeerAck(latest, currentSession.tradePubkey),
                republishAttempts: (latest.republishAttempts ?? 0) + 1,
                lastRepublishAt: Date.now(),
              },
              { publish: false },
            )
          }
          if (isTradeFinished(stored.trade)) continue
          if (!tradeSyncPolicy.current.shouldEmitResync(stored.id)) continue
          // Claim before awaiting the write lock so a concurrent ingest cannot emit a second resync.
          tradeSyncPolicy.current.markResync(stored.id)
          const localRole = roleForStoredTrade(stored, currentSession)
          const peer = peerTradeKey(stored, localRole)
          if (!peer) continue
          const resync = await withTradeWriteLock(stored.id, () => {
            const latest = tradesRef.current.find((item) => item.id === stored.id) ?? stored
            const latestPeer = peerTradeKey(latest, localRole) || peer
            const emitted = applyLocalAction(latest, currentSession, localRole, 'trade.resync', {
              missingFrom: resyncMissingFrom(latest, latestPeer),
            })
            upsertTrade(emitted.stored, { publish: false })
            return emitted
          })
          await publishLiveTrade(resync.stored, currentSession, customRelaysRef.current, {
            envelope: resync.event.envelope,
          })
          tradeSyncPolicy.current.markPublished(resync.event.rumorId)
        }
        await catchUpTradeWraps()
      }
      setTradeSyncStatus((prev) => (prev === 'Checking relays for trade updates…' ? '' : prev))
      setLastTradeSyncAt(Date.now())
    } catch (error) {
      setTradeSyncStatus(error instanceof Error ? error.message : 'Could not refresh trades from relays.')
      setLastTradeSyncAt(Date.now())
    } finally {
      setTradeSyncing(false)
    }
  }, [catchUpTradeWraps, publishTradeEvents, upsertTrade])

  useEffect(() => {
    if (sandbox) return
    ensureRelayConnections(customRelays)
  }, [sandbox, customRelays])

  useEffect(() => {
    if (sandbox || !session?.tradePubkey || !session.tradeSecretHex) return
    return onRelayReconnect(() => {
      setRelayEpoch((value) => value + 1)
      void refreshTradeSync()
    })
  }, [sandbox, session?.tradePubkey, session?.tradeSecretHex, refreshTradeSync])

  useEffect(() => {
    if (sandbox || !session?.tradePubkey || !session.tradeSecretHex) return
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      const status = currentRelayPool().listConnectionStatus()
      if (shouldResetDisconnectedPool(status, activeRelays(customRelaysRef.current))) {
        resetRelayConnections()
      }
      setOutboxEpoch((value) => value + 1)
    }, 12_000)
    return () => window.clearInterval(timer)
  }, [sandbox, session?.tradePubkey, session?.tradeSecretHex])

  useEffect(() => {
    if (sandbox || !session?.tradePubkey || !session.tradeSecretHex) return
    const currentSession = sessionRef.current
    if (!currentSession?.tradePubkey) return
    let dueAt: number | null = null
    for (const stored of trades) {
      if (stored.demo || stored.trade.sandbox || isTradeFinished(stored.trade)) continue
      if (!pendingResend(stored, currentSession.tradePubkey).length) continue
      if (stored.unackedBackoffAt == null) {
        upsertTrade(
          { ...stored, unackedBackoffAt: Date.now(), unackedBackoffStep: stored.unackedBackoffStep ?? 0 },
          { publish: false },
        )
        return
      }
      const due = nextUnackedRepublishAt(stored.unackedBackoffAt, stored.unackedBackoffStep ?? 0)
      dueAt = dueAt == null ? due : Math.min(dueAt, due)
    }
    if (dueAt == null) return
    const timer = window.setTimeout(() => {
      const liveSession = sessionRef.current
      if (!liveSession?.tradePubkey) return
      const now = Date.now()
      for (const stored of tradesRef.current) {
        if (stored.demo || stored.trade.sandbox || isTradeFinished(stored.trade)) continue
        const pending = pendingResend(stored, liveSession.tradePubkey)
        if (!pending.length) continue
        const anchor = stored.unackedBackoffAt ?? now
        if (nextUnackedRepublishAt(anchor, stored.unackedBackoffStep ?? 0) > now) continue
        void publishTradeEvents(stored, pending, false, { untilAcked: true }).then(() => {
          const latest = tradesRef.current.find((item) => item.id === stored.id) ?? stored
          if (!pendingResend(latest, liveSession.tradePubkey!).length) return
          upsertTrade(
            {
              ...stampPeerAck(latest, liveSession.tradePubkey),
              republishAttempts: (latest.republishAttempts ?? 0) + 1,
              lastRepublishAt: Date.now(),
              unackedBackoffStep: (latest.unackedBackoffStep ?? 0) + 1,
              unackedBackoffAt: Date.now(),
            },
            { publish: false },
          )
        })
      }
    }, Math.max(0, dueAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [sandbox, session?.tradePubkey, session?.tradeSecretHex, trades, publishTradeEvents, upsertTrade])

  useEffect(() => {
    if (sandbox || !session?.tradePubkey || !session.tradeSecretHex) return
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') return
      void refreshTradeSync()
    }
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('pageshow', onResume)
    return () => {
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('pageshow', onResume)
    }
  }, [sandbox, session?.tradePubkey, session?.tradeSecretHex, refreshTradeSync])

  useEffect(() => {
    if (sandbox || !session?.tradePubkey || !session.tradeSecretHex) return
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
      const userRole = options?.userRole ?? takerRoleForListing(listing)
      if (isLiveListing(listing) && (sandbox || demo)) {
        throw new Error(LIVE_LISTING_DEMO_OFFER_MESSAGE)
      }
      if (!demo && !liveOfferAccountReady(session)) {
        throw new Error(LIVE_OFFER_ACCOUNT_MESSAGE)
      }
      if (!demo && !listing.pubkey) throw new Error('This listing is missing the seller Nostr key.')
      if (!demo) assertSafeLiveTerms(listing)
      if (!demo && !listingAcceptedOnNetwork(listing)) {
        throw new Error(listingNetworkBlockMessage(listing) ?? 'This listing is on a different network')
      }
      const actors: SandboxActors = demo || !session ? createActors(listing) : createLiveActors(listing, session, userRole)
      if (demo) {
        actors.buyerTradePubkey = actors.buyerTradePubkey || actors.buyerPubkey
        actors.sellerTradePubkey = actors.sellerTradePubkey || listingTradePubkey(listing) || actors.sellerPubkey
        actors.buyerTradeSecret = actors.buyerTradeSecret || actors.buyerSecret
        actors.sellerTradeSecret = actors.sellerTradeSecret || actors.sellerSecret
      } else if (session && listingPublisherRole(listing) === 'seller' && userRole === 'buyer') {
        const sellerTrade = await resolveCounterpartyTradePubkey({
          listing,
          counterpartyMainPubkey: listing.pubkey,
          knownTradePubkey: listingTradePubkey(listing) ?? undefined,
          relays: customRelaysRef.current,
        })
        actors.sellerTradePubkey = sellerTrade
        actors.buyerTradePubkey = session.tradePubkey
        actors.buyerTradeSecret = session.tradeSecretHex
      } else if (session && listingPublisherRole(listing) === 'buyer' && userRole === 'seller') {
        const buyerTrade = await resolveCounterpartyTradePubkey({
          listing,
          counterpartyMainPubkey: listing.pubkey,
          knownTradePubkey: listingTradePubkey(listing) ?? undefined,
          relays: customRelaysRef.current,
        })
        actors.buyerTradePubkey = buyerTrade
        actors.sellerTradePubkey = session.tradePubkey
        actors.sellerTradeSecret = session.tradeSecretHex
      }
      const existingDraft = tradesRef.current.find(
        (item) => item.trade.stage === 'idle' && Boolean(item.demo) === demo && sameListingTrade(item, listing),
      )
      if (existingDraft) return existingDraft
      const payout = session?.lud16 && isLightningAddress(session.lud16) ? session.lud16 : 'you@wallet.com'
      const stored = createOfferTrade({
        listing,
        tradeId: randomId('trade'),
        session,
        demo,
        userRole: demo ? userRole : roleForStoredTrade({ id: 'pending', demo, userRole, trade: { listing } as StoredTrade['trade'], actors }, session),
        actors,
        buyerLud16: userRole === 'buyer' ? payout : 'buyer@wallet.com',
        sellerLud16: userRole === 'seller' ? payout : demo ? (listing.sample ? 'seller@wallet.com' : payout) : '',
        buyerDisplayName: userRole === 'buyer' ? displayName : '',
        sellerDisplayName: userRole === 'seller' ? displayName : '',
      })
      if (!demo && session) {
        const { ensureTradeArkKeypair } = await import('../ark/tradeKeys')
        await ensureTradeArkKeypair({ tradeId: stored.id, session })
      }
      upsertTrade(stored, { created: true, publish: false })
      return stored
    },
    [sandbox, session, upsertTrade, displayName],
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

  const retryTradeDelivery = useCallback(
    async (tradeId: string) => {
      const currentSession = sessionRef.current
      const stored = tradesRef.current.find((item) => item.id === tradeId)
      if (!currentSession?.tradePubkey || !stored) return
      resetRelayConnections()
      await publishTradeEvents(stored, pendingResend(stored, currentSession.tradePubkey), false, { untilAcked: true })
    },
    [publishTradeEvents],
  )

  const republishUnackedTrade = useCallback(
    async (tradeId: string) => {
      const currentSession = sessionRef.current
      const stored = tradesRef.current.find((item) => item.id === tradeId)
      if (!currentSession?.tradePubkey || !stored || stored.demo || stored.trade.sandbox) return
      const pending = pendingResend(stored, currentSession.tradePubkey)
      if (!pending.length) return
      await publishTradeEvents(stored, pending, false, { untilAcked: true })
      const latest = tradesRef.current.find((item) => item.id === tradeId) ?? stored
      upsertTrade(
        {
          ...stampPeerAck(latest, currentSession.tradePubkey),
          republishAttempts: (latest.republishAttempts ?? 0) + 1,
          lastRepublishAt: Date.now(),
          unackedBackoffAt: latest.unackedBackoffAt ?? Date.now(),
          unackedBackoffStep: latest.unackedBackoffStep ?? 0,
        },
        { publish: false },
      )
    },
    [publishTradeEvents, upsertTrade],
  )

  const value = useMemo<AppStateValue>(
    () => ({
      theme,
      setTheme: setThemeState,
      sandbox,
      setSandbox: (value: boolean) => {
        diagLog('ui', 'mode-switch', { mode: value ? 'practice' : 'live' })
        setSandboxState(value)
        setListings((prev) => {
          const real = prev.filter((item) => !item.sample)
          const merged = mergeListings(
            real,
            loadLocalListings().filter((item) => listingAcceptedOnNetwork(item)),
            sampleListingsForMode(value),
          )
          listingsRef.current = merged
          return merged
        })
      },
      advanced,
      setAdvanced: setAdvancedState,
      inspectorOpen,
      setInspectorOpen,
      session,
      setSession: persistSession,
      listings,
      listingFeed,
      refreshListings,
      addLocalListing,
      markListingSold,
      setListingStatus,
      setListingRestock,
      relistListing,
      trade,
      setTrade,
      trades,
      upsertTrade,
      getStoredTrade,
      startTrade,
      unreadTradeCount: unreadTradeIds.length,
      unreadTradeIds,
      markTradesRead,
      refreshTradeSync,
      tradeSyncStatus,
      tradeSyncing,
      lastTradeSyncAt,
      relayAction,
      outboxEpoch,
      retryTradeDelivery,
      republishUnackedTrade,
      reconnectRelays: () => {
        resetRelayConnections()
        ensureRelayConnections(customRelaysRef.current)
        setRelayEpoch((value) => value + 1)
      },
      tradeToast,
      dismissTradeToast,
      lud16Draft,
      setLud16Draft,
      saveLightningAddress,
      customRelays,
      setCustomRelays: (relays) => setCustomRelaysState(relaysFromText(relays)),
      signInEphemeral,
      signInLocal,
      signInWithNsec,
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
        if (session?.method !== 'local') setSetupToast("You're set. On another device, just connect the same account.")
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
      listingFeed,
      refreshListings,
      addLocalListing,
      markListingSold,
      setListingStatus,
      setListingRestock,
      relistListing,
      trade,
      trades,
      upsertTrade,
      getStoredTrade,
      startTrade,
      unreadTradeIds,
      markTradesRead,
      refreshTradeSync,
      tradeSyncStatus,
      tradeSyncing,
      lastTradeSyncAt,
      relayAction,
      outboxEpoch,
      retryTradeDelivery,
      republishUnackedTrade,
      tradeToast,
      dismissTradeToast,
      lud16Draft,
      setLud16Draft,
      saveLightningAddress,
      customRelays,
      signInEphemeral,
      signInLocal,
      signInWithNsec,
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
