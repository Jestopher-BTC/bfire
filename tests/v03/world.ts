import { ArkAddress, CLTVMultisigTapscript, MultisigTapscript, SingleKey, toXOnly, verifyTapscriptSignatures } from '@arkade-os/sdk'
import { tapLeafHash } from '@scure/btc-signer/payment.js'
import { getPublicKey } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { readOperatorInfo } from '../../src/ark/madEscrow'
import { exitDelayFromOperator, walletVtxoAddress, walletVtxoScript } from '../../src/ark/madVtxo'
import type { FundingCoin } from '../../src/ark/funding'
import type { Live, LiveCoin } from '../../src/ark/bondEscrow1/transactions'
import type { SignedOffchainTx } from '../../src/ark/offchain'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import type { BondContract } from '../../src/ark/bondEscrow1/contract'
import type { ContractSpend } from '../../src/ark/bondEscrow1/status'
import type { ContractProfile } from '../../src/protocol/v03/profile'
import type { OfferBody } from '../../src/protocol/v03/types'

export const NOW = 1_799_000_000
export const DEADLINE = 1_800_000_000
export const COIN_EXPIRY = DEADLINE + 1_000_000
export const PROFILES: ReadonlyMap<string, ContractProfile> = new Map([[bondEscrow1.id, bondEscrow1]])

export interface Person {
  tradeSecret: Uint8Array
  tradeKey: string
  /** Secret of the party key. The contract uses it only after the tweak. */
  secret: string
  /** Signs for wallet coins. */
  identity: SingleKey
  contractKey: string
  payout: string
}

export async function makeWorld() {
  const info = await readOperatorInfo('https://mutinynet.arkade.sh')
  const operatorKey = bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator'))
  const exitDelay = exitDelayFromOperator(info)
  const wallet = (key: string) =>
    walletVtxoAddress({ ownerPubkey: key, serverPubkey: operatorKey, exitDelay, network: 'mutinynet' })
  const person = async (contractByte: string, tradeByte: string): Promise<Person> => {
    const identity = SingleKey.fromHex(contractByte.repeat(32))
    const contractKey = bytesToHex(await identity.xOnlyPublicKey())
    const tradeSecret = hexToBytes(tradeByte.repeat(32))
    return { secret: contractByte.repeat(32), identity, contractKey, tradeSecret, tradeKey: getPublicKey(tradeSecret), payout: wallet(contractKey) }
  }
  const buyer = await person('11', '44')
  const seller = await person('22', '55')
  const stranger = await person('77', '88')
  const fallback = wallet(bytesToHex(await SingleKey.fromHex('33'.repeat(32)).xOnlyPublicKey()))
  const params = {
    network: 'mutinynet', operator: 'https://mutinynet.arkade.sh', operatorKey, exitDelay: Number(info.unilateralExitDelay),
    buyerDeposit: 50_000, sellerDeposit: 100_000, deadline: DEADLINE, advance: 0, fallback,
  }
  const offerBody = (over: Partial<OfferBody> = {}): OfferBody => ({
    listing: { id: 'aa'.repeat(32), address: `30402:${'bb'.repeat(32)}:bitaxe-601` },
    price: 100_000,
    contract: bondEscrow1.id,
    params,
    buyer: { key: buyer.tradeKey, contract: { key: buyer.contractKey, payout: buyer.payout } },
    ext: {},
    expires: NOW + 86_400,
    relays: ['wss://relay.example.com'],
    ...over,
  })
  const sellerParty = { key: seller.tradeKey, contract: { key: seller.contractKey, payout: seller.payout } }
  const coin = (owner: Person, value: number, tag: string, expiresAt = COIN_EXPIRY): LiveCoin => {
    const script = walletVtxoScript({ ownerPubkey: owner.contractKey, serverPubkey: operatorKey, exitDelay })
    const leaf = MultisigTapscript.encode({ pubkeys: [owner.contractKey, operatorKey].map(hexToBytes) }).script
    return { txid: tag.repeat(32), vout: 0, value, tapLeafScript: script.findLeaf(bytesToHex(leaf)), tapTree: script.encode(), expiresAt }
  }
  const live = (now = NOW): Live => ({ operator: info, now })
  return { info, operatorKey, exitDelay, wallet, buyer, seller, stranger, fallback, live, params, offerBody, sellerParty, coin }
}
export type World = Awaited<ReturnType<typeof makeWorld>>

/**
 * An offline operator. It reads the required signers and the time lock from the script that the coin commits to,
 * checks every signature with the SDK, and keeps the total constant. It has no network access and no funds.
 */
export class LedgerOperator {
  readonly coins = new Map<string, { value: number; script: string }>()
  /** Which transaction spent an output, as an indexer reports it. */
  readonly spends = new Map<string, ContractSpend>()
  now = NOW
  readonly operatorKey: string
  constructor(operatorKey: string) {
    this.operatorKey = operatorKey
  }

  mint(coin: FundingCoin, address: string) {
    this.coins.set(`${coin.txid}:${coin.vout}`, { value: coin.value, script: bytesToHex(ArkAddress.decode(address).pkScript) })
  }

  private rules(leaf: Uint8Array): { signers: string[]; after: number } {
    const timed = CLTVMultisigTapscript.isScriptValid(leaf) === true
    const { params } = timed ? CLTVMultisigTapscript.decode(leaf) : MultisigTapscript.decode(leaf)
    const keys = params.pubkeys.map((key) => bytesToHex(key))
    if (!keys.includes(this.operatorKey)) throw new Error('OPERATOR_NOT_IN_LEAF')
    return { signers: keys.filter((key) => key !== this.operatorKey), after: timed ? Number((params as { absoluteTimelock: bigint }).absoluteTimelock) : 0 }
  }

  submit(signed: SignedOffchainTx): string {
    const spent: string[] = []
    let input = 0
    signed.checkpoints.forEach((checkpoint, index) => {
      const source = checkpoint.getInput(0)
      const key = `${bytesToHex(source.txid!)}:${source.index}`
      const coin = this.coins.get(key)
      if (!coin) throw new Error('VTXO_ALREADY_SPENT')
      if (Number(source.witnessUtxo!.amount) !== coin.value || bytesToHex(source.witnessUtxo!.script) !== coin.script) {
        throw new Error('INPUT_MISMATCH')
      }
      const link = signed.arkTx.getInput(index)
      if (bytesToHex(link.txid!) !== checkpoint.id) throw new Error('CHECKPOINT_MISMATCH')
      const withVersion = source.tapLeafScript![0]![1]
      const leaf = withVersion.subarray(0, withVersion.length - 1)
      const hash = tapLeafHash(leaf)
      const { signers, after } = this.rules(leaf)
      if (after > this.now) throw new Error('TIMELOCK_NOT_REACHED')
      if (checkpoint.lockTime < after || signed.arkTx.lockTime < after) throw new Error('LOCKTIME_MISSING')
      for (const signer of signers) {
        verifyTapscriptSignatures(checkpoint, 0, [signer], [], undefined, hash)
        verifyTapscriptSignatures(signed.arkTx, index, [signer], [], undefined, hash)
      }
      spent.push(key)
      input += coin.value
    })
    if (new Set(spent).size !== spent.length) throw new Error('DUPLICATE_INPUT')
    const outputs = Array.from({ length: signed.arkTx.outputsLength }, (_, index) => signed.arkTx.getOutput(index))
    if (outputs.reduce((value, output) => value + Number(output.amount), 0) !== input) throw new Error('VALUE_NOT_CONSERVED')
    const spend = { txid: signed.arkTx.id, outputs: outputs.map((o) => ({ scriptHex: bytesToHex(o.script!), sats: Number(o.amount) })) }
    for (const key of spent) {
      this.coins.delete(key)
      this.spends.set(key, spend)
    }
    outputs.forEach((output, index) => {
      if (Number(output.amount) > 0) {
        this.coins.set(`${signed.arkTx.id}:${index}`, { value: Number(output.amount), script: bytesToHex(output.script!) })
      }
    })
    return signed.arkTx.id
  }

  balance(address: string): number {
    const script = bytesToHex(ArkAddress.decode(address).pkScript)
    return [...this.coins.values()].filter((coin) => coin.script === script).reduce((total, coin) => total + coin.value, 0)
  }

  has(contract: BondContract, txid: string): boolean {
    return this.coins.get(`${txid}:0`)?.script === bytesToHex(contract.pkScript)
  }
}

/** Small deterministic generator, so a failed case can be run again from its seed. */
export function rng(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
    shuffle: <T>(items: readonly T[]): T[] => {
      const copy = [...items]
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1))
        ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
      }
      return copy
    },
  }
}
