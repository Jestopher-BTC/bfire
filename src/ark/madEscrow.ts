import {
  ArkAddress,
  Arkade,
  RestArkProvider,
  RestIndexerProvider,
  arkade,
  networks,
  toXOnly,
  type Identity,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { compile, type CompileOutput } from '@arkade-os/sdk/compiler'
import madEscrowSource from '../../contracts/BFireMadEscrow.ark?raw'
import { bytesToHex, hexToBytes, utf8 } from '../lib/bytes'
import {
  ARKADE_NETWORK,
  addressPrefixFor,
  minSendAmountFor,
  operatorUrlFor,
  type ArkadeNetworkName,
} from '../protocol/constants'

/** Env var that pins the Mutinynet timeout-forfeit Arkade address. Never hardcode a personal tark1. */
export const MUTINYNET_FORFEIT_ARK_ADDRESS_ENV = 'BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS'

/**
 * Covenant `ScriptPubKey.version` is the Bitcoin witness version.
 * Arkade docs: pass `1n` for an Arkade address. `ArkAddress.version` is the
 * address-encoding byte (`0`) and is not the witness version.
 */
export const ARKADE_WITNESS_VERSION = 1n

export const MAD_ESCROW_CONTRACT_PATH = 'contracts/BFireMadEscrow.ark'
export const MAD_ESCROW_SOURCE = madEscrowSource

export type MadEscrowPath = 'close' | 'cancel' | 'split' | 'forfeit' | 'unilateral'

export interface MadEscrowTerms {
  buyerPubkey: string
  sellerPubkey: string
  priceSats: number
  bondSats: number
  timeoutAt: number
  buyerAddress: string
  sellerAddress: string
  forfeitAddress: string
  network?: ArkadeNetworkName
}

export interface MadEscrowPayoff {
  totalSats: number
  close: { sellerSats: number; buyerSats: number }
  cancel: { buyerSats: number; sellerSats: number }
  forfeit: { destinationSats: number }
}

export interface ScriptPubKeyArg {
  program: Uint8Array
  version: bigint
}

export interface CompiledMadEscrow {
  compile: CompileOutput
  client: Arkade
  contract: ReturnType<Arkade['contract']>
  terms: MadEscrowTerms
  termsHash: Uint8Array
  payoff: MadEscrowPayoff
  address: string
  pkScript: Uint8Array
}

export interface MadEscrowCoin {
  txid: string
  vout: number
  value: number
  script?: string
  sourceTx?: Uint8Array
}

export interface SpendOutput {
  script: Uint8Array
  amount: number
}

function xonlyHex(pubkey: string): string {
  const clean = pubkey.toLowerCase().replace(/^0x/, '')
  if (clean.length === 66) return clean.slice(2)
  if (clean.length !== 64) throw new Error('Pubkey must be 32-byte x-only or 33-byte compressed hex')
  return clean
}

function assertPositiveSats(name: string, value: number, network: ArkadeNetworkName): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive whole number of sats`)
  }
  const minimum = minSendAmountFor(network)
  if (value < minimum) {
    throw new Error(`${name} must be at least ${minimum} sats on ${network}`)
  }
}

function readProcessEnv(name: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) return undefined
  return process.env[name]
}

export function madEscrowTotal(priceSats: number, bondSats: number): number {
  return priceSats + 2 * bondSats
}

export function madEscrowPayoff(priceSats: number, bondSats: number): MadEscrowPayoff {
  const totalSats = madEscrowTotal(priceSats, bondSats)
  return {
    totalSats,
    close: { sellerSats: priceSats + bondSats, buyerSats: bondSats },
    cancel: { buyerSats: priceSats + bondSats, sellerSats: bondSats },
    forfeit: { destinationSats: totalSats },
  }
}

export function decodeArkPayout(
  address: string,
  network: ArkadeNetworkName,
  label = 'address',
): { address: string; pkScript: Uint8Array; script: ScriptPubKeyArg } {
  const prefix = addressPrefixFor(network)
  if (!address.startsWith(prefix)) {
    throw new Error(`${label} must start with ${prefix} on ${network}`)
  }
  const decoded = ArkAddress.decode(address)
  return {
    address,
    pkScript: decoded.pkScript,
    script: {
      program: decoded.vtxoTaprootKey,
      version: ARKADE_WITNESS_VERSION,
    },
  }
}

export function assertMadEscrowTerms(terms: MadEscrowTerms): void {
  const network = terms.network ?? ARKADE_NETWORK
  xonlyHex(terms.buyerPubkey)
  xonlyHex(terms.sellerPubkey)
  if (xonlyHex(terms.buyerPubkey) === xonlyHex(terms.sellerPubkey)) {
    throw new Error('Buyer and seller pubkeys must differ')
  }
  assertPositiveSats('priceSats', terms.priceSats, network)
  assertPositiveSats('bondSats', terms.bondSats, network)
  if (!Number.isInteger(terms.timeoutAt) || terms.timeoutAt <= 0) {
    throw new Error('timeoutAt must be a unix timestamp in seconds')
  }
  decodeArkPayout(terms.buyerAddress, network, 'buyerAddress')
  decodeArkPayout(terms.sellerAddress, network, 'sellerAddress')
  decodeArkPayout(terms.forfeitAddress, network, 'forfeitAddress')
}

/**
 * Resolve the pinned forfeit Arkade address.
 * Mutinynet reads `forfeitAddress` or `BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS`.
 * Mainnet stays unset until Phase 3 C2.
 */
export function resolveForfeitArkAddress(input: {
  network?: ArkadeNetworkName
  forfeitAddress?: string
  env?: Record<string, string | undefined>
}): string {
  const network = input.network ?? ARKADE_NETWORK
  if (network === 'bitcoin') {
    if (input.forfeitAddress) {
      decodeArkPayout(input.forfeitAddress, 'bitcoin', 'forfeitAddress')
      return input.forfeitAddress
    }
    throw new Error('Mainnet forfeit Arkade address is unset until Phase 3 C2')
  }
  const fromEnv =
    input.env?.[MUTINYNET_FORFEIT_ARK_ADDRESS_ENV] ?? readProcessEnv(MUTINYNET_FORFEIT_ARK_ADDRESS_ENV)
  const address = (input.forfeitAddress ?? fromEnv ?? '').trim()
  if (!address) {
    throw new Error(
      `Mutinynet forfeit requires a tark1 address via parameter or ${MUTINYNET_FORFEIT_ARK_ADDRESS_ENV}`,
    )
  }
  decodeArkPayout(address, 'mutinynet', 'forfeitAddress')
  return address
}

export async function computeTermsHash(terms: MadEscrowTerms): Promise<Uint8Array> {
  assertMadEscrowTerms(terms)
  const canonical = [
    'bfire-mad-escrow-v0.2',
    xonlyHex(terms.buyerPubkey),
    xonlyHex(terms.sellerPubkey),
    String(terms.priceSats),
    String(terms.bondSats),
    String(terms.timeoutAt),
    terms.buyerAddress,
    terms.sellerAddress,
    terms.forfeitAddress,
    terms.network ?? ARKADE_NETWORK,
  ].join('|')
  const encoded = utf8(canonical)
  const copy = new Uint8Array(encoded.byteLength)
  copy.set(encoded)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return new Uint8Array(digest)
}

let compiledMadEscrowProgram: Promise<CompileOutput> | null = null

export async function compileMadEscrowProgram(): Promise<CompileOutput> {
  compiledMadEscrowProgram ??= compile({
    entry: MAD_ESCROW_CONTRACT_PATH,
    files: { [MAD_ESCROW_CONTRACT_PATH]: MAD_ESCROW_SOURCE },
  })
  return compiledMadEscrowProgram
}

export interface TimeoutForfeitCovenant {
  leafScript: Uint8Array
  arkadeScript: Uint8Array
  tweakedPubkey: Uint8Array
  scriptHash: Uint8Array
}

/**
 * Compile the C1 timeout-forfeit Arkade Script and the tweaked-operator
 * `arkadeOnlyLeaf` (`<OPERATOR_KEY:forfeit> OP_CHECKSIG`). Live arkd accepts
 * that unsigned leaf after timeout; a plain operator CLTV leaf is rejected
 * with `INVALID_PSBT_INPUT (5)`.
 */
export async function compileTimeoutForfeitCovenant(input: {
  terms: MadEscrowTerms
  client?: Arkade
}): Promise<TimeoutForfeitCovenant> {
  const network = input.terms.network ?? ARKADE_NETWORK
  const client = input.client ?? (await connectMadEscrowClient({ network }))
  const ownsClient = !input.client
  try {
    const escrow = await instantiateMadEscrow({ terms: { ...input.terms, network }, client })
    const compiled = escrow.contract.vtxoScript.compiled.find((fn) => fn.name === 'forfeit')
    if (!compiled?.arkadeScript) {
      throw new Error('Compiled MAD escrow is missing the timeout forfeit Arkade Script')
    }
    const tweakedPubkey = arkade.computeArkadeScriptPublicKey(client.emulatorKey, compiled.arkadeScript)
    return {
      leafScript: compiled.leafScript,
      arkadeScript: compiled.arkadeScript,
      tweakedPubkey,
      scriptHash: arkade.arkadeScriptHash(compiled.arkadeScript),
    }
  } finally {
    if (ownsClient) client.dispose()
  }
}

export async function connectMadEscrowClient(input: {
  network?: ArkadeNetworkName
  operatorUrl?: string
  provider?: Pick<RestArkProvider, 'getInfo'>
  indexer?: Pick<RestIndexerProvider, 'getVtxos' | 'getVirtualTxs'>
  identity?: Identity
} = {}): Promise<Arkade> {
  const network = input.network ?? ARKADE_NETWORK
  const operatorUrl = input.operatorUrl ?? operatorUrlFor(network)
  const provider = input.provider ?? new RestArkProvider(operatorUrl)
  const indexer = input.indexer ?? new RestIndexerProvider(operatorUrl)
  return Arkade.connect({
    arkade: provider,
    indexer,
    network: networks[network],
    identity: input.identity,
  })
}

export async function instantiateMadEscrow(input: {
  terms: MadEscrowTerms
  client: Arkade
  compiled?: CompileOutput
}): Promise<CompiledMadEscrow> {
  const network = input.terms.network ?? ARKADE_NETWORK
  const terms = { ...input.terms, network }
  assertMadEscrowTerms(terms)
  const compiled = input.compiled ?? (await compileMadEscrowProgram())
  const termsHash = await computeTermsHash(terms)
  const buyer = decodeArkPayout(terms.buyerAddress, network, 'buyerAddress')
  const seller = decodeArkPayout(terms.sellerAddress, network, 'sellerAddress')
  const forfeit = decodeArkPayout(terms.forfeitAddress, network, 'forfeitAddress')
  const contract = input.client.contract(compiled.program, {
    buyerPk: hexToBytes(xonlyHex(terms.buyerPubkey)),
    sellerPk: hexToBytes(xonlyHex(terms.sellerPubkey)),
    termsHash,
    price: BigInt(terms.priceSats),
    bond: BigInt(terms.bondSats),
    timeoutAt: BigInt(terms.timeoutAt),
    buyerScript: buyer.script,
    sellerScript: seller.script,
    forfeitScript: forfeit.script,
  })
  return {
    compile: compiled,
    client: input.client,
    contract,
    terms,
    termsHash,
    payoff: madEscrowPayoff(terms.priceSats, terms.bondSats),
    address: contract.address,
    pkScript: contract.pkScript,
  }
}

export function inspectMadEscrowLeaves(escrow: CompiledMadEscrow): Array<{
  name: string
  leafScript: string
  arkadeScript: string | null
  signerKeys: string[]
}> {
  return escrow.contract.vtxoScript.compiled.map((fn) => ({
    name: fn.name,
    leafScript: bytesToHex(fn.leafScript),
    arkadeScript: fn.arkadeScript ? bytesToHex(fn.arkadeScript) : null,
    signerKeys: fn.signerKeys.map((key) => bytesToHex(key)),
  }))
}

function sameScript(left: Uint8Array, right: Uint8Array): boolean {
  return bytesToHex(left) === bytesToHex(right)
}

export function verifyCloseOutputs(escrow: CompiledMadEscrow, outputs: SpendOutput[]): void {
  const network = escrow.terms.network ?? ARKADE_NETWORK
  const seller = decodeArkPayout(escrow.terms.sellerAddress, network)
  const buyer = decodeArkPayout(escrow.terms.buyerAddress, network)
  if (outputs.length < 2) throw new Error('close must pay seller then buyer')
  if (outputs[0].amount !== escrow.payoff.close.sellerSats) {
    throw new Error('close seller amount must equal price + bond')
  }
  if (outputs[1].amount !== escrow.payoff.close.buyerSats) {
    throw new Error('close buyer amount must equal bond')
  }
  if (!sameScript(outputs[0].script, seller.pkScript)) {
    throw new Error('close output 0 must pay the seller script')
  }
  if (!sameScript(outputs[1].script, buyer.pkScript)) {
    throw new Error('close output 1 must pay the buyer script')
  }
  if (outputs[0].amount + outputs[1].amount !== escrow.payoff.totalSats) {
    throw new Error('close outputs must sum to price + 2 * bond')
  }
}

export function verifyCancelOutputs(escrow: CompiledMadEscrow, outputs: SpendOutput[]): void {
  const network = escrow.terms.network ?? ARKADE_NETWORK
  const seller = decodeArkPayout(escrow.terms.sellerAddress, network)
  const buyer = decodeArkPayout(escrow.terms.buyerAddress, network)
  if (outputs.length < 2) throw new Error('cancel must pay buyer then seller')
  if (outputs[0].amount !== escrow.payoff.cancel.buyerSats) {
    throw new Error('cancel buyer amount must equal price + bond')
  }
  if (outputs[1].amount !== escrow.payoff.cancel.sellerSats) {
    throw new Error('cancel seller amount must equal bond')
  }
  if (!sameScript(outputs[0].script, buyer.pkScript)) {
    throw new Error('cancel output 0 must pay the buyer script')
  }
  if (!sameScript(outputs[1].script, seller.pkScript)) {
    throw new Error('cancel output 1 must pay the seller script')
  }
  if (outputs[0].amount + outputs[1].amount !== escrow.payoff.totalSats) {
    throw new Error('cancel outputs must sum to price + 2 * bond')
  }
}

export function verifySplitOutputs(
  escrow: CompiledMadEscrow,
  buyerAmount: number,
  sellerAmount: number,
  outputs: SpendOutput[],
): void {
  if (!Number.isInteger(buyerAmount) || !Number.isInteger(sellerAmount) || buyerAmount <= 0 || sellerAmount <= 0) {
    throw new Error('split amounts must be positive whole sats')
  }
  if (buyerAmount + sellerAmount !== escrow.payoff.totalSats) {
    throw new Error('split amounts must sum to price + 2 * bond')
  }
  const network = escrow.terms.network ?? ARKADE_NETWORK
  const seller = decodeArkPayout(escrow.terms.sellerAddress, network)
  const buyer = decodeArkPayout(escrow.terms.buyerAddress, network)
  if (outputs.length < 2) throw new Error('split must pay seller then buyer')
  if (outputs[0].amount !== sellerAmount) throw new Error('split seller amount mismatch')
  if (outputs[1].amount !== buyerAmount) throw new Error('split buyer amount mismatch')
  if (!sameScript(outputs[0].script, seller.pkScript)) {
    throw new Error('split output 0 must pay the seller script')
  }
  if (!sameScript(outputs[1].script, buyer.pkScript)) {
    throw new Error('split output 1 must pay the buyer script')
  }
}

export function verifyForfeitOutputs(
  escrow: CompiledMadEscrow,
  outputs: SpendOutput[],
  now: number,
  destinationAddress = escrow.terms.forfeitAddress,
): void {
  if (now < escrow.terms.timeoutAt) {
    throw new Error('forfeit rejected before timeoutAt')
  }
  if (destinationAddress !== escrow.terms.forfeitAddress) {
    throw new Error('forfeit destination must match the pinned address')
  }
  const network = escrow.terms.network ?? ARKADE_NETWORK
  const pinned = decodeArkPayout(escrow.terms.forfeitAddress, network)
  if (outputs.length < 1) throw new Error('forfeit must pay the pinned destination')
  if (outputs[0].amount < escrow.payoff.forfeit.destinationSats) {
    throw new Error('forfeit must pay the full escrow total')
  }
  if (!sameScript(outputs[0].script, pinned.pkScript)) {
    throw new Error('forfeit output 0 must pay the pinned forfeit script')
  }
}

function payoutOutputs(
  escrow: CompiledMadEscrow,
  path: 'close' | 'cancel' | 'split',
  split?: { buyerAmount: number; sellerAmount: number },
): Array<{ script: Uint8Array; amount: bigint }> {
  const network = escrow.terms.network ?? ARKADE_NETWORK
  const buyer = decodeArkPayout(escrow.terms.buyerAddress, network)
  const seller = decodeArkPayout(escrow.terms.sellerAddress, network)
  if (path === 'close') {
    return [
      { script: seller.pkScript, amount: BigInt(escrow.payoff.close.sellerSats) },
      { script: buyer.pkScript, amount: BigInt(escrow.payoff.close.buyerSats) },
    ]
  }
  if (path === 'cancel') {
    return [
      { script: buyer.pkScript, amount: BigInt(escrow.payoff.cancel.buyerSats) },
      { script: seller.pkScript, amount: BigInt(escrow.payoff.cancel.sellerSats) },
    ]
  }
  if (!split) throw new Error('split amounts required')
  return [
    { script: seller.pkScript, amount: BigInt(split.sellerAmount) },
    { script: buyer.pkScript, amount: BigInt(split.buyerAmount) },
  ]
}

export async function buildMadEscrowSpend(
  escrow: CompiledMadEscrow,
  path: Exclude<MadEscrowPath, 'unilateral'>,
  coin: MadEscrowCoin,
  options: {
    buyerAmount?: number
    sellerAmount?: number
    now?: number
    forfeitAddress?: string
  } = {},
) {
  if (coin.value !== escrow.payoff.totalSats) {
    throw new Error('escrow coin value must equal price + 2 * bond')
  }
  const network = escrow.terms.network ?? ARKADE_NETWORK
  if (path === 'close') {
    const outputs = payoutOutputs(escrow, 'close')
    verifyCloseOutputs(
      escrow,
      outputs.map((output) => ({ script: output.script, amount: Number(output.amount) })),
    )
    return escrow.contract.functions
      .close()
      .from(coin)
      .to(outputs[0].script, outputs[0].amount)
      .to(outputs[1].script, outputs[1].amount)
      .build()
  }
  if (path === 'cancel') {
    const outputs = payoutOutputs(escrow, 'cancel')
    verifyCancelOutputs(
      escrow,
      outputs.map((output) => ({ script: output.script, amount: Number(output.amount) })),
    )
    return escrow.contract.functions
      .cancel()
      .from(coin)
      .to(outputs[0].script, outputs[0].amount)
      .to(outputs[1].script, outputs[1].amount)
      .build()
  }
  if (path === 'split') {
    const buyerAmount = options.buyerAmount
    const sellerAmount = options.sellerAmount
    if (buyerAmount === undefined || sellerAmount === undefined) {
      throw new Error('split requires buyerAmount and sellerAmount')
    }
    const outputs = payoutOutputs(escrow, 'split', { buyerAmount, sellerAmount })
    verifySplitOutputs(
      escrow,
      buyerAmount,
      sellerAmount,
      outputs.map((output) => ({ script: output.script, amount: Number(output.amount) })),
    )
    return escrow.contract.functions
      .split({ arkadeScript: [BigInt(buyerAmount), BigInt(sellerAmount)] })
      .from(coin)
      .to(outputs[0].script, outputs[0].amount)
      .to(outputs[1].script, outputs[1].amount)
      .build()
  }
  const now = options.now ?? Math.floor(Date.now() / 1000)
  const destination = options.forfeitAddress ?? escrow.terms.forfeitAddress
  const pinned = decodeArkPayout(escrow.terms.forfeitAddress, network)
  const requested = decodeArkPayout(destination, network, 'forfeitAddress')
  verifyForfeitOutputs(
    escrow,
    [{ script: requested.pkScript, amount: escrow.payoff.forfeit.destinationSats }],
    now,
    destination,
  )
  return escrow.contract.functions
    .forfeit()
    .from(coin)
    .to(pinned.pkScript, BigInt(escrow.payoff.forfeit.destinationSats))
    .build()
}

export async function readOperatorInfo(operatorUrl = operatorUrlFor(ARKADE_NETWORK)): Promise<OperatorInfo> {
  return new RestArkProvider(operatorUrl).getInfo()
}

export function operatorXOnly(info: Pick<OperatorInfo, 'signerPubkey'>): Uint8Array {
  return toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
}
