import { bytesToHex } from '../../lib/bytes'
import type { Allocation } from '../../protocol/v03/types'
import type { BondContract } from './contract'
import { addressScript, bondParams, partyData } from './terms'

/** The transaction that spent the contract output. Leave out the operator's zero-value outputs. */
export interface ContractSpend {
  txid: string
  outputs: { scriptHex: string; sats: number }[]
}

export type SpendResult =
  | { kind: 'amended'; next: BondContract; txid: string }
  | { kind: 'settled'; allocation: Allocation }
  | { kind: 'expired' }
  /** This device cannot explain the payment. It must not guess and must not sign. */
  | { kind: 'unknown' }

const scriptHex = (address: string) => bytesToHex(addressScript(address))

/** `candidates` are the contracts of the amendments that this device knows. */
export function classifySpend(contract: BondContract, spend: ContractSpend, candidates: readonly BondContract[]): SpendResult {
  const outputs = spend.outputs.filter(({ sats }) => sats > 0)
  if (outputs.reduce((total, { sats }) => total + sats, 0) !== contract.total) return { kind: 'unknown' }
  const { agreement } = contract
  const seller = scriptHex(partyData(agreement.seller).payout)
  const buyer = scriptHex(partyData(agreement.buyer).payout)

  const [first, second] = outputs
  const next = candidates.find((item) => bytesToHex(item.pkScript) === first?.scriptHex && item.total === first.sats)
  if (next) {
    const paidNow = contract.total - next.total
    const exact = paidNow === 0 ? outputs.length === 1 : outputs.length === 2 && second!.scriptHex === seller && second!.sats === paidNow
    return exact ? { kind: 'amended', next, txid: spend.txid } : { kind: 'unknown' }
  }
  if (outputs.length === 1 && first!.scriptHex === scriptHex(bondParams(agreement).fallback)) return { kind: 'expired' }
  if (outputs.length > 0 && outputs.every((output) => output.scriptHex === seller || output.scriptHex === buyer)) {
    const paid = (script: string) => outputs.filter((output) => output.scriptHex === script).reduce((total, { sats }) => total + sats, 0)
    return { kind: 'settled', allocation: { buyer: paid(buyer), seller: paid(seller) } }
  }
  return { kind: 'unknown' }
}
