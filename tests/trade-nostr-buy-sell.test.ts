import { describe, expect, it } from 'vitest'
import {
  ArkAddress,
  SingleKey,
  Transaction,
  networks,
  toXOnly,
} from '@arkade-os/sdk'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { unwrapTradePayloadWithSecret, wrapTradePayloadWithSecret } from '../src/nostr/messages'
import { tradeWrapFilter } from '../src/nostr/tradeSync'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  hashStoredTrade,
  offerBodyFor,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent } from '../src/protocol/tradeReducer'
import {
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
  walletVtxoScript,
} from '../src/ark/madVtxo'
import {
  buildLiveEscrowContext,
  buildLiveForfeitPayload,
  buildLiveFundingTx,
  buildLiveSettlePayload,
  liveFundingFinalizeBody,
  mergeLiveFundingSignatures,
  signLiveFundingShare,
} from '../src/ark/liveTrade'
import { fundingShareBody, serializeFundingCoin } from '../src/ark/liveEscrow'
import { countTapScriptSigs } from '../src/ark/offchain'
import type { Session, StoredTrade } from '../src/types'
import type { ArkadeNetworkName } from '../src/protocol/constants'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return {
    identity,
    secretHex: secretByte.repeat(32),
    pubkey: bytesToHex(await identity.xOnlyPublicKey()),
  }
}

function syntheticPrevout(script: Uint8Array, value: number) {
  const prev = new Transaction()
  prev.addOutput({ script, amount: BigInt(value) })
  return prev
}

async function liveFixture(network: ArkadeNetworkName = 'bitcoin') {
  const info = await readLiveOperator(network)
  const serverPubkey = operatorXOnlyHex(info.signerPubkey)
  const exitDelay = exitDelayFromOperator(info)
  const buyer = await party('11')
  const seller = await party('22')
  const forfeitKey = hexToBytes('33'.repeat(32))
  const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
  const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks[network].hrp).encode()
  const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks[network].hrp).encode()
  const forfeitAddress = new ArkAddress(operator, forfeitKey, networks[network].hrp).encode()
  return { info, buyer, seller, buyerAddress, sellerAddress, forfeitAddress, exitDelay, serverPubkey, network }
}

function sessionFor(
  main: { pubkey: string },
  trade: { secret: string; pubkey: string },
  ark: { secretHex: string; pubkey: string },
  lud16: string,
): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    secretHex: main.secret,
    lud16,
    arkSecretHex: ark.secretHex,
    arkPubkey: ark.pubkey,
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

interface Device {
  name: string
  role: 'buyer' | 'seller'
  session: Session
  stored: StoredTrade | null
}

async function publish(device: Device, stored: StoredTrade, bus: NostrEvent[]) {
  const event = stored.events?.at(-1)
  if (!event) return
  const recipients = [device.session.tradePubkey!, stored.buyerTradePubkey, stored.sellerTradePubkey].filter(
    (value, index, all): value is string => Boolean(value) && all.indexOf(value) === index,
  )
  for (const recipient of recipients) {
    const wrap = wrapTradePayloadWithSecret(device.session.tradeSecretHex!, recipient, event.envelope)
    expect(wrap.kind).toBe(1059)
    expect(wrap.content.includes(event.envelope.type)).toBe(false)
    bus.push(wrap)
  }
}

async function ingestAll(device: Device, bus: NostrEvent[], listing: ReturnType<typeof listingFromEvent>) {
  if (!listing) throw new Error('listing missing')
  const mine = tradeWrapFilter(device.session.tradePubkey!)
  for (const wrap of bus) {
    const tagged = wrap.tags.find((tag) => tag[0] === 'p')?.[1]
    if (tagged !== mine['#p']?.[0]) continue
    const unwrapped = unwrapTradePayloadWithSecret(wrap, device.session.tradeSecretHex!)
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
        userRole: device.role,
        actors: {
          buyerSecret: '',
          sellerSecret: '',
          buyerPubkey: String(verified.envelope.body.buyerPubkey ?? ''),
          sellerPubkey: listing.pubkey,
          buyerArkSecret: device.role === 'buyer' ? device.session.arkSecretHex : '',
          sellerArkSecret: device.role === 'seller' ? device.session.arkSecretHex : '',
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

describe('two-session Nostr buy and sell over MAD escrow', () => {
  it('keeps buyer and seller in sync through listing, funding, close, partial refund, and forfeit', async () => {
    const fixture = await liveFixture('bitcoin')
    const sellerMain = keys()
    const buyerMain = keys()
    const sellerTrade = keys()
    const buyerTrade = keys()
    const listingEvent = buildListingEvent(
      {
        d: 'two-device-camera',
        title: 'Two-device camera',
        summary: 'Live MAD escrow listing',
        description: 'Sold over Nostr with atomic Arkade escrow.',
        priceSats: PRICE,
        geohash: '9q8yyk',
        location: 'Austin',
        bondRatio: 0.5,
        timeoutSec: 48 * 60 * 60,
        forfeit: fixture.forfeitAddress,
        forfeitLabel: 'Pinned Arkade forfeit',
        expirationHours: 24,
        image: '/listings/camera.svg',
        category: 'goods',
        tradePubkey: sellerTrade.pubkey,
      },
      sellerMain.secret,
    )
    const listing = listingFromEvent(listingEvent)
    expect(listing?.forfeitAddress).toBe(fixture.forfeitAddress)
    expect(listing?.tradePubkey).toBe(sellerTrade.pubkey)

    const sellerSession = sessionFor(sellerMain, sellerTrade, fixture.seller, 'seller@strike.me')
    const buyerSession = sessionFor(buyerMain, buyerTrade, fixture.buyer, 'buyer@strike.me')
    const seller: Device = { name: 'seller-phone', role: 'seller', session: sellerSession, stored: null }
    const buyer: Device = { name: 'buyer-laptop', role: 'buyer', session: buyerSession, stored: null }
    const devices = [buyer, seller]

    async function runLifecycle(tradeId: string, finish: 'close' | 'partial' | 'forfeit') {
      const bus: NostrEvent[] = []
      buyer.stored = createOfferTrade({
        listing: listing!,
        tradeId,
        session: buyerSession,
        demo: false,
        userRole: 'buyer',
        actors: {
          buyerSecret: buyerMain.secret,
          sellerSecret: '',
          buyerPubkey: buyerMain.pubkey,
          sellerPubkey: sellerMain.pubkey,
          buyerArkSecret: fixture.buyer.secretHex,
          sellerArkSecret: '',
          buyerArkPk: fixture.buyer.pubkey,
          sellerArkPk: fixture.seller.pubkey,
          buyerTradePubkey: buyerTrade.pubkey,
          sellerTradePubkey: sellerTrade.pubkey,
          buyerTradeSecret: buyerTrade.secret,
          sellerTradeSecret: '',
        },
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      })
      seller.stored = null

      async function act(device: Device, type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) {
        device.stored = applyLocalAction(device.stored!, device.session, device.role, type, body).stored
        await publish(device, device.stored, bus)
        for (const other of devices) await ingestAll(other, bus, listing)
      }

      await act(buyer, 'trade.offer', offerBodyFor(buyer.stored!, buyerSession))
      await act(seller, 'trade.accept', { sellerArkPk: fixture.seller.pubkey, sellerLud16: 'seller@strike.me' })

      const sellerScript = walletVtxoScript({
        ownerPubkey: fixture.seller.pubkey,
        serverPubkey: fixture.serverPubkey,
        exitDelay: fixture.exitDelay,
      })
      const buyerScript = walletVtxoScript({
        ownerPubkey: fixture.buyer.pubkey,
        serverPubkey: fixture.serverPubkey,
        exitDelay: fixture.exitDelay,
      })
      const sellerPrev = syntheticPrevout(sellerScript.pkScript, BOND + 400)
      const buyerPrev = syntheticPrevout(buyerScript.pkScript, PRICE + BOND + 500)

      await act(
        buyer,
        'trade.fund_psbt',
        fundingShareBody({
          role: 'buyer',
          pubkey: fixture.buyer.pubkey,
          address: fixture.buyerAddress,
          amountSats: PRICE + BOND,
          coins: [
            serializeFundingCoin({
              txid: buyerPrev.id,
              vout: 0,
              value: PRICE + BOND + 500,
              tapLeafScript: buyerScript.forfeit(),
              tapTree: buyerScript.encode(),
            }),
          ],
        }),
      )
      await act(
        seller,
        'trade.fund_psbt',
        fundingShareBody({
          role: 'seller',
          pubkey: fixture.seller.pubkey,
          address: fixture.sellerAddress,
          amountSats: BOND,
          coins: [
            serializeFundingCoin({
              txid: sellerPrev.id,
              vout: 0,
              value: BOND + 400,
              tapLeafScript: sellerScript.forfeit(),
              tapTree: sellerScript.encode(),
            }),
          ],
        }),
      )

      const timeoutAt = TIMEOUT_AT
      const context = await buildLiveEscrowContext({
        stored: seller.stored!,
        timeoutAt,
        network: 'bitcoin',
        operator: fixture.info,
      })
      const built = buildLiveFundingTx(context)
      const sellerSigned = await signLiveFundingShare({
        built,
        role: 'seller',
        secretHex: fixture.seller.secretHex,
        sellerInputCount: 1,
        buyerInputCount: 1,
      })
      const buyerSigned = await signLiveFundingShare({
        built,
        role: 'buyer',
        secretHex: fixture.buyer.secretHex,
        sellerInputCount: 1,
        buyerInputCount: 1,
      })
      await act(
        seller,
        'trade.fund_psbt',
        fundingShareBody({
          role: 'seller',
          pubkey: fixture.seller.pubkey,
          address: fixture.sellerAddress,
          amountSats: BOND,
          coins: latestCoins(seller.stored!, 'seller'),
          signedArkTxPsbt: sellerSigned.arkTxPsbt,
          signedCheckpointPsbts: sellerSigned.checkpointPsbts,
        }),
      )
      await act(
        buyer,
        'trade.fund_psbt',
        fundingShareBody({
          role: 'buyer',
          pubkey: fixture.buyer.pubkey,
          address: fixture.buyerAddress,
          amountSats: PRICE + BOND,
          coins: latestCoins(buyer.stored!, 'buyer'),
          signedArkTxPsbt: buyerSigned.arkTxPsbt,
          signedCheckpointPsbts: buyerSigned.checkpointPsbts,
        }),
      )
      const merged = mergeLiveFundingSignatures({ built, seller: sellerSigned, buyer: buyerSigned })
      expect(countTapScriptSigs(merged.arkTx, 0)).toBeGreaterThan(0)
      expect(countTapScriptSigs(merged.arkTx, 1)).toBeGreaterThan(0)
      const fundingTxid = merged.arkTx.id
      await act(seller, 'trade.fund_finalize', liveFundingFinalizeBody({ context, fundingTxid }))

      expect(buyer.stored!.trade.stage).toBe('locked')
      expect(seller.stored!.trade.stage).toBe('locked')
      expect(hashStoredTrade(buyer.stored!)).toBe(hashStoredTrade(seller.stored!))

      if (finish === 'forfeit') {
        await act(
          seller,
          'trade.forfeit',
          await buildLiveForfeitPayload({
            context,
            coinTxid: fundingTxid,
            now: timeoutAt,
            sourceTx: merged.arkTx.toBytes(true),
          }),
        )
        expect(buyer.stored!.trade.stage).toBe('locked')
        expect(seller.stored!.trade.stage).toBe('locked')
        await act(seller, 'trade.forfeit', {
          ...(await buildLiveForfeitPayload({
            context,
            coinTxid: fundingTxid,
            now: timeoutAt,
            sourceTx: merged.arkTx.toBytes(true),
          })),
          settleArkTxid: 'forfeit-operator-txid',
        })
        expect(buyer.stored!.trade.stage).toBe('forfeit')
        expect(seller.stored!.trade.stage).toBe('forfeit')
      } else {
        await act(seller, 'trade.fulfill', { mode: 'ship', details: 'Left with the front desk' })
        if (finish === 'partial') {
          await act(buyer, 'trade.split_propose', { buyerSats: 6_000, sellerSats: 14_000 })
          const settle = await buildLiveSettlePayload({
            context,
            action: 'partial',
            coinTxid: fundingTxid,
            buyerSecretHex: fixture.buyer.secretHex,
            sellerSecretHex: fixture.seller.secretHex,
            partialDelta: 1_000,
          })
          expect(String(settle.settleArkTxPsbt)).toBeTruthy()
          await act(seller, 'trade.split_accept', settle)
          expect(buyer.stored!.trade.stage).toBe('handoff')
          await act(seller, 'trade.split_accept', { ...settle, settleArkTxid: 'partial-operator-txid' })
          expect(buyer.stored!.trade.stage).toBe('partial')
        } else {
          const settle = await buildLiveSettlePayload({
            context,
            action: 'close',
            coinTxid: fundingTxid,
            buyerSecretHex: fixture.buyer.secretHex,
            sellerSecretHex: fixture.seller.secretHex,
          })
          expect(String(settle.settleArkTxPsbt)).toBeTruthy()
          await act(buyer, 'trade.release', settle)
          expect(buyer.stored!.trade.stage).toBe('handoff')
          await act(buyer, 'trade.release', { ...settle, settleArkTxid: 'close-operator-txid' })
          expect(buyer.stored!.trade.stage).toBe('closed')
        }
      }

      expect(hashStoredTrade(buyer.stored!)).toBe(hashStoredTrade(seller.stored!))
      const fundEvent = buyer.stored!.events?.find((event) => event.envelope.type === 'trade.fund_finalize')
      expect(fundEvent?.envelope.body.fundingTxid).toBe(fundingTxid)
      expect(fundEvent?.envelope.body.escrowAddress).toBe(context.escrow.address)
    }

    await runLifecycle('trade_close', 'close')
    await runLifecycle('trade_partial', 'partial')
    await runLifecycle('trade_forfeit', 'forfeit')
  }, 30_000)
})

function latestCoins(stored: StoredTrade, role: 'buyer' | 'seller') {
  const events = stored.events ?? []
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.envelope.type !== 'trade.fund_psbt') continue
    if (event.envelope.body.role !== role) continue
    if (Array.isArray(event.envelope.body.coins)) return event.envelope.body.coins as never
  }
  return []
}
