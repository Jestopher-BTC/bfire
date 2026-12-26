import { ArkAddress, SingleKey, Transaction, networks, toXOnly } from '@arkade-os/sdk'
import { describe, expect, it, vi } from 'vitest'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import { buildTimeoutForfeitTx, submitTimeoutForfeit } from '../src/ark/forfeit'
import {
  decodePsbt,
  encodePsbt,
  submitSignedOffchainTx,
  type SignedOffchainTx,
} from '../src/ark/offchain'
import {
  buildMadEscrowVtxo,
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
} from '../src/ark/madVtxo'
import { buildCooperativeSettleTx, coSignSettleTx, submitSettleTx } from '../src/ark/settle'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const TOTAL = PRICE + 2 * BOND

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return { identity, pubkey: bytesToHex(await identity.xOnlyPublicKey()) }
}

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

async function liveEscrowFixture() {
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
  return { info, buyer, seller, buyerAddress, sellerAddress, forfeitAddress, escrow, prev }
}

describe('submitSignedOffchainTx finalization', () => {
  it('calls finalizeTx with operator-signed checkpoints even when submitTx returns finalArkTx', async () => {
    const unsignedCheckpoint = dummyCheckpoint()
    const operatorCheckpoint = unsignedCheckpoint.clone()
    const signed = signedFromCheckpoints([unsignedCheckpoint])
    const operatorCheckpointPsbt = encodePsbt(operatorCheckpoint)
    const provider = {
      submitTx: vi.fn(async () => ({
        arkTxid: 'forfeit-ark-txid',
        finalArkTx: 'operator-final-ark-tx',
        signedCheckpointTxs: [operatorCheckpointPsbt],
      })),
      finalizeTx: vi.fn(async () => undefined),
    }

    const arkTxid = await submitSignedOffchainTx({ provider, signed })

    expect(arkTxid).toBe('forfeit-ark-txid')
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx).toHaveBeenCalledWith('forfeit-ark-txid', [expect.any(String)])
    const finalizedPsbt = provider.finalizeTx.mock.calls[0]?.[1]?.[0]
    expect(finalizedPsbt).toBeTruthy()
    expect(decodePsbt(finalizedPsbt!).id).toBe(operatorCheckpoint.id)
  })

  it('treats an already-finalized cooperative finalizeTx response as success', async () => {
    const checkpoint = dummyCheckpoint()
    const signed = signedFromCheckpoints([checkpoint])
    const provider = {
      submitTx: vi.fn(async () => ({
        arkTxid: 'settle-ark-txid',
        finalArkTx: 'operator-final-ark-tx',
        signedCheckpointTxs: [encodePsbt(checkpoint)],
      })),
      finalizeTx: vi.fn(async () => {
        throw new Error('Failed to finalize offchain transaction: offchain tx already finalized')
      }),
    }

    await expect(submitSignedOffchainTx({ provider, signed })).resolves.toBe('settle-ark-txid')
    expect(provider.finalizeTx).toHaveBeenCalledTimes(1)
  })
})

describe('timeout forfeit submitTx → finalizeTx', () => {
  it('completes submitTimeoutForfeit by finalizing operator-signed checkpoints after submitTx', async () => {
    const live = await liveEscrowFixture()
    const built = await buildTimeoutForfeitTx({
      escrow: live.escrow,
      coin: { txid: live.prev.id, vout: 0, value: TOTAL, sourceTx: live.prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      operator: live.info,
      now: TIMEOUT_AT,
    })
    const operatorCheckpoints = built.unsigned.checkpoints.map((checkpoint) => encodePsbt(checkpoint))
    const provider = {
      submitTx: vi.fn(async () => ({
        arkTxid: 'timeout-forfeit-txid',
        finalArkTx: encodePsbt(built.unsigned.arkTx),
        signedCheckpointTxs: operatorCheckpoints,
      })),
      finalizeTx: vi.fn(async () => undefined),
    }

    const arkTxid = await submitTimeoutForfeit({
      built,
      operatorUrl: 'https://mutinynet.arkade.sh',
      provider,
    })

    expect(arkTxid).toBe('timeout-forfeit-txid')
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    expect(provider.submitTx).toHaveBeenCalledWith(
      encodePsbt(built.unsigned.arkTx),
      built.unsigned.checkpoints.map(encodePsbt),
    )
    expect(provider.finalizeTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx.mock.calls[0]?.[0]).toBe('timeout-forfeit-txid')
    const finalized = provider.finalizeTx.mock.calls[0]?.[1] ?? []
    expect(finalized).toHaveLength(operatorCheckpoints.length)
    expect(decodePsbt(finalized[0]!).id).toBe(built.unsigned.checkpoints[0]!.id)
  })
})

describe('cooperative submitSettleTx finalization', () => {
  it('still submits and finalizes a co-signed close without regression', async () => {
    const live = await liveEscrowFixture()
    const built = await buildCooperativeSettleTx({
      action: 'close',
      escrow: live.escrow,
      coin: { txid: live.prev.id, vout: 0, value: TOTAL },
      priceSats: PRICE,
      bondSats: BOND,
      buyerAddress: live.buyerAddress,
      sellerAddress: live.sellerAddress,
      operator: live.info,
    })
    const signed = await coSignSettleTx(built, live.buyer.identity, live.seller.identity)
    const provider = {
      submitTx: vi.fn(async () => ({
        arkTxid: 'close-settle-txid',
        finalArkTx: signed.arkTxPsbt,
        signedCheckpointTxs: signed.checkpointPsbts,
      })),
      finalizeTx: vi.fn(async () => undefined),
    }

    const arkTxid = await submitSettleTx({
      signed,
      operatorUrl: 'https://mutinynet.arkade.sh',
      provider,
    })

    expect(arkTxid).toBe('close-settle-txid')
    expect(provider.submitTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx).toHaveBeenCalledTimes(1)
    expect(provider.finalizeTx.mock.calls[0]?.[0]).toBe('close-settle-txid')
    const finalized = provider.finalizeTx.mock.calls[0]?.[1] ?? []
    expect(finalized).toHaveLength(signed.checkpointPsbts.length)
    expect(decodePsbt(finalized[0]!).id).toBe(signed.checkpoints[0]!.id)
  })
})
