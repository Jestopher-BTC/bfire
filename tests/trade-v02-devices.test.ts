import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import * as auth from '../src/nostr/auth'
import { unwrapTradePayload, wrapTradePayload } from '../src/nostr/messages'
import { tradeWrapFilter } from '../src/nostr/tradeSync'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  hashStoredTrade,
  offerBodyFor,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent } from '../src/protocol/tradeReducer'
import type { Session, StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }, lud16: string): Session {
  return {
    method: 'nip46',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16,
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

interface Device {
  name: string
  session: Session
  stored: StoredTrade | null
}

async function publish(device: Device, stored: StoredTrade, bus: NostrEvent[]) {
  const event = stored.events?.at(-1)
  if (!event) return stored
  const recipients = [device.session.tradePubkey!, stored.buyerTradePubkey, stored.sellerTradePubkey].filter(
    (value, index, all): value is string => Boolean(value) && all.indexOf(value) === index,
  )
  for (const recipient of recipients) {
    bus.push(await wrapTradePayload(device.session, recipient, event.envelope as never))
  }
  return stored
}

async function ingestAll(device: Device, bus: NostrEvent[]) {
  const mine = tradeWrapFilter(device.session.tradePubkey!)
  for (const wrap of bus) {
    const tagged = wrap.tags.find((tag) => tag[0] === 'p')?.[1]
    if (tagged !== mine['#p']?.[0]) continue
    const unwrapped = await unwrapTradePayload(device.session, wrap)
    const verified = verifyTradeEvent({
      rumorId: unwrapped.rumor.id,
      authorTradePubkey: unwrapped.rumor.pubkey,
      createdAt: unwrapped.rumor.created_at,
      payload: unwrapped.payload,
    })
    if (!verified) continue
    if (!device.stored) {
      device.stored = createOfferTrade({
        listing,
        tradeId: verified.envelope.tradeId,
        session: device.session,
        demo: false,
        userRole: 'seller',
        actors: {
          buyerSecret: '',
          sellerSecret: '',
          buyerPubkey: String(verified.envelope.body.buyerPubkey ?? ''),
          sellerPubkey: listing.pubkey,
          buyerArkSecret: '',
          sellerArkSecret: device.session.arkSecretHex,
          buyerArkPk: String(verified.envelope.body.buyerArkPk ?? ''),
          sellerArkPk: device.session.arkPubkey,
          buyerTradePubkey: verified.authorTradePubkey,
          sellerTradePubkey: device.session.tradePubkey,
        },
        buyerLud16: String(verified.envelope.body.buyerLud16 ?? ''),
        sellerLud16: device.session.lud16,
      })
    }
    device.stored = applyVerifiedEvent(device.stored, verified, device.session).stored
  }
}

describe('v0.2 three-device trade sync', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('runs offer to release with zero remote-signer calls and the same state hash on every device', async () => {
    const encrypt = vi.spyOn(auth, 'nip44EncryptWithSession')
    const decrypt = vi.spyOn(auth, 'nip44DecryptWithSession')
    const sign = vi.spyOn(auth, 'signEventWithSession')

    const buyerMain = keys()
    const sellerMain = keys()
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerLaptopSession = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    const buyerPhoneSession = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    const sellerPhoneSession = sessionFor(sellerMain, sellerTrade, 'seller@strike.me')

    const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
    const buyerLaptop: Device = { name: 'buyer-laptop', session: buyerLaptopSession, stored: null }
    const buyerPhone: Device = { name: 'buyer-phone', session: buyerPhoneSession, stored: null }
    const sellerPhone: Device = { name: 'seller-phone', session: sellerPhoneSession, stored: null }
    const bus: NostrEvent[] = []

    buyerLaptop.stored = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_devices',
      session: buyerLaptopSession,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: buyerMain.pubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: buyerLaptopSession.arkSecretHex,
        sellerArkSecret: '',
        buyerArkPk: buyerLaptopSession.arkPubkey,
        sellerArkPk: sellerPhoneSession.arkPubkey,
        buyerTradePubkey: buyerTrade.pubkey,
        sellerTradePubkey: sellerTrade.pubkey,
      },
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
    })
    buyerPhone.stored = { ...buyerLaptop.stored, userRole: 'buyer' }

    const devices = [buyerLaptop, buyerPhone, sellerPhone]
    async function act(device: Device, role: 'buyer' | 'seller', type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) {
      device.stored = applyLocalAction(device.stored!, device.session, role, type, body).stored
      await publish(device, device.stored, bus)
      for (const other of devices) await ingestAll(other, bus)
    }

    await act(buyerLaptop, 'buyer', 'trade.offer', offerBodyFor(buyerLaptop.stored, buyerLaptopSession))
    await act(sellerPhone, 'seller', 'trade.accept', { sellerArkPk: sellerPhoneSession.arkPubkey, sellerLud16: 'seller@strike.me' })
    await act(buyerPhone, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: buyerPhone.stored!.trade.payoff.buyerLock })
    await act(sellerPhone, 'seller', 'trade.fund_psbt', { role: 'seller', sats: sellerPhone.stored!.trade.payoff.sellerBond })
    const timeoutAt = (sellerPhone.stored!.trade.acceptedAt ?? 1) + listing.timeoutSec
    await act(sellerPhone, 'seller', 'trade.fund_finalize', { timeoutAt })
    await act(sellerPhone, 'seller', 'trade.fulfill', { mode: 'ship', details: 'Left with the front desk' })
    await act(buyerLaptop, 'buyer', 'trade.release')

    expect(encrypt).not.toHaveBeenCalled()
    expect(decrypt).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()

    const hashes = devices.map((device) => hashStoredTrade(device.stored!))
    expect(hashes[0]).toBe(hashes[1])
    expect(hashes[1]).toBe(hashes[2])
    expect(buyerLaptop.stored!.trade.stage).toBe('closed')
    expect(buyerPhone.stored!.trade.stage).toBe('closed')
    expect(sellerPhone.stored!.trade.stage).toBe('closed')
  })
})
