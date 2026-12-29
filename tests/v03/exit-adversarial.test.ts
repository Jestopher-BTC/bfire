/**
 * Grok's adversarial review of PR #142 (exit to Bitcoin). Each 'FINDING' test asserts the SAFE behaviour,
 * so it FAILS on 3096a24, before the fix. The only change since the review: `batch` also gives the status of the
 * batch transaction, which `saveExit` now needs.
 */
import { MultisigTapscript, Transaction } from '@arkade-os/sdk'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js'
import { tapLeafHash } from '@scure/btc-signer/payment.js'
import { describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { decodePsbt, encodePsbt } from '../../src/ark/offchain'
import { publishExit, saveExit, type Bitcoin } from '../../src/ark/bondEscrow1/exit'
import data from './exit-mutinynet.json'

const at = (txid: string) => ({ txid, vout: 0 })
const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
const batch = { getRawTransaction: async () => hexToBytes(data.batch), getTxStatus: async () => ({ confirmed: true as const, blockHeight: 1, blockTime: 1 }) }
const txById = new Map(data.txs.map((psbt) => [decodePsbt(psbt).id, psbt]))

function indexer(change: (tx: Transaction) => Transaction = (tx) => tx, relabel: (txid: string, type: string) => string = (_, t) => t) {
  return {
    getVtxoChain: async ({ txid }: { txid: string }) => ({
      chain: (data.chains as Record<string, { txid: string; type: string }[]>)[txid]!.map((c) => ({ ...c, type: relabel(c.txid, c.type) })),
      page: { current: 0, next: 0, total: 1 },
    }),
    getVirtualTxs: async (ids: string[]) => ({ txs: ids.flatMap((id) => (txById.has(id) ? [encodePsbt(change(decodePsbt(txById.get(id)!)))] : [])) }),
  } as unknown as Parameters<typeof saveExit>[0]
}

/** BIP 341: the output key that a control block and a leaf commit to. */
function committedKey(control: Uint8Array, leafScriptWithVersion: Uint8Array): string {
  const version = control[0]! & 0xfe
  const script = leafScriptWithVersion.subarray(0, leafScriptWithVersion.length - 1)
  let k = tapLeafHash(script, version)
  for (let i = 33; i < control.length; i += 32) {
    const e = control.subarray(i, i + 32)
    const [a, b] = bytesToHex(k) < bytesToHex(e) ? [k, e] : [e, k]
    k = schnorr.utils.taggedHash('TapBranch', a, b)
  }
  const internal = control.subarray(1, 33)
  const t = schnorr.utils.taggedHash('TapTweak', internal, k)
  const P = schnorr.utils.lift_x(BigInt('0x' + bytesToHex(internal)))
  const Q = P.add(secp256k1.Point.BASE.multiply(BigInt('0x' + bytesToHex(t))))
  return Q.toHex(true).slice(2)
}

// The checkpoint that spends the LOCKED contract output (b942f005:0) on the way to the amended output.
const CHECKPOINT = [...txById.keys()].find((id) => {
  const tx = decodePsbt(txById.get(id)!)
  return bytesToHex(tx.getInput(0).txid!) === data.locked
})!

describe('PR #142 adversarial', () => {
  it('sanity: the real leaf commits to the spent contract output', () => {
    const input = decodePsbt(txById.get(CHECKPOINT)!).getInput(0)
    const [control, leaf] = input.tapLeafScript![0]!
    expect(committedKey(control.version !== undefined ? new Uint8Array([control.version, ...control.internalKey, ...control.merklePath.flatMap((p: Uint8Array) => [...p])]) : (control as unknown as Uint8Array), leaf))
      .toBe(bytesToHex(input.witnessUtxo!.script.subarray(2)))
  })

  it('SAFE (not a finding): a forged tapscript leaf is refused by the PSBT taproot-commitment check', async () => {
    const forger = schnorr.utils.randomSecretKey()
    const forgerKey = schnorr.getPublicKey(forger)
    const forge = (tx: Transaction) => {
      if (tx.id !== CHECKPOINT) return tx
      const input = tx.getInput(0)
      const [control] = input.tapLeafScript![0]!
      const script = MultisigTapscript.encode({ pubkeys: [forgerKey] }).script
      const leafHash = tapLeafHash(script)
      const prevScripts = [input.witnessUtxo!.script]
      const amounts = [input.witnessUtxo!.amount]
      const forged = new Transaction({ version: tx.version, lockTime: tx.lockTime, allowUnknownOutputs: true })
      forged.addInput({
        txid: input.txid, index: input.index, sequence: input.sequence, witnessUtxo: input.witnessUtxo,
        tapLeafScript: [[control, new Uint8Array([...script, 0xc0])]],
      })
      for (let i = 0; i < tx.outputsLength; i++) forged.addOutput(tx.getOutput(i))
      const sig = schnorr.sign(forged.preimageWitnessV1(0, prevScripts, 0, amounts, undefined, leafHash), forger)
      forged.updateInput(0, { tapScriptSig: [[{ pubKey: forgerKey, leafHash }, sig]] })
      expect(forged.id).toBe(tx.id) // same txid: the witness is not part of it
      return forged
    }
    const copy = await saveExit(indexer(forge), at(data.amended), batch).catch((e: Error) => e)
    if (!(copy instanceof Error)) {
      // Evidence: the saved witness can never be valid on Bitcoin.
      const saved = read(copy.txs.find((t) => t.txid === CHECKPOINT)!.hex)
      const witness = saved.getInput(0).finalScriptWitness!
      const leaf = witness[witness.length - 2]!
      const control = witness[witness.length - 1]!
      const spent = decodePsbt(txById.get(CHECKPOINT)!).getInput(0).witnessUtxo!.script.subarray(2)
      expect(committedKey(control, new Uint8Array([...leaf, 0xc0]))).not.toBe(bytesToHex(spent))
    }
    expect((copy as Error).message).toMatch(/Taproot commitment does not match/)
    expect(copy).toBeInstanceOf(Error)
  })

  it('FINDING B: without the optional batch check, a mislabelled COMMITMENT truncates the path and saveExit still succeeds', async () => {
    const tree = (data.chains as Record<string, { txid: string; type: string }[]>)[data.amended]!.find((c) => c.type.endsWith('TREE'))!.txid
    const lying = indexer(undefined, (txid, type) => (txid === tree ? 'INDEXER_CHAINED_TX_TYPE_COMMITMENT' : type))
    const copy = await saveExit(lying, at(data.amended)).catch((e: Error) => e)
    if (!(copy instanceof Error)) {
      expect(copy.txs.some((t) => t.txid === tree)).toBe(false) // the tree tx is missing from the "complete" copy
      // On Bitcoin the first step can never be published, because its parent is not on chain.
      const root = (data.chains as Record<string, { txid: string; type: string }[]>)[data.amended]!.find((c) => c.type.endsWith('COMMITMENT'))!.txid
      const sent: string[] = []
      const bitcoin = {
        getTxStatus: async (txid: string) => (txid === root ? { confirmed: true, blockHeight: 1, blockTime: 1 } : Promise.reject(Object.assign(new Error('404'), { status: 404 }))),
        getFeeRate: async () => 2,
        broadcastTransaction: async (hex: string) => { const tx = read(hex); sent.push(bytesToHex(tx.getInput(0).txid!)); throw new Error('missing-inputs') },
      } as unknown as Bitcoin
      const err = await publishExit(copy, bitcoin, { bumpAnchor: async (h: string) => [h, 'child'] }).catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
    }
    expect(copy).toBeInstanceOf(Error)
  })

  it('FINDING C: exitToFallback publishes the contract output to Bitcoin long before the deadline (irreversible, ends off-chain settlement)', async () => {
    const { exitToFallback } = await import('../../src/ark/bondEscrow1/exit')
    const root = (data.chains as Record<string, { txid: string; type: string }[]>)[data.locked]!.find((c) => c.type.endsWith('COMMITMENT'))!.txid
    const locked = await saveExit(indexer(), at(data.locked), batch)
    const broadcasts: string[] = []
    const bitcoin = {
      getTxStatus: async (txid: string) => (txid === root ? { confirmed: true, blockHeight: 1, blockTime: 1 } : Promise.reject(Object.assign(new (await import('@arkade-os/sdk')).HttpResponseError('nf', new Response('', { status: 404 }))))),
      getFeeRate: async () => 2,
      getChainTip: async () => ({ height: 10, time: 1_800_000_000, hash: '' }),
      broadcastTransaction: async (...txs: string[]) => { broadcasts.push(read(txs[0]!).id); return read(txs[0]!).id },
    } as unknown as Bitcoin
    const deadline = 1_800_000_000 + 30 * 86_400 // 30 days away
    const step = await exitToFallback({ copy: locked, replaced: [], fallback: { hex: '00', deadline, exitDelay: 605_184 } }, bitcoin, { bumpAnchor: async (h: string) => [h, 'child'] })
    // Safe behaviour: nothing is published while the deadline is far away and the operator may still be alive.
    expect({ step: step.kind, broadcasts: broadcasts.length }).toEqual({ step: 'locked', broadcasts: 0 })
  })
})
