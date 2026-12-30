import {
  CLTVMultisigTapscript,
  CSVMultisigTapscript,
  MultisigTapscript,
  SingleKey,
  VtxoScript,
  networks,
  type RelativeTimelock,
  type TapLeafScript,
} from '@arkade-os/sdk'
import { taprootTweakPrivKey, taprootTweakPubkey } from '@scure/btc-signer/utils.js'
import { bytesToHex, hexToBytes } from '../../lib/bytes'
import { agreementHash } from '../../protocol/v03/agreement'
import type { Agreement, Role } from '../../protocol/v03/types'
import { BOND_ESCROW_1, bondEscrow1, bondParams, keyBytes, lockedTotal, partyData } from './terms'

export type LeafName = 'settle' | 'expire' | 'exit'

export interface BondContract {
  agreement: Agreement
  hash: string
  script: VtxoScript
  pkScript: Uint8Array
  address: string
  total: number
  exitDelay: RelativeTimelock
  /** The traders' keys in the scripts. Each one is the party key, tweaked with the agreement hash. */
  signers: Record<Role, string>
  leaves: Record<LeafName, TapLeafScript>
  leafScripts: Record<LeafName, string>
}

/** The same rule as the SDK: a raw operator value of 512 or more is seconds, otherwise blocks. */
export function exitTimelock(exitDelay: number): RelativeTimelock {
  return { value: BigInt(exitDelay), type: exitDelay >= 512 ? 'seconds' : 'blocks' }
}

/** What the contract output commits to. The keys are the tweaked script keys, in hex. */
export interface BondScriptTerms {
  buyer: string
  seller: string
  operator: string
  deadline: number
  exitDelay: number
}

/** The scripts and the output from these terms alone. A server can check an output with them, and learns nothing else about the trade. */
export function bondScript(terms: BondScriptTerms) {
  const [buyer, seller, operator] = [terms.buyer, terms.seller, terms.operator].map(keyBytes) as [Uint8Array, Uint8Array, Uint8Array]
  const exitDelay = exitTimelock(terms.exitDelay)
  const scripts = {
    settle: MultisigTapscript.encode({ pubkeys: [buyer, seller, operator] }).script,
    expire: CLTVMultisigTapscript.encode({ pubkeys: [buyer, seller, operator], absoluteTimelock: BigInt(terms.deadline) }).script,
    exit: CSVMultisigTapscript.encode({ pubkeys: [buyer, seller], timelock: exitDelay }).script,
  }
  return { scripts, script: new VtxoScript([scripts.settle, scripts.expire, scripts.exit]), exitDelay }
}

/**
 * Build the contract from the agreement alone. It needs no network and no compiler.
 * Every path needs both traders, and Bitcoin itself enforces every rule.
 */
export function buildBondContract(agreement: Agreement): BondContract {
  if (agreement.contract !== BOND_ESCROW_1) throw new Error('This agreement uses a different contract')
  const error = bondEscrow1.termsError(agreement)
  if (error) throw new Error(error)
  const params = bondParams(agreement)
  const hash = agreementHash(agreement)
  // BIP 341 tweak: the script keys commit to the agreement, so no signature fits another agreement.
  const tweak = (key: string) => bytesToHex(taprootTweakPubkey(keyBytes(key), keyBytes(hash))[0])
  const signers = { buyer: tweak(partyData(agreement.buyer).key), seller: tweak(partyData(agreement.seller).key) }
  const { scripts, script, exitDelay } = bondScript({ ...signers, operator: params.operatorKey, deadline: params.deadline, exitDelay: params.exitDelay })
  const leafScripts = {
    settle: bytesToHex(scripts.settle),
    expire: bytesToHex(scripts.expire),
    exit: bytesToHex(scripts.exit),
  }
  return {
    agreement,
    hash,
    script,
    pkScript: script.pkScript,
    address: script.address(networks[params.network].hrp, keyBytes(params.operatorKey)).encode(),
    total: lockedTotal(agreement),
    exitDelay,
    signers,
    leaves: {
      settle: script.findLeaf(leafScripts.settle),
      expire: script.findLeaf(leafScripts.expire),
      exit: script.findLeaf(leafScripts.exit),
    },
    leafScripts,
  }
}

/** The signing key for one contract. `secret` belongs to the party `key` in the agreement. */
export function contractIdentity(secretHex: string, contract: BondContract): SingleKey {
  return SingleKey.fromPrivateKey(taprootTweakPrivKey(hexToBytes(secretHex), keyBytes(contract.hash)))
}
