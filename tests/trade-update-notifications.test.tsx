/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import { sampleListings } from '../src/sandbox/samples'
import { wrapTradePayload } from '../src/nostr/messages'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { useAppState } from '../src/state/AppState'
import { ActionFeedbackProvider, useActionFeedback } from '../src/state/ActionFeedback'
import { ActionToast } from '../src/components/ActionToast'
import type { Session, StoredTrade } from '../src/types'

const publishLiveTrade = vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' }))
const fetchTradeWraps = vi.fn(async () => [] as NostrEvent[])
const subscribeTradeWraps = vi.fn(() => ({ close: vi.fn() }))
const fetchListings = vi.fn(async () => [])
const ensureArkWallet = vi.fn(async () => ({
  refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 0 }),
}))

vi.mock('../src/nostr/tradeSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/tradeSync')>()
  return {
    ...actual,
    publishLiveTrade: (...args: unknown[]) => publishLiveTrade(...args),
    fetchTradeWraps: (...args: unknown[]) => fetchTradeWraps(...args),
    subscribeTradeWraps: (...args: unknown[]) => subscribeTradeWraps(...args),
  }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
  }
})

vi.mock('../src/ark/wallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ark/wallet')>()
  return {
    ...actual,
    ensureArkWallet: (...args: unknown[]) => ensureArkWallet(...args),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => null,
  }
})

const listing = sampleListings()[0]!
const shownNotifications: { title: string; tag?: string; renotify?: boolean }[] = []

class FakeNotification {
  static permission: NotificationPermission = 'granted'
  onclick: ((this: Notification, ev: Event) => unknown) | null = null
  constructor(title: string, options?: NotificationOptions) {
    shownNotifications.push({ title, tag: options?.tag, renotify: options?.renotify })
  }
  close() {}
}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function seedLiveTrades(session: Session, trades: StoredTrade[]) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify(trades))
}

function setPath(path: string) {
  window.history.replaceState({}, '', path)
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

function Probe() {
  const { unreadTradeIds, tradeToast, tradeSyncStatus } = useAppState()
  return (
    <div>
      <div data-testid="unread">{unreadTradeIds.join(',')}</div>
      <div data-testid="toast">{tradeToast ? `${tradeToast.title}|${tradeToast.tradeId}` : ''}</div>
      <div data-testid="sync">{tradeSyncStatus}</div>
    </div>
  )
}

function ErrorAlertButton() {
  const { notify } = useActionFeedback()
  return (
    <button type="button" onClick={() => notify('Could not refresh this trade. Try again.', 'error')}>
      Show error
    </button>
  )
}

async function seedAcceptedSellerTrade(
  tradeId: string,
  seller?: { session: Session; main: { pubkey: string }; trade: { secret: string; pubkey: string } },
) {
  const sellerMain = seller?.main ?? keys()
  const sellerTrade = seller?.trade ?? keys()
  const buyerMain = keys()
  const buyerTrade = keys()
  const session = seller?.session ?? sessionFor(sellerMain, sellerTrade)
  const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
  let stored = createOfferTrade({
    listing: listingWithTrade,
    tradeId,
    session,
    demo: false,
    userRole: 'seller',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: session.arkSecretHex,
      buyerArkPk: '',
      sellerArkPk: session.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
  const buyerSession: Session = {
    ...session,
    pubkey: buyerMain.pubkey,
    tradeSecretHex: buyerTrade.secret,
    tradePubkey: buyerTrade.pubkey,
    lud16: 'buyer@strike.me',
  }
  stored = applyLocalAction(stored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(stored, buyerSession)).stored
  stored = applyLocalAction(stored, session, 'seller', 'trade.accept', {
    sellerArkPk: session.arkPubkey,
    sellerLud16: 'seller@strike.me',
  }).stored
  return { session, buyerSession, stored, sellerMain, sellerTrade }
}

async function renderLiveApp() {
  const { AppStateProvider } = await import('../src/state/AppState')
  render(
    <AppStateProvider>
      <ActionFeedbackProvider>
        <Probe />
        <ErrorAlertButton />
        <ActionToast />
      </ActionFeedbackProvider>
    </AppStateProvider>,
  )
  await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
}

async function deliver(
  sender: Session,
  recipientTradePubkey: string,
  envelope: Parameters<typeof wrapTradePayload>[2],
) {
  const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (wrap: NostrEvent) => void
  onWrap(await wrapTradePayload(sender, recipientTradePubkey, envelope))
}

beforeEach(() => {
  localStorage.clear()
  shownNotifications.length = 0
  publishLiveTrade.mockClear()
  fetchTradeWraps.mockClear()
  subscribeTradeWraps.mockClear()
  fetchListings.mockClear()
  ensureArkWallet.mockClear()
  setPath('/listings')
  setVisibility('visible')
  vi.stubGlobal('Notification', FakeNotification)
})

// A busy CI machine can need more than the default of one second.
// Keep the test timeout above that wait so a slow notice fails as a wait, not a 5s kill.
configure({ asyncUtilTimeout: 5_000 })
vi.setConfig({ testTimeout: 15_000 })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setPath('/')
  setVisibility('visible')
})

describe('trade update notifications', () => {
  it('notifies when a chat arrives and the user is away from that trade', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_notify_away')
    seedLiveTrades(session, [stored])
    setPath('/listings')
    await renderLiveApp()

    const chat = applyLocalAction(stored, buyerSession, 'buyer', 'trade.chat', {
      text: 'On my way',
      msgId: 'msg_away',
    })
    await deliver(buyerSession, session.tradePubkey!, chat.event.envelope)

    await waitFor(() => {
      expect(screen.getByTestId('toast').textContent).toBe('Trade update|trade_notify_away')
    })
    expect(screen.getByTestId('unread').textContent).toBe('trade_notify_away')
    await waitFor(() => expect(shownNotifications.some((item) => item.title === 'Trade update')).toBe(true))
    expect(shownNotifications.some((item) => item.tag === 'trade:trade_notify_away' && item.renotify === true)).toBe(true)
  })

  it('renotifies when a later trade update reuses the same per-trade tag', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_notify_renotify')
    seedLiveTrades(session, [stored])
    setPath('/listings')
    await renderLiveApp()

    const first = applyLocalAction(stored, buyerSession, 'buyer', 'trade.chat', {
      text: 'First ping',
      msgId: 'msg_renotify_1',
    })
    await deliver(buyerSession, session.tradePubkey!, first.event.envelope)
    await waitFor(() => {
      expect(screen.getByTestId('toast').textContent).toBe('Trade update|trade_notify_renotify')
    })
    await waitFor(() => expect(shownNotifications).toHaveLength(1))

    const second = applyLocalAction(first.stored, buyerSession, 'buyer', 'trade.chat', {
      text: 'Second ping',
      msgId: 'msg_renotify_2',
    })
    await deliver(buyerSession, session.tradePubkey!, second.event.envelope)
    await waitFor(() => expect(shownNotifications.length).toBeGreaterThan(1))
    expect(shownNotifications.every((item) => item.renotify === true)).toBe(true)
    expect(shownNotifications.every((item) => item.tag === 'trade:trade_notify_renotify')).toBe(true)
  })

  it('suppresses trade-update toast, badge, and OS alert while viewing that trade in a visible tab', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_notify_open')
    seedLiveTrades(session, [stored])
    setPath('/trades/trade_notify_open')
    setVisibility('visible')
    await renderLiveApp()

    const chat = applyLocalAction(stored, buyerSession, 'buyer', 'trade.chat', {
      text: 'Here',
      msgId: 'msg_open',
    })
    publishLiveTrade.mockClear()
    await deliver(buyerSession, session.tradePubkey!, chat.event.envelope)

    await waitFor(() => expect(publishLiveTrade).toHaveBeenCalled())
    expect(screen.getByTestId('toast').textContent).toBe('')
    expect(screen.getByTestId('unread').textContent).toBe('')
    expect(shownNotifications).toHaveLength(0)
  })

  it('still notifies for a different trade while viewing another trade page', async () => {
    const first = await seedAcceptedSellerTrade('trade_notify_viewing')
    const second = await seedAcceptedSellerTrade('trade_notify_other', {
      session: first.session,
      main: first.sellerMain,
      trade: first.sellerTrade,
    })
    seedLiveTrades(first.session, [first.stored, second.stored])
    setPath('/trades/trade_notify_viewing')
    await renderLiveApp()

    const chat = applyLocalAction(first.stored, first.buyerSession, 'buyer', 'trade.chat', {
      text: 'This one is open',
      msgId: 'msg_viewing',
    })
    publishLiveTrade.mockClear()
    await deliver(first.buyerSession, first.session.tradePubkey!, chat.event.envelope)
    await waitFor(() => expect(publishLiveTrade).toHaveBeenCalled())
    expect(screen.getByTestId('toast').textContent).toBe('')

    const otherChat = applyLocalAction(second.stored, second.buyerSession, 'buyer', 'trade.chat', {
      text: 'Different trade',
      msgId: 'msg_other',
    })
    await deliver(second.buyerSession, first.session.tradePubkey!, otherChat.event.envelope)

    await waitFor(() => {
      expect(screen.getByTestId('toast').textContent).toBe('Trade update|trade_notify_other')
    })
    expect(screen.getByTestId('unread').textContent).toBe('trade_notify_other')
  })

  it('still notifies when the trade page is open but the tab is hidden', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_notify_hidden')
    seedLiveTrades(session, [stored])
    setPath('/trades/trade_notify_hidden')
    setVisibility('hidden')
    await renderLiveApp()

    const chat = applyLocalAction(stored, buyerSession, 'buyer', 'trade.chat', {
      text: 'Ping',
      msgId: 'msg_hidden',
    })
    await deliver(buyerSession, session.tradePubkey!, chat.event.envelope)

    await waitFor(() => {
      expect(screen.getByTestId('toast').textContent).toBe('Trade update|trade_notify_hidden')
    })
    expect(screen.getByTestId('unread').textContent).toBe('trade_notify_hidden')
  })

  it('never notifies for incoming trade.ack or trade.resync chatter', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_notify_sync')
    seedLiveTrades(session, [stored])
    setPath('/wallet')
    await renderLiveApp()

    publishLiveTrade.mockClear()
    const ack = applyLocalAction(stored, buyerSession, 'buyer', 'trade.ack')
    await deliver(buyerSession, session.tradePubkey!, ack.event.envelope)
    const resync = applyLocalAction(ack.stored, buyerSession, 'buyer', 'trade.resync', { missingFrom: 0 })
    await deliver(buyerSession, session.tradePubkey!, resync.event.envelope)

    await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(screen.getByTestId('toast').textContent).toBe('')
    expect(screen.getByTestId('unread').textContent).toBe('')
    expect(shownNotifications).toHaveLength(0)
  })

  it('does not notify for a funding retry that leaves lock state unchanged', async () => {
    const seeded = await seedAcceptedSellerTrade('trade_notify_fund_retry')
    let stored = applyLocalAction(seeded.stored, seeded.buyerSession, 'buyer', 'trade.fund_psbt', {
      role: 'buyer',
    }).stored
    seedLiveTrades(seeded.session, [stored])
    setPath('/listings')
    await renderLiveApp()

    publishLiveTrade.mockClear()
    const retry = applyLocalAction(stored, seeded.buyerSession, 'buyer', 'trade.fund_psbt', {
      role: 'buyer',
      signedArkTxPsbt: 'cHNidP8BAJoCAAAAAA==',
    })
    await deliver(seeded.buyerSession, seeded.session.tradePubkey!, retry.event.envelope)

    await waitFor(() => expect(publishLiveTrade).toHaveBeenCalled())
    expect(screen.getByTestId('toast').textContent).toBe('')
    expect(screen.getByTestId('unread').textContent).toBe('')
    expect(shownNotifications).toHaveLength(0)
  })

  it('still surfaces error alerts while a trade page is open', async () => {
    const { session, stored } = await seedAcceptedSellerTrade('trade_notify_error')
    seedLiveTrades(session, [stored])
    setPath('/trades/trade_notify_error')
    await renderLiveApp()

    await userEvent.click(screen.getByRole('button', { name: 'Show error' }))
    expect(await screen.findByText('Could not refresh this trade. Try again.')).toBeTruthy()
  })
})
