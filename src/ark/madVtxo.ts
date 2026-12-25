import {
  ArkAddress,
  CLTVMultisigTapscript,
  CSVMultisigTapscript,
  DefaultVtxo,
  MultisigTapscript,
  RestOperatorProvider,
  VtxoScript,
  networks,
  sequenceToTimelock,
  toXOnly,
  type OperatorInfo,
  type RelativeTimelock,
  type TapLeafScript,
} from '@arkade-os/sdk'
import { bytesToHex, hexToBytes, utf8 } from '../lib/bytes'
import { assertTimeoutInvariant } from '../protocol/payoff'
import {
  ARKADE_NETWORK,
  BATCH_SAFETY_SEC,
  addressPrefixFor,
  operatorUrlFor,
  type ArkadeNetworkName,
} from '../protocol/constants'
import { decodeArkPayout } from './madEscrow'

export type MadEscrowLeafName = 'settle' | 'forfeit' | 'unilateral'

export interface MadEscrowVtxoParams {
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: RelativeTimelock
  forfeitDestination: string
  network?: ArkadeNetworkName
  batchExpiry?: number
}

export interface MadEscrowVtxo {
  script: VtxoScript
  address: string
  pkScript: Uint8Array
  pkScriptHex: string
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: RelativeTimelock
  forfeitDestination: string
  forfeitScript: string
  network: ArkadeNetworkName
  leaves: {
    settle: { script: Uint8Array; scriptHex: string; tapLeaf: TapLeafScript; keys: string[] }
    forfeit: { script: Uint8Array; scriptHex: string; tapLeaf: TapLeafScript; keys: string[] }
    unilateral: { script: Uint8Array; scriptHex: string; tapLeaf: TapLeafScript; keys: string[] }
  }
}

function xonlyHex(pubkey: string): string {
  const clean = pubkey.toLowerCase().replace(/^0x/, '')
  if (clean.length === 66) return clean.slice(2)
  if (clean.length !== 64) throw new Error('Pubkey must be 32-byte x-only or 33-byte compressed hex')
  return clean
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = utf8(text)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return bytesToHex(new Uint8Array(digest))
}

export async function forfeitPinFor(destination: string): Promise<string> {
  return sha256Hex(`bfire-forfeit:${destination}`)
}

export function operatorXOnlyHex(signerPubkey: string): string {
  return bytesToHex(toXOnly(hexToBytes(signerPubkey), 'operator signer key'))
}

export function exitDelayFromOperator(info: Pick<OperatorInfo, 'unilateralExitDelay'>): RelativeTimelock {
  return sequenceToTimelock(Number(info.unilateralExitDelay))
}

export async function readLiveOperator(network: ArkadeNetworkName = ARKADE_NETWORK): Promise<OperatorInfo> {
  return new RestOperatorProvider(operatorUrlFor(network)).getInfo()
}

export function walletVtxoScript(input: {
  ownerPubkey: string
  serverPubkey: string
  exitDelay: RelativeTimelock
}): DefaultVtxo.Script {
  return new DefaultVtxo.Script({
    pubKey: hexToBytes(xonlyHex(input.ownerPubkey)),
    serverPubKey: hexToBytes(xonlyHex(input.serverPubkey)),
    csvTimelock: input.exitDelay,
  })
}

export function assertEscrowTimeout(timeoutAt: number, batchExpiry?: number): void {
  if (!Number.isInteger(timeoutAt) || timeoutAt <= 0) {
    throw new Error('timeoutAt must be a unix timestamp in seconds')
  }
  if (batchExpiry === undefined) return
  if (!Number.isInteger(batchExpiry) || batchExpiry <= 0) {
    throw new Error('batchExpiry must be a unix timestamp in seconds')
  }
  assertTimeoutInvariant(timeoutAt, batchExpiry)
  if (timeoutAt > batchExpiry - BATCH_SAFETY_SEC) {
    throw new Error('timeoutAt must be at least 48h before batch expiry')
  }
}

export async function buildMadEscrowVtxo(params: MadEscrowVtxoParams): Promise<MadEscrowVtxo> {
  const network = params.network ?? ARKADE_NETWORK
  const buyer = hexToBytes(xonlyHex(params.buyerPubkey))
  const seller = hexToBytes(xonlyHex(params.sellerPubkey))
  const server = hexToBytes(xonlyHex(params.serverPubkey))
  if (bytesToHex(buyer) === bytesToHex(seller)) {
    throw new Error('Buyer and seller pubkeys must differ')
  }
  assertEscrowTimeout(params.timeoutAt, params.batchExpiry)

  const settleLeaf = MultisigTapscript.encode({ pubkeys: [buyer, seller, server] })
  const forfeitLeaf = CLTVMultisigTapscript.encode({
    absoluteTimelock: BigInt(params.timeoutAt),
    pubkeys: [server],
  })
  const unilateralLeaf = CSVMultisigTapscript.encode({
    pubkeys: [buyer, seller],
    timelock: params.exitDelay,
  })
  const script = new VtxoScript([settleLeaf.script, forfeitLeaf.script, unilateralLeaf.script])
  const address = script.address(networks[network].hrp, server).encode()
  if (!address.startsWith(addressPrefixFor(network))) {
    throw new Error(`Escrow address must start with ${addressPrefixFor(network)} on ${network}`)
  }

  return {
    script,
    address,
    pkScript: script.pkScript,
    pkScriptHex: bytesToHex(script.pkScript),
    buyerPubkey: bytesToHex(buyer),
    sellerPubkey: bytesToHex(seller),
    serverPubkey: bytesToHex(server),
    timeoutAt: params.timeoutAt,
    exitDelay: params.exitDelay,
    forfeitDestination: params.forfeitDestination,
    forfeitScript: await forfeitPinFor(params.forfeitDestination),
    network,
    leaves: {
      settle: {
        script: settleLeaf.script,
        scriptHex: bytesToHex(settleLeaf.script),
        tapLeaf: script.findLeaf(bytesToHex(settleLeaf.script)),
        keys: [bytesToHex(buyer), bytesToHex(seller), bytesToHex(server)],
      },
      forfeit: {
        script: forfeitLeaf.script,
        scriptHex: bytesToHex(forfeitLeaf.script),
        tapLeaf: script.findLeaf(bytesToHex(forfeitLeaf.script)),
        keys: [bytesToHex(server)],
      },
      unilateral: {
        script: unilateralLeaf.script,
        scriptHex: bytesToHex(unilateralLeaf.script),
        tapLeaf: script.findLeaf(bytesToHex(unilateralLeaf.script)),
        keys: [bytesToHex(buyer), bytesToHex(seller)],
      },
    },
  }
}

export async function verifyEscrowContract(input: {
  advertisedAddress: string
  advertisedPkScript?: string
  params: MadEscrowVtxoParams
}): Promise<MadEscrowVtxo> {
  const derived = await buildMadEscrowVtxo(input.params)
  if (derived.address !== input.advertisedAddress) {
    throw new Error('Escrow address mismatch: buyer re-derivation does not match the advertised contract')
  }
  if (input.advertisedPkScript && input.advertisedPkScript !== derived.pkScriptHex) {
    throw new Error('Escrow pkScript mismatch: buyer re-derivation does not match the advertised contract')
  }
  const decoded = ArkAddress.decode(input.advertisedAddress)
  if (bytesToHex(decoded.pkScript) !== derived.pkScriptHex) {
    throw new Error('Escrow address does not commit to the re-derived pkScript')
  }
  return derived
}

export function payoutPkScript(address: string, network: ArkadeNetworkName): Uint8Array {
  return decodeArkPayout(address, network).pkScript
}
