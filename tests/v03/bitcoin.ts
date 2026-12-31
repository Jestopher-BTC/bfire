/** Bitcoin with the rules that the payout and the defense need. */
import { HttpResponseError, Transaction, sequenceToTimelock } from '@arkade-os/sdk'
import { expect } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
/** Stands for the fee transaction. */
export const CHILD = '02000000000101' + '11'.repeat(32) + '00000000' + '00' + 'ffffffff' + '01' + '4a01000000000000' + '04' + '51024e73' + '01' + '00' + '00000000'

export class TestBitcoin {
  height = 100
  time: number
  online = true
  readonly confirmed = new Map<string, { height: number; time: number }>()
  readonly mempool = new Set<string>()
  readonly spends = new Map<string, string>()
  readonly raw = new Map<string, string>()
  readonly rates: number[] = []
  namesSpender = true

  constructor(time: number, root?: string) {
    this.time = time
    if (root) this.confirmed.set(root, { height: 1, time: 1 })
  }
  private check() {
    if (!this.online) throw new TypeError('fetch failed')
  }
  /** Put a transaction on Bitcoin without sending it, such as a contract output that a trader published. */
  confirm(txid: string, hex?: string, at = { height: this.height, time: this.time }) {
    this.confirmed.set(txid, at)
    this.mempool.delete(txid)
    if (hex) this.raw.set(txid, hex)
  }
  mine(seconds = 30) {
    this.height++
    for (const txid of this.mempool) this.confirmed.set(txid, { height: this.height, time: this.time })
    this.mempool.clear()
    this.time += seconds
  }
  send(hex: string) {
    const tx = read(hex)
    for (let i = 0; i < tx.inputsLength; i++) {
      const input = tx.getInput(i)
      const parent = bytesToHex(input.txid!)
      const from = this.confirmed.get(parent)
      if (!from) throw new Error('missing-inputs')
      const key = `${parent}:${input.index}`
      if (this.spends.has(key)) throw new Error('txn-mempool-conflict')
      if ((input.sequence ?? 0xffffffff) < 0x80000000) {
        const wait = sequenceToTimelock(input.sequence!)
        const open = wait.type === 'seconds' ? this.time >= from.time + Number(wait.value) : this.height + 1 >= from.height + Number(wait.value)
        if (!open) throw new Error('non-BIP68-final')
      }
      if (tx.lockTime >= this.time) throw new Error('non-final')
      if (!input.finalScriptWitness?.length) throw new Error('no witness')
    }
    for (let i = 0; i < tx.inputsLength; i++) this.spends.set(`${bytesToHex(tx.getInput(i).txid!)}:${tx.getInput(i).index}`, tx.id)
    this.mempool.add(tx.id)
    this.raw.set(tx.id, hex)
    return tx.id
  }
  getTxStatus = async (txid: string) => {
    this.check()
    const seen = this.confirmed.get(txid)
    if (seen) return { confirmed: true as const, blockHeight: seen.height, blockTime: seen.time }
    if (this.mempool.has(txid)) return { confirmed: false as const }
    throw new HttpResponseError('Failed', new Response('', { status: 404 }))
  }
  getTxOutspends = async (txid: string) => {
    this.check()
    return Array.from({ length: 200 }, (_, vout) => {
      const by = this.spends.get(`${txid}:${vout}`)
      return by ? { spent: true, ...(this.namesSpender ? { txid: by } : {}), status: { block_height: this.confirmed.get(by)?.height } } : { spent: false }
    })
  }
  getRawTransaction = async (txid: string) => {
    this.check()
    const hex = this.raw.get(txid)
    if (!hex) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
    return hexToBytes(hex)
  }
  getChainTip = async () => {
    this.check()
    return { height: this.height, time: this.time, hash: '' }
  }
  getMedianTimePast = async (height: number) => [...this.confirmed.values()].find((block) => block.height === height + 1)?.time ?? this.time
  getFeeRate = async () => 3
  broadcastTransaction = async (...txs: string[]) => {
    this.check()
    expect(txs).toHaveLength(2)
    const { id } = read(txs[0]!)
    return this.mempool.has(id) || this.confirmed.has(id) ? id : this.send(txs[0]!)
  }
  fees = {
    bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => {
      this.rates.push(rate)
      return [hex, CHILD]
    },
    coins: async () => ({ address: 'tb1qfee', balance: 100_000, confirmed: 100_000 }),
    sendAll: async (address: string) => {
      this.sentTo = address
      return 'ab'.repeat(32)
    },
  }
  sentTo?: string
}
