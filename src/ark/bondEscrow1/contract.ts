import {
  ArkAddress,
  CSVMultisigTapscript,
  MultisigTapscript,
  VtxoScript,
  networks,
  type Arkade,
  type RelativeTimelock,
  type TapLeafScript,
} from '@arkade-os/sdk'
import { compile, type CompileOutput } from '@arkade-os/sdk/compiler'
import source from '../../../contracts/bond-escrow-arkade-1.ark?raw'
import { bytesToHex } from '../../lib/bytes'
import { agreementHash } from '../../protocol/v1/agreement'
import type { Agreement } from '../../protocol/v1/types'
import { ARKADE_WITNESS_VERSION } from '../madEscrow'
import { BOND_ESCROW_1, bondEscrow1, bondParams, keyBytes, lockedTotal, partyData } from './terms'

export type LeafName = 'settle' | 'expire' | 'exit'

export interface BondContract {
  agreement: Agreement
  hash: string
  script: VtxoScript
  pkScript: Uint8Array
  address: string
  total: number
  leaves: Record<LeafName, TapLeafScript>
  leafScripts: Record<LeafName, string>
  expireArkadeScript: Uint8Array
}

const PATH = 'contracts/bond-escrow-arkade-1.ark'
let program: Promise<CompileOutput> | null = null
const compiledProgram = () => (program ??= compile({ entry: PATH, files: { [PATH]: source } }))

/** The same rule as the SDK: a raw operator value of 512 or more is seconds, otherwise blocks. */
export function exitTimelock(exitDelay: number): RelativeTimelock {
  return { value: BigInt(exitDelay), type: exitDelay >= 512 ? 'seconds' : 'blocks' }
}

/** Build the contract from the agreement alone. Both devices must get the same address. */
export async function buildBondContract(agreement: Agreement, client: Arkade): Promise<BondContract> {
  if (agreement.contract !== BOND_ESCROW_1) throw new Error('This agreement uses a different contract')
  const error = bondEscrow1.termsError(agreement)
  if (error) throw new Error(error)
  const params = bondParams(agreement)
  if (bytesToHex(client.emulatorKey).slice(-64) !== params.operatorKey) throw new Error('The operator changed its key')
  const buyer = keyBytes(partyData(agreement.buyer).key)
  const seller = keyBytes(partyData(agreement.seller).key)
  const operator = keyBytes(params.operatorKey)
  const hash = agreementHash(agreement)
  const compiled = client.contract((await compiledProgram()).program, {
    buyerPk: buyer,
    sellerPk: seller,
    agreementHash: keyBytes(hash),
    deadline: BigInt(params.deadline),
    fallbackScript: { program: ArkAddress.decode(params.fallback).vtxoTaprootKey, version: ARKADE_WITNESS_VERSION },
  })
  const expire = compiled.vtxoScript.compiled.find((leaf) => leaf.name === 'expire')
  if (!expire?.arkadeScript) throw new Error('The compiled contract has no deadline path')

  const scripts = {
    settle: MultisigTapscript.encode({ pubkeys: [buyer, seller, operator] }).script,
    expire: expire.leafScript,
    exit: CSVMultisigTapscript.encode({ pubkeys: [buyer, seller], timelock: exitTimelock(params.exitDelay) }).script,
  }
  const script = new VtxoScript([scripts.settle, scripts.expire, scripts.exit])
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
    address: script.address(networks[params.network].hrp, operator).encode(),
    total: lockedTotal(agreement),
    leaves: {
      settle: script.findLeaf(leafScripts.settle),
      expire: script.findLeaf(leafScripts.expire),
      exit: script.findLeaf(leafScripts.exit),
    },
    leafScripts,
    expireArkadeScript: expire.arkadeScript,
  }
}
