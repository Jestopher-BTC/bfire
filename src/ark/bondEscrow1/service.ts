import {
  Arkade,
  RestArkProvider,
  RestIndexerProvider,
  RestOperatorProvider,
  Transaction,
  attachPrevArkTxs,
  getNormalizedVtxos,
  isVtxoSpent,
  networks,
  toXOnly,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { bytesToHex, hexToBytes } from '../../lib/bytes'
import type { Agreement } from '../../protocol/v1/types'
import type { FundingCoin } from '../funding'
import { decodePsbt, encodePsbt, submitSignedOffchainTx, type SignedOffchainTx } from '../offchain'
import { buildBondContract, type BondContract } from './contract'
import { classifySpend, type SpendResult } from './status'
import { bondParams, expiryError, liveOperatorError } from './terms'
import { buildExpireTx, combineSignatures, type Outpoint } from './transactions'

export type ContractStatus =
  | { kind: 'none' }
  | { kind: 'locked'; contract: BondContract; coin: Outpoint; expiry: number | undefined }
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

const seconds = (date: Date | undefined) => (date && Number.isFinite(date.getTime()) ? Math.floor(date.getTime() / 1000) : undefined)

/** The only v1 code that talks to the Arkade operator. It reads facts and submits. It holds no keys. */
export class BondService {
  readonly client: Arkade
  private readonly provider: Provider
  private readonly indexer: Indexer

  constructor(client: Arkade, provider: Provider, indexer: Indexer) {
    this.client = client
    this.provider = provider
    this.indexer = indexer
  }

  static async connect(agreement: Pick<Agreement, 'params'>, over: { provider?: Provider; indexer?: Indexer } = {}): Promise<BondService> {
    const { operator, network } = bondParams(agreement)
    const indexer = over.indexer ?? new RestIndexerProvider(operator)
    const client = await Arkade.connect({ arkade: new RestArkProvider(operator), indexer, network: networks[network] })
    return new BondService(client, over.provider ?? new RestOperatorProvider(operator), indexer)
  }

  dispose() {
    this.client.dispose()
  }

  contract(agreement: Agreement): Promise<BondContract> {
    return buildBondContract(agreement, this.client)
  }

  /** Call before every signature. The operator can change its key or limits at any time. */
  async checkedInfo(agreement: Pick<Agreement, 'params'>): Promise<OperatorInfo> {
    const info = await this.provider.getInfo()
    const error = liveOperatorError(agreement, {
      signerKey: bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator')),
      exitDelay: Number(info.unilateralExitDelay),
      dust: Number(info.dust),
      network: info.network,
    })
    if (error) throw new Error(error)
    return info
  }

  /** Both traders' coins must exist, hold the stated value and outlive the deadline. */
  async assertCoins(coins: FundingCoin[], deadline: number): Promise<void> {
    const { vtxos } = await getNormalizedVtxos(this.indexer, { outpoints: coins.map(({ txid, vout }) => ({ txid, vout })) })
    for (const coin of coins) {
      const live = vtxos.find(({ txid, vout }) => txid === coin.txid && vout === coin.vout)
      if (!live || live.isSwept || live.isUnrolled || isVtxoSpent(live)) throw new Error('A coin is not available')
      if (live.value !== coin.value) throw new Error('A coin has a different value')
      const error = expiryError(deadline, seconds(live.expiresAt))
      if (error) throw new Error(error)
    }
  }

  /**
   * Follow the funds from the lock transaction to where they are now.
   * `amendments` gives the contracts that this device knows for the current terms.
   */
  async status(
    first: BondContract,
    lockTxid: string,
    amendments: (current: BondContract) => Promise<BondContract[]> | BondContract[] = () => [],
  ): Promise<ContractStatus> {
    let contract = first
    let coin: Outpoint = { txid: lockTxid, vout: 0 }
    for (;;) {
      const { vtxos } = await getNormalizedVtxos(this.indexer, { outpoints: [coin] })
      const live = vtxos.find(({ txid, vout }) => txid === coin.txid && vout === coin.vout)
      if (!live) return { kind: 'none' }
      if (live.script !== bytesToHex(contract.pkScript) || live.value !== contract.total) throw new Error('The operator shows a different contract output')
      if (!isVtxoSpent(live)) {
        return live.isSwept ? { kind: 'swept', contract } : { kind: 'locked', contract, coin, expiry: seconds(live.expiresAt) }
      }
      const txid = live.arkTxId
      if (!txid) return { kind: 'spent', contract, txid: live.spentBy ?? '', result: { kind: 'unknown' } }
      const outputs = await this.outputs(txid)
      const result = classifySpend(contract, { txid, outputs }, await amendments(contract))
      if (result.kind !== 'amended') return { kind: 'spent', contract, txid, result }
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

  async expire(contract: BondContract, coin: Outpoint, now: number): Promise<string> {
    const info = await this.checkedInfo(contract.agreement)
    const unsigned = buildExpireTx(contract, coin, info, now)
    await attachPrevArkTxs(unsigned.arkTx, [coin.txid], this.indexer)
    const signed = combineSignatures(unsigned, [])
    return this.submit({ ...signed, arkTx: unsigned.arkTx, arkTxPsbt: encodePsbt(unsigned.arkTx) })
  }
}
