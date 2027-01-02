import {
  RestIndexerProvider,
  RestOperatorProvider,
  Transaction,
  getNormalizedVtxos,
  isVtxoSpent,
} from '@arkade-os/sdk'
import { bytesToHex } from '../../lib/bytes'
import type { FundingCoin } from '../funding'
import { decodePsbt, submitSignedOffchainTx, type SignedOffchainTx } from '../offchain'
import type { BondContract } from './contract'
import { classifySpend, type SpendResult } from './status'
import { addressScript, partyData } from './terms'
import type { Live, LiveCoin, LiveOutpoint, Outpoint } from './transactions'

export type ContractStatus =
  | { kind: 'none' }
  | { kind: 'locked'; contract: BondContract; coin: LiveOutpoint }
  /** The output is on Bitcoin. The operator cannot move it. From now on, only Bitcoin shows how it is spent. */
  | { kind: 'published'; contract: BondContract; coin: LiveOutpoint }
  /** The operator took the output after its expiry. Tell the user and keep the keys. */
  | { kind: 'swept'; contract: BondContract }
  | { kind: 'spent'; contract: BondContract; txid: string; result: Exclude<SpendResult, { kind: 'amended' }> }

type Provider = Pick<RestOperatorProvider, 'getInfo' | 'submitTx' | 'finalizeTx'>
type Indexer = Pick<RestIndexerProvider, 'getVtxos' | 'getVirtualTxs'>

function decodeTransaction(encoded: string): Transaction {
  try {
    return decodePsbt(encoded)
  } catch {
    return Transaction.fromRaw(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)), { allowUnknownOutputs: true })
  }
}

/**
 * Unix seconds of a batch expiry. Not a number if the operator shows no time, a block height,
 * or a Date that cannot be a current batch. Every expiry check then fails closed.
 */
const seconds = (date: Date | undefined) => {
  if (!date) return Number.NaN
  const ms = date.getTime()
  // SDK `parseWireExpiry` turns a pre-2025 timestamp into a block height and leaves `expiresAt` empty.
  // A Date before 2025 is therefore a height, seconds passed as milliseconds, or another unusable value.
  if (!Number.isFinite(ms) || ms < Date.UTC(2025, 0, 1)) return Number.NaN
  return Math.floor(ms / 1000)
}

/** The only v0.3 code that talks to the Arkade operator. It reads facts and submits. It holds no keys. */
export class BondService {
  private readonly provider: Provider
  private readonly indexer: Indexer
  private readonly clock: () => number

  constructor(provider: Provider, indexer: Indexer, clock = () => Math.floor(Date.now() / 1000)) {
    this.provider = provider
    this.indexer = indexer
    this.clock = clock
  }

  static connect(operatorUrl: string): BondService {
    return new BondService(new RestOperatorProvider(operatorUrl), new RestIndexerProvider(operatorUrl))
  }

  /** Get new facts before every signature. The builders refuse to work if the operator changed. */
  async live(): Promise<Live> {
    return { operator: await this.provider.getInfo(), now: this.clock() }
  }

  private async find(outpoints: Outpoint[]) {
    const { vtxos } = await getNormalizedVtxos(this.indexer, { outpoints: outpoints.map(({ txid, vout }) => ({ txid, vout })) })
    return outpoints.map(({ txid, vout }) => vtxos.find((live) => live.txid === txid && live.vout === vout))
  }

  /** The traders' coins as the operator shows them now. This is the only correct source of `expiresAt`. */
  async liveCoins(coins: FundingCoin[]): Promise<LiveCoin[]> {
    const found = await this.find(coins)
    return coins.map((coin, index) => {
      const live = found[index]
      if (!live || live.isSwept || live.isUnrolled || isVtxoSpent(live)) throw new Error('A coin is not available')
      if (live.value !== coin.value) throw new Error('A coin has a different value')
      return { ...coin, expiresAt: seconds(live.expiresAt) }
    })
  }

  /**
   * The first output of each transaction that ever paid the full amount to this contract, unspent or not. A device that
   * restored an old backup finds its funds this way. The unspent ones come last.
   */
  async lockTxids(contract: BondContract): Promise<string[]> {
    const { vtxos } = await getNormalizedVtxos(this.indexer, { scripts: [bytesToHex(contract.pkScript)] })
    return vtxos.filter(({ vout, value, script }) => vout === 0 && value === contract.total && script === bytesToHex(contract.pkScript))
      .sort((a, b) => Number(isVtxoSpent(b)) - Number(isVtxoSpent(a))).map(({ txid }) => txid)
  }

  /**
   * True when this transaction spent coins of both traders. A lock does that. A later payment of the same amount to the
   * same script does not, and a coin with no transaction does not.
   * Each input of the Arkade transaction is a checkpoint. The checkpoint spends the trader's coin (`getVirtualTxs`).
   */
  async spendsBothTraders(contract: BondContract, txid: string): Promise<boolean> {
    try {
      const { txs } = await this.indexer.getVirtualTxs([txid])
      const tx = txs.map(decodeTransaction).find((item) => item.id === txid) ?? null
      if (!tx || tx.inputsLength === 0) return false
      const checkpointIds = Array.from({ length: tx.inputsLength }, (_, index) => bytesToHex(tx.getInput(index).txid!))
      const { txs: checkpoints } = await this.indexer.getVirtualTxs(checkpointIds)
      const coins = checkpoints.map(decodeTransaction).flatMap((checkpoint) => {
        const input = checkpoint.getInput(0)
        return input.txid !== undefined && input.index !== undefined ? [{ txid: bytesToHex(input.txid), vout: input.index }] : []
      })
      if (coins.length === 0) return false
      const found = await this.find(coins)
      const scripts = new Set(found.flatMap((coin) => (coin ? [coin.script] : [])))
      const buyer = bytesToHex(addressScript(partyData(contract.agreement.buyer).payout))
      const seller = bytesToHex(addressScript(partyData(contract.agreement.seller).payout))
      return scripts.has(buyer) && scripts.has(seller)
    } catch {
      return false
    }
  }

  /**
   * The transaction that spent this coin, or null while the coin is unspent. An unknown coin throws. `spentBy` is only a
   * checkpoint, which does not show the transaction after it, so the answer is then `unknown`.
   */
  async spender(coin: Outpoint): Promise<string | null> {
    const [live] = await this.find([coin])
    if (!live) throw new Error('The operator does not show this coin')
    if (!isVtxoSpent(live)) return null
    return live.arkTxId || live.settledBy || 'unknown'
  }

  /**
   * Follow the funds from the lock transaction to where they are now.
   * `amendments` gives the contracts that this device knows for the current terms.
   * `exposed` lists spent contract outputs that are on Bitcoin. Run `defendExit` at once. Without it, do not assume
   * that all is well: only the app's own look at Bitcoin proves that.
   */
  async status(
    first: BondContract,
    lockTxid: string,
    amendments: (current: BondContract) => BondContract[] = () => [],
  ): Promise<ContractStatus & { exposed?: string[] }> {
    const exposed: string[] = []
    const report = (status: ContractStatus) => (exposed.length ? { ...status, exposed } : status)
    let contract = first
    let coin: Outpoint = { txid: lockTxid, vout: 0 }
    for (;;) {
      const [live] = await this.find([coin])
      if (!live) return { kind: 'none' }
      if (live.script !== bytesToHex(contract.pkScript) || live.value !== contract.total) throw new Error('The operator shows a different contract output')
      if (!isVtxoSpent(live)) {
        if (live.isSwept) return report({ kind: 'swept', contract })
        return report({ kind: live.isUnrolled ? 'published' : 'locked', contract, coin: { ...coin, expiresAt: seconds(live.expiresAt) } })
      }
      if (live.isUnrolled) exposed.push(coin.txid)
      const txid = live.arkTxId
      if (!txid) return report({ kind: 'spent', contract, txid: live.spentBy ?? '', result: { kind: 'unknown' } })
      const result = classifySpend(contract, { txid, outputs: await this.outputs(txid) }, amendments(contract))
      if (result.kind !== 'amended') return report({ kind: 'spent', contract, txid, result })
      contract = result.next
      coin = { txid, vout: 0 }
    }
  }

  private async outputs(txid: string): Promise<{ scriptHex: string; sats: number }[]> {
    const { txs } = await this.indexer.getVirtualTxs([txid])
    const tx = txs[0] ? decodeTransaction(txs[0]) : null
    // The id covers the outputs, so the operator cannot show another transaction here.
    if (!tx || tx.id !== txid) throw new Error('The operator did not show the payment transaction')
    return Array.from({ length: tx.outputsLength }, (_, index) => {
      const output = tx.getOutput(index)
      return { scriptHex: bytesToHex(output.script ?? new Uint8Array()), sats: Number(output.amount ?? 0n) }
    })
  }

  /** Submit again after a lost answer. The operator reports the same id for the same transaction. */
  async submit(signed: SignedOffchainTx): Promise<string> {
    const txid = await submitSignedOffchainTx({ provider: this.provider, signed })
    if (txid !== signed.arkTx.id) throw new Error('The operator reported a different transaction')
    return txid
  }
}
