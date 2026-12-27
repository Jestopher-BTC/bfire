import { describe, expect, it, vi } from 'vitest'
import {
  ArkAddress,
  SingleKey,
  Transaction,
  networks,
  toXOnly,
} from '@arkade-os/sdk'
import {
  decodePsbt,
  encodePsbt,
  extractDuplicatedOffchainTxid,
  submitSignedOffchainTx,
  type SignedOffchainTx,
} from '../src/ark/offchain'
import { buildCooperativeSettleTx, coSignSettleTx, submitSettleTx } from '../src/ark/settle'
import { acceptSettlement, proposeSettlement } from '../src/ark/settlement'
import { markTradeSettled } from '../src/protocol/liveSettlement'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import {
  buildMadEscrowVtxo,
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
} from '../src/ark/madVtxo'
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { StoredTrade } from '../src/types'

const INCIDENT_TXID = '9a4a882c552d9fe34701b109b88acbf462c0410bad1edc6946e844afb3c36d43'
const INCIDENT_ERROR = `INVALID_ARK_PSBT (1): duplicated offchain tx ${INCIDENT_TXID}`
const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const TOTAL = PRICE + 2 * BOND

function dummyCheckpoint(): Transaction {
  const tx = new Transaction()
  tx.addOutput({ script: new Uint8Array([0x51]), amount: 1_000n })
  return tx
}

function signedFromCheckpoints(checkpoints: Transaction[], arkTx = dummyCheckpoint()): SignedOffchainTx {
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return { identity, pubkey: bytesToHex(await identity.xOnlyPublicKey()) }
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
    tradeId: 'trade_e22e3e84a74e8113',
    session: null,
    demo: false,
    userRole: 'seller',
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

describe('extractDuplicatedOffchainTxid', () => {
  it('parses the live Arkade INVALID_ARK_PSBT duplicate error', () => {
    expect(extractDuplicatedOffchainTxid(new Error(INCIDENT_ERROR))).toBe(INCIDENT_TXID)
    expect(extractDuplicatedOffchainTxid(INCIDENT_ERROR)).toBe(INCIDENT_TXID)
  })

  it('parses the SDK ArkError message and wrapped submit failures', () => {
    const arkError = new Error(`duplicated offchain tx ${INCIDENT_TXID}`)
    arkError.name = 'INVALID_ARK_PSBT'
    expect(extractDuplicatedOffchainTxid(arkError)).toBe(INCIDENT_TXID)
    expect(
      extractDuplicatedOffchainTxid(
        new Error(`Failed to submit virtual transaction: ${INCIDENT_ERROR}`),
      ),
    ).toBe(INCIDENT_TXID)
    expect(extractDuplicatedOffchainTxid(new Error(INCIDENT_ERROR.toUpperCase()))).toBe(INCIDENT_TXID)
  })

  it('returns null for unrelated errors and malformed txids', () => {
    expect(extractDuplicatedOffchainTxid(new Error('INVALID_ARK_PSBT (1): invalid signature'))).toBeNull()
    expect(extractDuplicatedOffchainTxid(new Error('INVALID_VTXO_SCRIPT'))).toBeNull()
    expect(extractDuplicatedOffchainTxid(new Error('duplicated offchain tx'))).toBeNull()
    expect(
      extractDuplicatedOffchainTxid(
        new Error('INVALID_ARK_PSBT (1): duplicated offchain tx 9a4a882c552d9fe34701b109b88acbf462c0410bad1edc6946e844afb3c36d4'),
      ),
    ).toBeNull()
    expect(
      extractDuplicatedOffchainTxid(
        new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${INCIDENT_TXID}ff`),
      ),
    ).toBeNull()
    expect(
      extractDuplicatedOffchainTxid(
        new Error('INVALID_ARK_PSBT (1): duplicated offchain tx zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'),
      ),
    ).toBeNull()
    expect(extractDuplicatedOffchainTxid(null)).toBeNull()
  })
})

describe('submitSignedOffchainTx duplicate recovery', () => {
  it('returns the duplicated txid and still finalizes when submitTx reports a matching duplicate', async () => {
    const checkpoint = dummyCheckpoint()
    const signed = signedFromCheckpoints([checkpoint])
    const txid = signed.arkTx.id
    const provider = {
      submitTx: vi.fn(async () => {
        throw new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${txid}`)
      }),
      finalizeTx: vi.fn(async () => undefined),
    }

    await expect(submitSignedOffchainTx({ provider, signed })).resolves.toBe(txid)
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx).toHaveBeenCalledWith(txid, [expect.any(String)])
  })

  it('treats already-finalized and duplicated finalizeTx responses as success after a duplicate submit', async () => {
    const checkpoint = dummyCheckpoint()
    const signed = signedFromCheckpoints([checkpoint])
    const txid = signed.arkTx.id

    const alreadyFinalized = {
      submitTx: vi.fn(async () => {
        throw new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${txid}`)
      }),
      finalizeTx: vi.fn(async () => {
        throw new Error('Failed to finalize offchain transaction: offchain tx already finalized')
      }),
    }
    await expect(submitSignedOffchainTx({ provider: alreadyFinalized, signed })).resolves.toBe(txid)

    const duplicatedFinalize = {
      submitTx: vi.fn(async () => {
        throw new Error(`duplicated offchain tx ${txid}`)
      }),
      finalizeTx: vi.fn(async () => {
        throw new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${txid}`)
      }),
    }
    await expect(submitSignedOffchainTx({ provider: duplicatedFinalize, signed })).resolves.toBe(txid)
  })

  it('does not treat a duplicate of a different txid as success', async () => {
    const signed = signedFromCheckpoints([dummyCheckpoint()])
    const provider = {
      submitTx: vi.fn(async () => {
        throw new Error(INCIDENT_ERROR)
      }),
      finalizeTx: vi.fn(async () => undefined),
    }

    await expect(submitSignedOffchainTx({ provider, signed })).rejects.toThrow(/duplicated offchain tx/)
    expect(provider.finalizeTx).not.toHaveBeenCalled()
  })

  it('still fails unrelated INVALID_ARK_PSBT errors', async () => {
    const signed = signedFromCheckpoints([dummyCheckpoint()])
    const provider = {
      submitTx: vi.fn(async () => {
        throw new Error('INVALID_ARK_PSBT (1): invalid signature')
      }),
      finalizeTx: vi.fn(async () => undefined),
    }

    await expect(submitSignedOffchainTx({ provider, signed })).rejects.toThrow(/invalid signature/)
    expect(provider.finalizeTx).not.toHaveBeenCalled()
  })
})

describe('cooperative settlement recovers from a duplicated offchain tx', () => {
  it('records the settlement txid and closes the trade after a dropped submitTx response', async () => {
    const info = await readLiveOperator('mutinynet')
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const exitDelay = exitDelayFromOperator(info)
    const buyer = await party('11')
    const seller = await party('22')
    const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
    const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks.mutinynet.hrp).encode()
    const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks.mutinynet.hrp).encode()
    const forfeitAddress = new ArkAddress(operator, hexToBytes('33'.repeat(32)), networks.mutinynet.hrp).encode()
    const escrow = await buildMadEscrowVtxo({
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      serverPubkey,
      timeoutAt: TIMEOUT_AT,
      exitDelay,
      forfeitDestination: forfeitAddress,
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      network: 'mutinynet',
    })
    const prev = new Transaction()
    prev.addOutput({ script: escrow.pkScript, amount: BigInt(TOTAL) })
    const built = await buildCooperativeSettleTx({
      action: 'close',
      escrow,
      coin: { txid: prev.id, vout: 0, value: TOTAL },
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      operator: info,
    })
    const signed = await coSignSettleTx(built, buyer.identity, seller.identity)
    const txid = signed.arkTx.id
    const stored = {
      ...liveStoredTrade(forfeitAddress),
      trade: {
        ...liveStoredTrade(forfeitAddress).trade,
        stage: 'handoff' as const,
        buyerBoarded: true,
        sellerBoarded: true,
        timeoutAt: TIMEOUT_AT,
      },
    }
    expect(stored.trade.stage).toBe('handoff')
    expect(stored.trade.settleArkTxid).toBeUndefined()

    const provider = {
      submitTx: vi.fn(async () => {
        throw new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${txid}`)
      }),
      finalizeTx: vi.fn(async () => {
        throw new Error('Failed to finalize offchain transaction: offchain tx already finalized')
      }),
    }

    const arkTxid = await submitSettleTx({
      signed,
      operatorUrl: 'https://mutinynet.arkade.sh',
      provider,
    })
    expect(arkTxid).toBe(txid)

    const settled = markTradeSettled(stored, 'close', arkTxid)
    expect(settled.trade.stage).toBe('closed')
    expect(settled.trade.settleArkTxid).toBe(txid)
    expect(settled.settlement?.status).toBe('submitted')
  })

  it('lets acceptSettlement recover a close after Arkade reports the same tx as duplicated', async () => {
    const info = await readLiveOperator('mutinynet')
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const exitDelay = exitDelayFromOperator(info)
    const buyer = await party('11')
    const seller = await party('22')
    const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
    const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks.mutinynet.hrp).encode()
    const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks.mutinynet.hrp).encode()
    const forfeitAddress = new ArkAddress(operator, hexToBytes('33'.repeat(32)), networks.mutinynet.hrp).encode()
    const escrow = await buildMadEscrowVtxo({
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      serverPubkey,
      timeoutAt: TIMEOUT_AT,
      exitDelay,
      forfeitDestination: forfeitAddress,
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      network: 'mutinynet',
    })
    const prev = new Transaction()
    prev.addOutput({ script: escrow.pkScript, amount: BigInt(TOTAL) })
    const ctx = {
      tradeId: 'trade_e22e3e84a74e8113',
      network: 'mutinynet' as const,
      operator: info,
      escrow,
      coin: { txid: prev.id, vout: 0, value: TOTAL, sourceTx: prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
    }
    const proposal = await proposeSettlement({
      ctx,
      action: 'close',
      initiatorRole: 'buyer',
      identity: buyer.identity,
    })

    let submittedTxid = ''
    const firstAttempt = {
      submitTx: vi.fn(async (arkTxPsbt: string) => {
        submittedTxid = decodePsbt(arkTxPsbt).id
        throw new Error('arkade request failed')
      }),
      finalizeTx: vi.fn(async () => undefined),
    }
    await expect(
      acceptSettlement({
        ctx,
        proposal,
        identity: seller.identity,
        bondRatio: BOND / PRICE,
        provider: firstAttempt,
      }),
    ).rejects.toThrow(/arkade request failed/)
    expect(submittedTxid).toMatch(/^[0-9a-f]{64}$/)

    const retry = {
      submitTx: vi.fn(async () => {
        throw new Error(`INVALID_ARK_PSBT (1): duplicated offchain tx ${submittedTxid}`)
      }),
      finalizeTx: vi.fn(async () => {
        throw new Error('Failed to finalize offchain transaction: offchain tx already finalized')
      }),
    }
    const accepted = await acceptSettlement({
      ctx,
      proposal,
      identity: seller.identity,
      bondRatio: BOND / PRICE,
      provider: retry,
    })
    expect(accepted.arkTxid).toBe(submittedTxid)
    expect(accepted.complete.arkTxid).toBe(submittedTxid)
    expect(accepted.complete.type).toBe('complete')

    const stored = liveStoredTrade(forfeitAddress)
    stored.trade.stage = 'handoff'
    const closed = markTradeSettled(stored, 'close', accepted.arkTxid)
    expect(closed.trade.stage).toBe('closed')
    expect(closed.trade.settleArkTxid).toBe(submittedTxid)
  })

  it('keeps acceptSettlement failing on unrelated INVALID_ARK_PSBT errors', async () => {
    const info = await readLiveOperator('mutinynet')
    const serverPubkey = operatorXOnlyHex(info.signerPubkey)
    const exitDelay = exitDelayFromOperator(info)
    const buyer = await party('11')
    const seller = await party('22')
    const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
    const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks.mutinynet.hrp).encode()
    const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks.mutinynet.hrp).encode()
    const forfeitAddress = new ArkAddress(operator, hexToBytes('33'.repeat(32)), networks.mutinynet.hrp).encode()
    const escrow = await buildMadEscrowVtxo({
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      serverPubkey,
      timeoutAt: TIMEOUT_AT,
      exitDelay,
      forfeitDestination: forfeitAddress,
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
      network: 'mutinynet',
    })
    const prev = new Transaction()
    prev.addOutput({ script: escrow.pkScript, amount: BigInt(TOTAL) })
    const ctx = {
      tradeId: 'trade_e22e3e84a74e8113',
      network: 'mutinynet' as const,
      operator: info,
      escrow,
      coin: { txid: prev.id, vout: 0, value: TOTAL, sourceTx: prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress,
      sellerAddress,
    }
    const proposal = await proposeSettlement({
      ctx,
      action: 'close',
      initiatorRole: 'buyer',
      identity: buyer.identity,
    })
    const failed = {
      submitTx: vi.fn(async () => {
        throw new Error('INVALID_ARK_PSBT (1): invalid signature')
      }),
      finalizeTx: vi.fn(async () => undefined),
    }
    await expect(
      acceptSettlement({
        ctx,
        proposal,
        identity: seller.identity,
        bondRatio: BOND / PRICE,
        provider: failed,
      }),
    ).rejects.toThrow(/invalid signature/)
    expect(failed.finalizeTx).not.toHaveBeenCalled()
  })
})
