import { describe, expect, it } from 'vitest'
import {
  ArkAddress,
  SingleKey,
  Transaction,
  networks,
  toXOnly,
} from '@arkade-os/sdk'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { computeTermsHash, termsFromListing } from '../src/protocol/tradeEnvelope'
import {
  agreedTradeTimeoutAt,
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  makeLocalEvent,
  offerBodyFor,
} from '../src/protocol/tradeRuntime'
import { unwrapTradePayloadWithSecret, wrapTradePayloadWithSecret } from '../src/nostr/messages'
import {
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
  walletVtxoScript,
} from '../src/ark/madVtxo'
import {
  buildLiveEscrowContext,
  buildLiveFundingTx,
  mergeLiveFundingSignatures,
  signLiveFundingShare,
} from '../src/ark/liveTrade'
import { fundingShareBody, serializeFundingCoin } from '../src/ark/liveEscrow'
import { chatLedgerEvents, tradeEscrowCommitted, tradeMilestones } from '../src/lib/tradeLedger'
import type { Session, StoredTrade } from '../src/types'

const listing = {
  ...sampleListings()[0],
  timeoutSec: 48 * 60 * 60,
}
const ACCEPT_AT = 1_798_327_415
const RECEIPT_SKEW_SEC = 128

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

function practicePair(): { buyer: StoredTrade; seller: StoredTrade } {
  const buyerKeys = keys()
  const sellerKeys = keys()
  const actors = {
    buyerSecret: buyerKeys.secret,
    sellerSecret: sellerKeys.secret,
    buyerPubkey: buyerKeys.pubkey,
    sellerPubkey: listing.pubkey,
    buyerArkSecret: bytesToHex(generateSecretKey()),
    sellerArkSecret: bytesToHex(generateSecretKey()),
    buyerArkPk: getPublicKey(generateSecretKey()),
    sellerArkPk: getPublicKey(generateSecretKey()),
    buyerTradePubkey: buyerKeys.pubkey,
    sellerTradePubkey: sellerKeys.pubkey,
    buyerTradeSecret: buyerKeys.secret,
    sellerTradeSecret: sellerKeys.secret,
  }
  const buyer = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerKeys.pubkey },
    tradeId: 'trade_live_bugs',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  return { buyer, seller: { ...buyer, userRole: 'seller' } }
}

function sessionFor(trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: trade.pubkey,
    npub: 'npub1test',
    secretHex: trade.secret,
    lud16: 'user@wallet.com',
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

describe('live mainnet trade bug regressions', () => {
  it('keeps timeoutAt, escrow address, and funding signatures identical after a 128s accept delay', async () => {
    const info = await readLiveOperator('bitcoin')
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const exitDelay = exitDelayFromOperator(info)
    const buyerParty = await party('11')
    const sellerParty = await party('22')
    const forfeitKey = hexToBytes('33'.repeat(32))
    const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
    const buyerAddress = new ArkAddress(operator, hexToBytes(buyerParty.pubkey), networks.bitcoin.hrp).encode()
    const sellerAddress = new ArkAddress(operator, hexToBytes(sellerParty.pubkey), networks.bitcoin.hrp).encode()
    const forfeitAddress = new ArkAddress(operator, forfeitKey, networks.bitcoin.hrp).encode()
    const liveListing = {
      ...listing,
      priceSats: 1_000,
      bondRatio: 1,
      forfeit: forfeitAddress,
      forfeitAddress,
    }

    const buyerTrade = keys()
    const sellerTrade = keys()
    const actors = {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerTrade.pubkey,
      sellerPubkey: liveListing.pubkey,
      buyerArkSecret: buyerParty.secretHex,
      sellerArkSecret: sellerParty.secretHex,
      buyerArkPk: buyerParty.pubkey,
      sellerArkPk: sellerParty.pubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
      buyerTradeSecret: buyerTrade.secret,
      sellerTradeSecret: sellerTrade.secret,
    }
    let sellerStored = createOfferTrade({
      listing: { ...liveListing, tradePubkey: sellerTrade.pubkey },
      tradeId: 'trade_accept_skew',
      session: sessionFor(sellerTrade),
      demo: false,
      userRole: 'seller',
      actors,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@wallet.com',
    })
    let buyerStored = { ...sellerStored, userRole: 'buyer' as const }

    const offer = makeLocalEvent(buyerStored, sessionFor(buyerTrade), 'buyer', 'trade.offer', offerBodyFor(buyerStored, sessionFor(buyerTrade)), ACCEPT_AT - 30)
    buyerStored = applyVerifiedEvent(buyerStored, offer).stored
    sellerStored = applyVerifiedEvent(sellerStored, offer).stored

    const accept = makeLocalEvent(
      sellerStored,
      sessionFor(sellerTrade),
      'seller',
      'trade.accept',
      { sellerArkPk: sellerParty.pubkey, sellerLud16: 'seller@wallet.com' },
      ACCEPT_AT,
    )
    expect(accept.envelope.body.acceptedAt).toBe(ACCEPT_AT)
    sellerStored = applyVerifiedEvent(sellerStored, accept).stored

    const delayedAccept = { ...accept, createdAt: ACCEPT_AT + RECEIPT_SKEW_SEC }
    buyerStored = applyVerifiedEvent(buyerStored, delayedAccept).stored

    expect(sellerStored.trade.acceptedAt).toBe(ACCEPT_AT)
    expect(buyerStored.trade.acceptedAt).toBe(ACCEPT_AT)
    expect(agreedTradeTimeoutAt(sellerStored)).toBe(agreedTradeTimeoutAt(buyerStored))

    const wrap = wrapTradePayloadWithSecret(sellerTrade.secret, buyerTrade.pubkey, accept.envelope, ACCEPT_AT)
    const unwrapped = unwrapTradePayloadWithSecret(wrap, buyerTrade.secret)
    expect(unwrapped.rumor.created_at).toBe(ACCEPT_AT)

    const sellerScript = walletVtxoScript({
      ownerPubkey: sellerParty.pubkey,
      serverPubkey,
      exitDelay,
    })
    const buyerScript = walletVtxoScript({
      ownerPubkey: buyerParty.pubkey,
      serverPubkey,
      exitDelay,
    })
    const sellerPrev = syntheticPrevout(sellerScript.pkScript, 1_400)
    const buyerPrev = syntheticPrevout(buyerScript.pkScript, 2_500)
    const buyerShare = fundingShareBody({
      role: 'buyer',
      pubkey: buyerParty.pubkey,
      address: buyerAddress,
      amountSats: 2_000,
      coins: [
        serializeFundingCoin({
          txid: buyerPrev.id,
          vout: 0,
          value: 2_500,
          tapLeafScript: buyerScript.forfeit(),
          tapTree: buyerScript.encode(),
        }),
      ],
    })
    const sellerShare = fundingShareBody({
      role: 'seller',
      pubkey: sellerParty.pubkey,
      address: sellerAddress,
      amountSats: 1_000,
      coins: [
        serializeFundingCoin({
          txid: sellerPrev.id,
          vout: 0,
          value: 1_400,
          tapLeafScript: sellerScript.forfeit(),
          tapTree: sellerScript.encode(),
        }),
      ],
    })
    buyerStored = applyLocalAction(buyerStored, sessionFor(buyerTrade), 'buyer', 'trade.fund_psbt', buyerShare).stored
    sellerStored = applyLocalAction(sellerStored, sessionFor(sellerTrade), 'seller', 'trade.fund_psbt', sellerShare).stored
    buyerStored = applyVerifiedEvent(buyerStored, sellerStored.events!.at(-1)!).stored
    sellerStored = applyVerifiedEvent(sellerStored, buyerStored.events!.find((event) => event.envelope.type === 'trade.fund_psbt')!).stored

    const timeoutAt = agreedTradeTimeoutAt(buyerStored)!
    const buyerContext = await buildLiveEscrowContext({
      stored: buyerStored,
      timeoutAt,
      network: 'bitcoin',
      operator: info,
    })
    const sellerContext = await buildLiveEscrowContext({
      stored: sellerStored,
      timeoutAt: agreedTradeTimeoutAt(sellerStored)!,
      network: 'bitcoin',
      operator: info,
    })
    expect(buyerContext.escrow.address).toBe(sellerContext.escrow.address)
    expect(buyerContext.timeoutAt).toBe(sellerContext.timeoutAt)

    const buyerBuilt = buildLiveFundingTx(buyerContext)
    const sellerBuilt = buildLiveFundingTx(sellerContext)
    const buyerSigned = await signLiveFundingShare({
      built: buyerBuilt,
      role: 'buyer',
      secretHex: buyerParty.secretHex,
      sellerInputCount: 1,
      buyerInputCount: 1,
    })
    const sellerSigned = await signLiveFundingShare({
      built: sellerBuilt,
      role: 'seller',
      secretHex: sellerParty.secretHex,
      sellerInputCount: 1,
      buyerInputCount: 1,
    })
    const merged = mergeLiveFundingSignatures({
      built: buyerBuilt,
      buyer: buyerSigned,
      seller: sellerSigned,
    })
    expect(merged.arkTxPsbt.length).toBeGreaterThan(0)
  })

  it('recovers a missed fund_finalize through resync and delivery_info with no termsHash mismatch', () => {
    let { buyer, seller } = practicePair()
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.offer', offerBodyFor(buyer, null)).stored
    seller = applyVerifiedEvent(seller, buyer.events!.at(-1)!).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.accept', {}).stored
    buyer = applyVerifiedEvent(buyer, seller.events!.at(-1)!).stored
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: buyer.trade.payoff.buyerLock }).stored
    seller = applyVerifiedEvent(seller, buyer.events!.at(-1)!).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: seller.trade.payoff.sellerBond }).stored
    buyer = applyVerifiedEvent(buyer, seller.events!.at(-1)!).stored

    expect(buyer.trade.stage).toBe('boarded')
    expect(seller.trade.stage).toBe('boarded')
    const openHash = computeTermsHash(termsFromListing(buyer.trade.listing, 0))
    expect(buyer.trade.termsHash).toBe(openHash)
    expect(seller.trade.termsHash).toBe(openHash)

    const timeoutAt = agreedTradeTimeoutAt(buyer)!
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_finalize', {
      timeoutAt,
      fundingTxid: 'd7cf48744fbcaf5d9a47a0c87a697338a61d44c3412e9f86f7c070678a69576a',
    }).stored
    expect(buyer.trade.stage).toBe('locked')
    expect(buyer.trade.termsHash).toBe(openHash)

    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    const missedFinalize = buyer.events!.find((event) => event.envelope.type === 'trade.fund_finalize')!
    const delivery = buyer.events!.at(-1)!

    const resync = makeLocalEvent(seller, null, 'seller', 'trade.resync', { missingFrom: missedFinalize.envelope.seq })
    const resyncApplied = applyVerifiedEvent(seller, resync)
    expect(resyncApplied.stored.trade.log.join('\n')).not.toMatch(/termsHash mismatch/)
    seller = resyncApplied.stored

    const deliveryTooSoon = applyVerifiedEvent(seller, delivery)
    expect(deliveryTooSoon.stored.trade.log.join('\n')).not.toMatch(/termsHash mismatch/)

    seller = applyVerifiedEvent(seller, missedFinalize).stored
    expect(seller.trade.stage).toBe('locked')
    expect(seller.trade.termsHash).toBe(openHash)
    expect(seller.trade.timeoutAt).toBe(timeoutAt)

    seller = applyVerifiedEvent(seller, delivery).stored
    expect(seller.trade.deliveryReady).toBe(true)
    expect(seller.trade.log.join('\n')).not.toMatch(/termsHash mismatch/)
    expect(seller.trade.stage).toBe('locked')
  })

  it('does not describe a boarded uncommitted trade as locked in 2-of-2 escrow', () => {
    let { buyer } = practicePair()
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.offer', offerBodyFor(buyer, null)).stored
    buyer = applyLocalAction(buyer, null, 'seller', 'trade.accept', {}).stored
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    buyer = applyLocalAction(buyer, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored

    expect(buyer.trade.stage).toBe('boarded')
    expect(tradeEscrowCommitted(buyer.trade)).toBe(false)
    expect(tradeMilestones(buyer.trade).find((item) => item.id === 'locked')?.status).toBe('active')
    expect(chatLedgerEvents(buyer.trade).some((item) => /Both deposits locked/.test(item.label))).toBe(false)
    expect(chatLedgerEvents(buyer.trade).some((item) => /in 2-of-2 escrow/.test(item.label))).toBe(false)
    expect(chatLedgerEvents(buyer.trade).some((item) => /combining 2-of-2 escrow funding/.test(item.label))).toBe(true)
  })
})
