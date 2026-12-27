import { SingleKey, Transaction, type OperatorInfo } from '@arkade-os/sdk'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../../src/lib/bytes'
import { fundingShareBody, serializeFundingCoin } from '../../src/ark/liveEscrow'
import {
  buildLiveEscrowContext,
  buildLiveFundingTx,
  liveFundingFinalizeBody,
  mergeLiveFundingSignatures,
  signLiveFundingShare,
  type LiveEscrowContext,
} from '../../src/ark/liveTrade'
import {
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
  walletVtxoAddress,
  walletVtxoScript,
} from '../../src/ark/madVtxo'
import { BFIRE_MAINTAINERS_FORFEIT_ARK } from '../../src/protocol/constants'
import { agreedTradeTimeoutAt, applyLocalAction, createOfferTrade, offerBodyFor } from '../../src/protocol/tradeRuntime'
import { sampleListings } from '../../src/sandbox/samples'
import type { Listing, Role, Session, StoredTrade } from '../../src/types'

export const PRICE = 10_000
export const BOND = 10_000

async function actor(lud16: string): Promise<Session> {
  const main = generateSecretKey()
  const trade = generateSecretKey()
  const ark = bytesToHex(generateSecretKey())
  return {
    method: 'local',
    pubkey: getPublicKey(main),
    npub: 'npub1test',
    secretHex: bytesToHex(main),
    lud16,
    arkSecretHex: ark,
    arkPubkey: bytesToHex(await SingleKey.fromHex(ark).xOnlyPublicKey()),
    tradeSecretHex: bytesToHex(trade),
    tradePubkey: getPublicKey(trade),
    vaultUnlocked: true,
  }
}

export interface LockedLiveTrade {
  buyer: Session
  seller: Session
  listing: Listing
  operator: OperatorInfo
  context: LiveEscrowContext
  fundingTx: Transaction
  fundingTxid: string
  /** The shared event history as each side stores it. */
  stored: (role: Role) => StoredTrade
}

/** Real scripts, real signatures, no network: a live mainnet-shaped trade with both deposits locked. */
export async function lockedLiveTrade(options: {
  tradeId?: string
  shipped?: boolean
  listing?: Partial<Listing>
} = {}): Promise<LockedLiveTrade> {
  const operator = await readLiveOperator('bitcoin')
  const serverPubkey = operatorXOnlyHex(operator.signerPubkey)
  const exitDelay = exitDelayFromOperator(operator)
  const buyer = await actor('buyer@wallet.com')
  const seller = await actor('seller@wallet.com')
  const listing: Listing = {
    ...sampleListings()[0]!,
    pubkey: seller.pubkey,
    tradePubkey: seller.tradePubkey,
    sample: false,
    priceSats: PRICE,
    bondRatio: 1,
    timeoutSec: 48 * 60 * 60,
    forfeit: BFIRE_MAINTAINERS_FORFEIT_ARK,
    forfeitAddress: BFIRE_MAINTAINERS_FORFEIT_ARK,
    ...options.listing,
  }
  let shared = createOfferTrade({
    listing,
    tradeId: options.tradeId ?? 'trade_locked_live',
    session: buyer,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: buyer.arkPubkey,
      sellerArkPk: seller.arkPubkey,
      buyerTradePubkey: buyer.tradePubkey,
      sellerTradePubkey: seller.tradePubkey,
    },
    buyerLud16: buyer.lud16,
    sellerLud16: seller.lud16,
  })
  const act = (role: Role, type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => {
    shared = applyLocalAction(shared, role === 'buyer' ? buyer : seller, role, type, body).stored
  }
  act('buyer', 'trade.offer', offerBodyFor(shared, buyer))
  act('seller', 'trade.accept', { sellerArkPk: seller.arkPubkey, sellerLud16: seller.lud16 })

  const share = (role: Role) => {
    const session = role === 'buyer' ? buyer : seller
    const amountSats = role === 'buyer' ? shared.trade.payoff.buyerLock : shared.trade.payoff.sellerBond
    const owner = { ownerPubkey: session.arkPubkey, serverPubkey, exitDelay }
    const script = walletVtxoScript(owner)
    const prev = new Transaction()
    prev.addOutput({ script: script.pkScript, amount: BigInt(amountSats) })
    return {
      role,
      pubkey: session.arkPubkey,
      address: walletVtxoAddress({ ...owner, network: 'bitcoin' }),
      amountSats,
      coins: [
        serializeFundingCoin({
          txid: prev.id,
          vout: 0,
          value: amountSats,
          tapLeafScript: script.forfeit(),
          tapTree: script.encode(),
        }),
      ],
    }
  }
  act('buyer', 'trade.fund_psbt', fundingShareBody(share('buyer')))
  act('seller', 'trade.fund_psbt', fundingShareBody(share('seller')))

  const context = await buildLiveEscrowContext({
    stored: shared,
    timeoutAt: agreedTradeTimeoutAt(shared)!,
    network: 'bitcoin',
    operator,
  })
  const built = buildLiveFundingTx(context)
  const sign = (role: Role) =>
    signLiveFundingShare({
      built,
      role,
      secretHex: role === 'buyer' ? buyer.arkSecretHex : seller.arkSecretHex,
      sellerInputCount: 1,
      buyerInputCount: 1,
    })
  const merged = mergeLiveFundingSignatures({ built, buyer: await sign('buyer'), seller: await sign('seller') })
  const fundingTxid = merged.arkTx.id
  act('buyer', 'trade.fund_finalize', liveFundingFinalizeBody({ context, fundingTxid }))
  if (options.shipped) act('seller', 'trade.fulfill', { mode: 'ship', details: 'Tracking 123' })

  return {
    buyer,
    seller,
    listing,
    operator,
    context,
    fundingTx: merged.arkTx,
    fundingTxid,
    stored: (role) => ({ ...shared, userRole: role }),
  }
}
