import {
  ArkAddress,
  DefaultVtxo,
  InMemoryContractRepository,
  InMemoryWalletRepository,
  SingleKey,
  Transaction,
  Wallet,
  timelockToSequence,
} from '@arkade-os/sdk'
import { describe, expect, it, vi } from 'vitest'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import { buildAtomicFundingTx } from '../src/ark/funding'
import {
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
  walletVtxoAddress,
  walletVtxoScript,
} from '../src/ark/madVtxo'
import { buildMadEscrowVtxo } from '../src/ark/madVtxo'
import { acceptSettlement, proposeSettlement } from '../src/ark/settlement'
import { countTapScriptSigs, decodePsbt } from '../src/ark/offchain'
import { wrapSettlementPayloadWithSecret, unwrapSettlementPayloadWithSecret } from '../src/nostr/messages'
import { markTradeSettled } from '../src/protocol/liveSettlement'
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { StoredTrade } from '../src/types'
import type { SettlementContext } from '../src/ark/settlement'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const TOTAL = PRICE + 2 * BOND

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return { identity, pubkey: bytesToHex(await identity.xOnlyPublicKey()), secretHex: secretByte.repeat(32) }
}

async function openMutinynetWallet(secretHex: string) {
  return Wallet.create({
    identity: SingleKey.fromHex(secretHex),
    service: { operatorUrl: 'https://mutinynet.arkade.sh' },
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
    },
    settlementConfig: false,
  })
}

function mockProvider(txid = 'ark-settle-txid') {
  return {
    submitTx: vi.fn(async () => ({
      arkTxid: txid,
      finalArkTx: 'final',
      signedCheckpointTxs: [] as string[],
    })),
    finalizeTx: vi.fn(async () => undefined),
  }
}

function liveStoredTrade(forfeitAddress: string): StoredTrade {
  const listing = {
    ...sampleListings()[0],
    priceSats: PRICE,
    bondRatio: BOND / PRICE,
    forfeit: forfeitAddress,
    forfeitAddress,
  }
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_settle_live',
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '11'.repeat(32),
      sellerArkSecret: '22'.repeat(32),
      buyerArkPk: '',
      sellerArkPk: '',
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
      buyerTradeSecret: bytesToHex(buyer),
      sellerTradeSecret: bytesToHex(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

describe('Mutinynet exit delay matches DefaultVtxo.Script', () => {
  it('decodes operator unilateralExitDelay 2048 as 2048 seconds and sequence 4194308', async () => {
    const info = await readLiveOperator('mutinynet')
    expect(String(info.unilateralExitDelay)).toBe('2048')
    const delay = exitDelayFromOperator(info)
    expect(delay).toEqual({ type: 'seconds', value: 2048n })
    expect(timelockToSequence(delay)).toBe(4194308)

    const buyer = await party('11')
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const script = walletVtxoScript({
      ownerPubkey: buyer.pubkey,
      serverPubkey,
      exitDelay: delay,
    })
    expect(script.options.csvTimelock).toEqual({ type: 'seconds', value: 2048n })
    const rebuilt = new DefaultVtxo.Script({
      pubKey: hexToBytes(buyer.pubkey),
      serverPubKey: hexToBytes(serverPubkey),
      csvTimelock: delay,
    })
    expect(bytesToHex(script.pkScript)).toBe(bytesToHex(rebuilt.pkScript))
    expect(timelockToSequence(rebuilt.options.csvTimelock)).toBe(4194308)
  })

  it('pays funding change to each wallet getAddress() pkScript byte-for-byte', async () => {
    const info = await readLiveOperator('mutinynet')
    const delay = exitDelayFromOperator(info)
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const buyerWallet = await openMutinynetWallet('11'.repeat(32))
    const sellerWallet = await openMutinynetWallet('22'.repeat(32))
    try {
      const buyerAddress = await buyerWallet.getAddress()
      const sellerAddress = await sellerWallet.getAddress()
      const buyerPk = ArkAddress.decode(buyerAddress).pkScript
      const sellerPk = ArkAddress.decode(sellerAddress).pkScript
      expect(bytesToHex(buyerPk)).toBe(
        bytesToHex(
          walletVtxoScript({
            ownerPubkey: bytesToHex(await SingleKey.fromHex('11'.repeat(32)).xOnlyPublicKey()),
            serverPubkey,
            exitDelay: delay,
          }).pkScript,
        ),
      )

      const buyer = await party('11')
      const seller = await party('22')
      const forfeitAddress = walletVtxoAddress({
        ownerPubkey: '33'.repeat(32),
        serverPubkey,
        exitDelay: delay,
        network: 'mutinynet',
      })
      const escrow = await buildMadEscrowVtxo({
        buyerPubkey: buyer.pubkey,
        sellerPubkey: seller.pubkey,
        serverPubkey,
        timeoutAt: TIMEOUT_AT,
        exitDelay: delay,
        forfeitDestination: forfeitAddress,
        priceSats: PRICE,
        bondSats: BOND,
        buyerAddress,
        sellerAddress,
        network: 'mutinynet',
      })
      expect(escrow.exitDelay).toEqual({ type: 'seconds', value: 2048n })

      const sellerScript = walletVtxoScript({
        ownerPubkey: seller.pubkey,
        serverPubkey,
        exitDelay: delay,
      })
      const buyerScript = walletVtxoScript({
        ownerPubkey: buyer.pubkey,
        serverPubkey,
        exitDelay: delay,
      })
      const sellerPrev = new Transaction()
      sellerPrev.addOutput({ script: sellerPk, amount: BigInt(BOND + 400) })
      const buyerPrev = new Transaction()
      buyerPrev.addOutput({ script: buyerPk, amount: BigInt(PRICE + BOND + 500) })

      const built = buildAtomicFundingTx({
        escrow,
        seller: {
          role: 'seller',
          pubkey: seller.pubkey,
          address: sellerAddress,
          pkScript: sellerPk,
          amountSats: BOND,
          coins: [
            {
              txid: sellerPrev.id,
              vout: 0,
              value: BOND + 400,
              tapLeafScript: sellerScript.forfeit(),
              tapTree: sellerScript.encode(),
            },
          ],
        },
        buyer: {
          role: 'buyer',
          pubkey: buyer.pubkey,
          address: buyerAddress,
          pkScript: buyerPk,
          amountSats: PRICE + BOND,
          coins: [
            {
              txid: buyerPrev.id,
              vout: 0,
              value: PRICE + BOND + 500,
              tapLeafScript: buyerScript.forfeit(),
              tapTree: buyerScript.encode(),
            },
          ],
        },
        priceSats: PRICE,
        bondSats: BOND,
        exitDelay: delay,
        operator: info,
      })

      const sellerChange = built.unsigned.arkTx.getOutput(1)
      const buyerChange = built.unsigned.arkTx.getOutput(2)
      expect(built.sellerChange).toBe(400)
      expect(built.buyerChange).toBe(500)
      expect(bytesToHex(sellerChange!.script!)).toBe(bytesToHex(sellerPk))
      expect(bytesToHex(buyerChange!.script!)).toBe(bytesToHex(buyerPk))
      expect(bytesToHex(sellerChange!.script!)).toBe(bytesToHex(ArkAddress.decode(sellerAddress).pkScript))
      expect(bytesToHex(buyerChange!.script!)).toBe(bytesToHex(ArkAddress.decode(buyerAddress).pkScript))
    } finally {
      await buyerWallet.dispose()
      await sellerWallet.dispose()
    }
  })
})

describe('two-device settlement signing and broadcast', () => {
  async function setup() {
    const info = await readLiveOperator('mutinynet')
    const delay = exitDelayFromOperator(info)
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const buyer = await party('11')
    const seller = await party('22')
    const buyerAddress = walletVtxoAddress({
      ownerPubkey: buyer.pubkey,
      serverPubkey,
      exitDelay: delay,
      network: 'mutinynet',
    })
    const sellerAddress = walletVtxoAddress({
      ownerPubkey: seller.pubkey,
      serverPubkey,
      exitDelay: delay,
      network: 'mutinynet',
    })
    const forfeitAddress = walletVtxoAddress({
      ownerPubkey: '33'.repeat(32),
      serverPubkey,
      exitDelay: delay,
      network: 'mutinynet',
    })
    const escrow = await buildMadEscrowVtxo({
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      serverPubkey,
      timeoutAt: TIMEOUT_AT,
      exitDelay: delay,
      forfeitDestination: forfeitAddress,
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      network: 'mutinynet',
    })
    const prev = new Transaction()
    prev.addOutput({ script: escrow.pkScript, amount: BigInt(TOTAL) })
    const ctx: SettlementContext = {
      tradeId: 'trade_settle_live',
      network: 'mutinynet',
      operator: info,
      escrow,
      coin: { txid: prev.id, vout: 0, value: TOTAL, sourceTx: prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      now: TIMEOUT_AT,
    }
    return { info, buyer, seller, ctx, forfeitAddress }
  }

  it('exchanges NIP-44 settlement wraps and closes only after submitSettleTx succeeds', async () => {
    const { buyer, seller, ctx, forfeitAddress } = await setup()
    const stored = {
      ...liveStoredTrade(forfeitAddress),
      trade: {
        ...liveStoredTrade(forfeitAddress).trade,
        stage: 'handoff' as const,
        buyerBoarded: true,
        sellerBoarded: true,
        timeoutAt: TIMEOUT_AT,
        buyerArkPk: buyer.pubkey,
        sellerArkPk: seller.pubkey,
      },
    }

    const proposal = await proposeSettlement({
      ctx,
      action: 'close',
      initiatorRole: 'buyer',
      identity: buyer.identity,
    })
    expect(countTapScriptSigs(decodePsbt(proposal.arkTxPsbt), 0)).toBe(1)

    const buyerTradeSecret = stored.actors.buyerTradeSecret!
    const sellerTradeSecret = stored.actors.sellerTradeSecret!
    const wrap = wrapSettlementPayloadWithSecret(buyerTradeSecret, stored.actors.sellerTradePubkey!, proposal)
    const unwrapped = unwrapSettlementPayloadWithSecret(wrap, sellerTradeSecret)
    expect(unwrapped.payload.outputs).toEqual(proposal.outputs)

    const failed = mockProvider()
    failed.submitTx.mockRejectedValueOnce(new Error('INVALID_VTXO_SCRIPT'))
    await expect(
      acceptSettlement({
        ctx,
        proposal: unwrapped.payload,
        identity: seller.identity,
        bondRatio: BOND / PRICE,
        provider: failed,
      }),
    ).rejects.toThrow(/INVALID_VTXO_SCRIPT/)
    expect(stored.trade.stage).toBe('handoff')
    expect(stored.trade.settleArkTxid).toBeUndefined()

    const provider = mockProvider('close-txid')
    const accepted = await acceptSettlement({
      ctx,
      proposal: unwrapped.payload,
      identity: seller.identity,
      bondRatio: BOND / PRICE,
      provider,
    })
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    expect(accepted.arkTxid).toBe('close-txid')
    expect(countTapScriptSigs(accepted.signed.arkTx, 0)).toBe(2)

    const completeWrap = wrapSettlementPayloadWithSecret(
      sellerTradeSecret,
      stored.actors.buyerTradePubkey!,
      accepted.complete,
    )
    const complete = unwrapSettlementPayloadWithSecret(completeWrap, buyerTradeSecret)
    expect(complete.payload.arkTxid).toBe('close-txid')

    const closed = markTradeSettled(stored, 'close', accepted.arkTxid)
    expect(closed.trade.stage).toBe('closed')
    expect(closed.trade.settleArkTxid).toBe('close-txid')
  })

  it('settles a partial refund across two devices and keeps the trade open if broadcast fails', async () => {
    const { buyer, seller, ctx, forfeitAddress } = await setup()
    const stored = liveStoredTrade(forfeitAddress)
    stored.trade.stage = 'handoff'
    stored.trade.buyerBoarded = true
    stored.trade.sellerBoarded = true
    stored.trade.timeoutAt = TIMEOUT_AT
    stored.trade.splitRequest = {
      from: 'seller',
      buyerSats: 6_000,
      sellerSats: 14_000,
      createdAt: TIMEOUT_AT,
    }

    const partialCtx = { ...ctx, partialDelta: 1_000 }
    const proposal = await proposeSettlement({
      ctx: partialCtx,
      action: 'partial',
      initiatorRole: 'seller',
      identity: seller.identity,
    })
    proposal.buyerSats = 6_000
    proposal.sellerSats = 14_000
    expect(proposal.outputs[0]?.sats).toBe(14_000)
    expect(proposal.outputs[1]?.sats).toBe(6_000)

    const failed = mockProvider()
    failed.submitTx.mockRejectedValueOnce(new Error('operator rejected'))
    await expect(
      acceptSettlement({
        ctx: partialCtx,
        proposal,
        identity: buyer.identity,
        bondRatio: BOND / PRICE,
        provider: failed,
      }),
    ).rejects.toThrow(/operator rejected/)
    expect(stored.trade.stage).toBe('handoff')

    const accepted = await acceptSettlement({
      ctx: partialCtx,
      proposal,
      identity: buyer.identity,
      bondRatio: BOND / PRICE,
      provider: mockProvider('partial-txid'),
    })
    const settled = markTradeSettled(stored, 'partial', accepted.arkTxid)
    expect(settled.trade.stage).toBe('partial')
    expect(settled.trade.settleArkTxid).toBe('partial-txid')
  })

  it('coordinates timeout forfeit over NIP-44 and calls submitTimeoutForfeit before marking forfeit', async () => {
    const { buyer, seller, ctx, forfeitAddress } = await setup()
    const stored = liveStoredTrade(forfeitAddress)
    stored.trade.stage = 'locked'
    stored.trade.buyerBoarded = true
    stored.trade.sellerBoarded = true
    stored.trade.timeoutAt = TIMEOUT_AT

    const proposal = await proposeSettlement({
      ctx,
      action: 'forfeit',
      initiatorRole: 'buyer',
      identity: buyer.identity,
    })
    const wrap = wrapSettlementPayloadWithSecret(
      stored.actors.buyerTradeSecret!,
      stored.actors.sellerTradePubkey!,
      proposal,
    )
    const unwrapped = unwrapSettlementPayloadWithSecret(wrap, stored.actors.sellerTradeSecret!)
    expect(unwrapped.payload.action).toBe('forfeit')
    expect(unwrapped.payload.outputs[0]?.sats).toBe(TOTAL)

    const failed = mockProvider()
    failed.submitTx.mockRejectedValueOnce(new Error('forfeit rejected'))
    await expect(
      acceptSettlement({
        ctx,
        proposal: unwrapped.payload,
        identity: seller.identity,
        bondRatio: BOND / PRICE,
        provider: failed,
      }),
    ).rejects.toThrow(/forfeit rejected/)
    expect(stored.trade.stage).toBe('locked')

    const provider = mockProvider('forfeit-txid')
    const accepted = await acceptSettlement({
      ctx,
      proposal: unwrapped.payload,
      identity: seller.identity,
      bondRatio: BOND / PRICE,
      provider,
    })
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    const forfeited = markTradeSettled(stored, 'forfeit', accepted.arkTxid)
    expect(forfeited.trade.stage).toBe('forfeit')
    expect(forfeited.trade.settleArkTxid).toBe('forfeit-txid')
  })
})
