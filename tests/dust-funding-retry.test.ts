import { describe, expect, it } from 'vitest'
import { selectCoveringCoins, type FundingCoin } from '../src/ark/funding'
import {
  currentFundingAttemptId,
  fundingShareBody,
  latestFundingShare,
  nextFundingAttemptId,
} from '../src/ark/liveEscrow'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import type { StoredTrade } from '../src/types'

function coin(txid: string, value: number): FundingCoin {
  return { txid, vout: 0, value, tapLeafScript: {} as never, tapTree: new Uint8Array() }
}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function acceptedTrade(): StoredTrade {
  const listing = sampleListings()[0]
  const buyer = keys()
  const seller = keys()
  let stored = createOfferTrade({
    listing: { ...listing, pubkey: seller.pubkey, tradePubkey: seller.pubkey },
    tradeId: 'trade-dust-retry',
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: seller.pubkey,
      buyerTradeSecret: buyer.secret,
      sellerTradeSecret: seller.secret,
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored
  return stored
}

describe('dust-aware coin selection', () => {
  it('adds another VTXO so leftover change is at least the operator dust threshold', () => {
    const selected = selectCoveringCoins([coin('a', 700), coin('b', 500), coin('c', 400)], 1_000, 330)
    expect(selected.map((item) => item.value).sort((left, right) => right - left)).toEqual([700, 500, 400])
    expect(selected.reduce((sum, item) => sum + item.value, 0) - 1_000).toBe(600)
  })

  it('accepts an exact match with zero change', () => {
    const selected = selectCoveringCoins([coin('a', 700), coin('b', 300), coin('c', 400)], 1_000, 330)
    expect(selected.reduce((sum, item) => sum + item.value, 0)).toBe(1_000)
  })

  it('fails early when the only leftover change would be dust', () => {
    expect(() => selectCoveringCoins([coin('a', 700), coin('b', 500)], 1_000, 330)).toThrow(
      /dust change below the operator dust threshold of 330/,
    )
  })
})

describe('stale funding share invalidation', () => {
  it('keeps the highest fundingAttemptId and ignores earlier signed shares after a retry', () => {
    let stored = acceptedTrade()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', {
      ...fundingShareBody({
        role: 'buyer',
        pubkey: stored.actors.buyerArkPk,
        address: 'tark1buyer',
        amountSats: stored.trade.payoff.buyerLock,
        coins: [{ txid: 'old', vout: 0, value: 700, tapLeafScript: {}, tapTreeHex: '' }],
        signedArkTxPsbt: 'cHNidP8BAFU=',
        fundingAttemptId: 0,
      }),
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', {
      ...fundingShareBody({
        role: 'seller',
        pubkey: stored.actors.sellerArkPk,
        address: 'tark1seller',
        amountSats: stored.trade.payoff.sellerBond,
        coins: [{ txid: 'sold', vout: 0, value: 500, tapLeafScript: {}, tapTreeHex: '' }],
        signedArkTxPsbt: 'cHNidP8BAFU=',
        fundingAttemptId: 0,
      }),
    }).stored
    expect(latestFundingShare(stored, 'buyer')?.coins[0]?.txid).toBe('old')

    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', {
      ...fundingShareBody({
        role: 'buyer',
        pubkey: stored.actors.buyerArkPk,
        address: 'tark1buyer',
        amountSats: stored.trade.payoff.buyerLock,
        coins: [{ txid: 'fresh', vout: 0, value: 1_600, tapLeafScript: {}, tapTreeHex: '' }],
        fundingAttemptId: nextFundingAttemptId(stored),
      }),
    }).stored

    const latest = latestFundingShare(stored, 'buyer')
    expect(latest?.fundingAttemptId).toBe(1)
    expect(latest?.coins[0]?.txid).toBe('fresh')
    expect(latest?.signedArkTxPsbt).toBeUndefined()
    expect(currentFundingAttemptId(stored)).toBe(1)
    expect(latestFundingShare(stored, 'seller')?.signedArkTxPsbt).toBe('cHNidP8BAFU=')
  })
})
