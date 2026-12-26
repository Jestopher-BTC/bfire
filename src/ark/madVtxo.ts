import {
  ArkAddress,
  CSVMultisigTapscript,
  DefaultVtxo,
  MultisigTapscript,
  RestOperatorProvider,
  VtxoScript,
  networks,
  timelockToSequence,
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
import { compileTimeoutForfeitCovenant, decodeArkPayout } from './madEscrow'

export type MadEscrowLeafName = 'settle' | 'forfeit' | 'unilateral'

export interface MadEscrowVtxoParams {
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: RelativeTimelock
  forfeitDestination: string
  priceSats: number
  bondSats: number
  buyerAddress: string
  sellerAddress: string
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
  priceSats: number
  bondSats: number
  buyerAddress: string
  sellerAddress: string
  network: ArkadeNetworkName
  forfeitArkadeScript: Uint8Array
  forfeitTweakedPubkey: string
  forfeitScriptHash: Uint8Array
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

/**
 * Match `@arkade-os/sdk` `toTimelock`: operator `unilateralExitDelay` is a raw
 * duration, not a BIP68 sequence. Values `>= 512` are seconds (Mutinynet `2048`
 * → `{ type: 'seconds', value: 2048 }`, sequence `4194308`). Smaller values are blocks.
 */
export function exitDelayFromOperator(info: Pick<OperatorInfo, 'unilateralExitDelay'>): RelativeTimelock {
  const value = BigInt(info.unilateralExitDelay)
  if (value < 0n) throw new Error('unilateralExitDelay must be non-negative')
  return {
    value,
    type: value >= 512n ? 'seconds' : 'blocks',
  }
}

export function walletVtxoAddress(input: {
  ownerPubkey: string
  serverPubkey: string
  exitDelay: RelativeTimelock
  network?: ArkadeNetworkName
}): string {
  const network = input.network ?? ARKADE_NETWORK
  const script = walletVtxoScript(input)
  return script.address(networks[network].hrp, hexToBytes(xonlyHex(input.serverPubkey))).encode()
}

function leafContainsPubkey(script: Uint8Array, pubkey: Uint8Array): boolean {
  return bytesToHex(script).includes(bytesToHex(pubkey))
}

export function assertEscrowClosures(input: {
  settleScript: Uint8Array
  forfeitScript: Uint8Array
  unilateralScript: Uint8Array
  serverPubkey: Uint8Array
  forfeitTweakedPubkey: Uint8Array
  exitDelay: RelativeTimelock
}): void {
  if (!leafContainsPubkey(input.settleScript, input.serverPubkey)) {
    throw new Error('Escrow settle leaf must include the operator signer pubkey')
  }
  if (!leafContainsPubkey(input.forfeitScript, input.forfeitTweakedPubkey)) {
    throw new Error('Escrow forfeit leaf must include the Arkade-tweaked operator pubkey')
  }
  if (leafContainsPubkey(input.forfeitScript, input.serverPubkey)) {
    throw new Error('Escrow forfeit leaf must use the tweaked operator key, not the plain signer pubkey')
  }
  const decoded = CSVMultisigTapscript.decode(input.unilateralScript)
  const expected = timelockToSequence(input.exitDelay)
  const actual = timelockToSequence(decoded.params.timelock)
  if (actual !== expected) {
    throw new Error(`Escrow unilateral CSV sequence ${actual} does not match operator exit delay sequence ${expected}`)
  }
  if (decoded.params.timelock.type !== input.exitDelay.type || decoded.params.timelock.value !== input.exitDelay.value) {
    throw new Error('Escrow unilateral CSV timelock must match the operator exit delay')
  }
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

  const covenant = await compileTimeoutForfeitCovenant({
    terms: {
      buyerPubkey: params.buyerPubkey,
      sellerPubkey: params.sellerPubkey,
      priceSats: params.priceSats,
      bondSats: params.bondSats,
      timeoutAt: params.timeoutAt,
      buyerAddress: params.buyerAddress,
      sellerAddress: params.sellerAddress,
      forfeitAddress: params.forfeitDestination,
      network,
    },
  })
  const settleLeaf = MultisigTapscript.encode({ pubkeys: [buyer, seller, server] })
  const forfeitLeaf = { script: covenant.leafScript }
  const unilateralLeaf = CSVMultisigTapscript.encode({
    pubkeys: [buyer, seller],
    timelock: params.exitDelay,
  })
  assertEscrowClosures({
    settleScript: settleLeaf.script,
    forfeitScript: forfeitLeaf.script,
    unilateralScript: unilateralLeaf.script,
    serverPubkey: server,
    forfeitTweakedPubkey: covenant.tweakedPubkey,
    exitDelay: params.exitDelay,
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
    priceSats: params.priceSats,
    bondSats: params.bondSats,
    buyerAddress: params.buyerAddress,
    sellerAddress: params.sellerAddress,
    network,
    forfeitArkadeScript: covenant.arkadeScript,
    forfeitTweakedPubkey: bytesToHex(covenant.tweakedPubkey),
    forfeitScriptHash: covenant.scriptHash,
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
        keys: [bytesToHex(covenant.tweakedPubkey)],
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
