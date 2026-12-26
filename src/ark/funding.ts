import {
  ArkAddress,
  RestOperatorProvider,
  type ArkTxInput,
  type ExtendedVirtualCoin,
  type Identity,
  type OperatorInfo,
  type RelativeTimelock,
} from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { minSendAmountFor, type ArkadeNetworkName } from '../protocol/constants'
import { madEscrowTotal } from './madEscrow'
import type { MadEscrowVtxo } from './madVtxo'
import {
  buildUnsignedOffchainTx,
  operatorProviderFor,
  serverUnrollFromInfo,
  signOffchainTx,
  signWithIdentities,
  submitSignedOffchainTx,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from './offchain'

export interface FundingCoin {
  txid: string
  vout: number
  value: number
  tapLeafScript: ArkTxInput['tapLeafScript']
  tapTree: Uint8Array
}

export interface FundingParty {
  role: 'seller' | 'buyer'
  pubkey: string
  /** Wallet receive address from `getAddress()`. Change must pay this script, not a reconstructed twin. */
  address: string
  /** Optional exact pkScript from the wallet. When omitted, decoded from `address`. */
  pkScript?: Uint8Array
  amountSats: number
  coins: FundingCoin[]
}

export function changePkScriptForParty(party: Pick<FundingParty, 'address' | 'pkScript'>): Uint8Array {
  if (party.pkScript && party.pkScript.length > 0) return party.pkScript
  return ArkAddress.decode(party.address).pkScript
}

export interface BuiltFundingTx {
  unsigned: UnsignedOffchainTx
  sellerAmount: number
  buyerAmount: number
  escrowAmount: number
  sellerChange: number
  buyerChange: number
  escrowAddress: string
}

function coinToInput(coin: FundingCoin): ArkTxInput {
  return {
    txid: coin.txid,
    vout: coin.vout,
    value: coin.value,
    tapLeafScript: coin.tapLeafScript,
    tapTree: coin.tapTree,
  }
}

export function fundingCoinFromVtxo(vtxo: ExtendedVirtualCoin): FundingCoin {
  return {
    txid: vtxo.txid,
    vout: vtxo.vout,
    value: vtxo.value,
    tapLeafScript: vtxo.forfeitTapLeafScript,
    tapTree: vtxo.tapTree,
  }
}

export function selectCoveringCoins(coins: FundingCoin[], amountSats: number): FundingCoin[] {
  const sorted = [...coins].sort((left, right) => right.value - left.value)
  const selected: FundingCoin[] = []
  let total = 0
  for (const coin of sorted) {
    selected.push(coin)
    total += coin.value
    if (total >= amountSats) return selected
  }
  throw new Error(`Need ${amountSats} sats to fund escrow, found ${total}`)
}

function changeOutput(input: {
  leftover: number
  party: FundingParty
  network: ArkadeNetworkName
}): { script: Uint8Array; amount: bigint } | null {
  if (input.leftover <= 0) return null
  const minimum = minSendAmountFor(input.network)
  if (input.leftover < minimum) return null
  return { script: changePkScriptForParty(input.party), amount: BigInt(input.leftover) }
}

export function buildAtomicFundingTx(input: {
  escrow: MadEscrowVtxo
  seller: FundingParty
  buyer: FundingParty
  priceSats: number
  bondSats: number
  exitDelay: RelativeTimelock
  operator: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network' | 'signerPubkey'>
}): BuiltFundingTx {
  const sellerAmount = input.bondSats
  const buyerAmount = input.priceSats + input.bondSats
  const escrowAmount = madEscrowTotal(input.priceSats, input.bondSats)
  if (input.seller.amountSats !== sellerAmount) {
    throw new Error('Seller funding amount must equal the bond')
  }
  if (input.buyer.amountSats !== buyerAmount) {
    throw new Error('Buyer funding amount must equal price + bond')
  }

  const sellerCoins = selectCoveringCoins(input.seller.coins, sellerAmount)
  const buyerCoins = selectCoveringCoins(input.buyer.coins, buyerAmount)
  const sellerTotal = sellerCoins.reduce((sum, coin) => sum + coin.value, 0)
  const buyerTotal = buyerCoins.reduce((sum, coin) => sum + coin.value, 0)
  const sellerChange = sellerTotal - sellerAmount
  const buyerChange = buyerTotal - buyerAmount

  const outputs: Array<{ script: Uint8Array; amount: bigint }> = [
    { script: input.escrow.pkScript, amount: BigInt(escrowAmount) },
  ]
  const sellerChangeOut = changeOutput({
    leftover: sellerChange,
    party: input.seller,
    network: input.escrow.network,
  })
  const buyerChangeOut = changeOutput({
    leftover: buyerChange,
    party: input.buyer,
    network: input.escrow.network,
  })
  if (sellerChangeOut) outputs.push(sellerChangeOut)
  if (buyerChangeOut) outputs.push(buyerChangeOut)

  const unsigned = buildUnsignedOffchainTx(
    [...sellerCoins, ...buyerCoins].map(coinToInput),
    outputs,
    serverUnrollFromInfo(input.operator, input.escrow.network),
  )

  const escrowOut = unsigned.arkTx.getOutput(0)
  if (!escrowOut || Number(escrowOut.amount) !== escrowAmount) {
    throw new Error('Funding transaction must lock price + 2 * bond into the escrow output')
  }
  if (!escrowOut.script || bytesToHex(escrowOut.script) !== input.escrow.pkScriptHex) {
    throw new Error('Funding transaction output 0 must pay the escrow script')
  }

  return {
    unsigned,
    sellerAmount,
    buyerAmount,
    escrowAmount,
    sellerChange: sellerChangeOut ? sellerChange : 0,
    buyerChange: buyerChangeOut ? buyerChange : 0,
    escrowAddress: input.escrow.address,
  }
}

export async function signFundingAsSeller(
  built: BuiltFundingTx,
  identity: Identity,
  sellerInputCount: number,
): Promise<SignedOffchainTx> {
  const indexes = Array.from({ length: sellerInputCount }, (_, index) => index)
  return signOffchainTx(built.unsigned, identity, indexes)
}

export async function signFundingAsBuyer(
  built: BuiltFundingTx,
  identity: Identity,
  sellerInputCount: number,
  buyerInputCount: number,
): Promise<SignedOffchainTx> {
  const indexes = Array.from({ length: buyerInputCount }, (_, index) => sellerInputCount + index)
  return signOffchainTx(built.unsigned, identity, indexes)
}

export async function coSignFundingTx(
  built: BuiltFundingTx,
  seller: Identity,
  buyer: Identity,
  sellerInputCount: number,
  buyerInputCount: number,
): Promise<SignedOffchainTx> {
  return signWithIdentities(built.unsigned, [
    { identity: seller, inputIndexes: Array.from({ length: sellerInputCount }, (_, index) => index) },
    {
      identity: buyer,
      inputIndexes: Array.from({ length: buyerInputCount }, (_, index) => sellerInputCount + index),
    },
  ])
}

export async function submitFundingTx(input: {
  signed: SignedOffchainTx
  operatorUrl: string
  provider?: Pick<RestOperatorProvider, 'submitTx' | 'finalizeTx'>
}): Promise<string> {
  const provider = input.provider ?? operatorProviderFor(input.operatorUrl)
  return submitSignedOffchainTx({ provider, signed: input.signed })
}

export function assertFundingPaysEscrow(built: BuiltFundingTx, escrowAddress: string): void {
  const decoded = ArkAddress.decode(escrowAddress)
  const output = built.unsigned.arkTx.getOutput(0)
  if (!output) throw new Error('Funding transaction is missing the escrow output')
  if (!output.script || bytesToHex(output.script) !== bytesToHex(decoded.pkScript)) {
    throw new Error('Funding output 0 does not pay the verified escrow address')
  }
}
